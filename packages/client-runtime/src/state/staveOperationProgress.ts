import type {
  StaveOperationOutputLine,
  StaveOperationPhaseState,
  StaveOperationState,
} from "./staveOperation.ts";
import type { StaveOperationError, StaveRemovePartialSpaceOperation } from "@lecturn/contracts";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { buildRemovePartialSpaceOperation, partialSpaceFromError } from "./staveSpaceWizard.ts";

/**
 * Pure rules behind `StaveOperationProgress`: what each phase's marker says,
 * how durations and failures read, and whether the "Remove partial space"
 * recovery can run. The component renders these verbatim.
 */

/**
 * `interrupted` is an open phase in a `disconnected` operation: the server may
 * still be running it, but this client stopped hearing about it. A phase with
 * `finishedAt` is `done` unless it is the last one of a `failed` operation
 * (the server emits `phase_finished` for the failing phase too).
 */
export type StavePhaseStatus = "running" | "done" | "failed" | "interrupted";

export function phaseStatus(
  phase: StaveOperationPhaseState,
  index: number,
  state: StaveOperationState,
): StavePhaseStatus {
  const isLast = index === state.phases.length - 1;
  if (phase.finishedAt !== undefined) {
    return isLast && state.status === "failed" ? "failed" : "done";
  }
  switch (state.status) {
    case "failed":
      return "failed";
    case "disconnected":
      return "interrupted";
    case "finished":
      // Attached mid-phase and saw the terminal event before the phase's end.
      return "done";
    case "idle":
    case "running":
      return "running";
  }
}

/** "0.4s" under ten seconds, "12s" under a minute, then "1m 05s". */
export function formatPhaseDuration(durationMs: number): string {
  const safeMs = Math.max(0, durationMs);
  if (safeMs < 10_000) {
    return `${(safeMs / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.round(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
}

export interface StaveOperationErrorDescription {
  /** The error code, with the Stave verb that failed when the server knew it. */
  readonly title: string;
  readonly detail: string;
}

export function describeOperationError(error: StaveOperationError): StaveOperationErrorDescription {
  const title = error.verb === undefined ? error.code : `${error.code} (${error.verb})`;
  return { title, detail: error.message };
}

export type StaveRemovePartialSpaceAvailability =
  | { readonly kind: "available"; readonly operation: StaveRemovePartialSpaceOperation }
  | { readonly kind: "unavailable"; readonly hint: string };

export const NO_PARTIAL_SPACE_HINT = msg(
  "The server could not identify a partial space that is safe to remove. Check the space directory before retrying creation.",
);

/**
 * Whether a failed `createSpace` left something the wizard can remove: only
 * when the server reported the partial space with its manifest stamp, so the
 * destroy stays bound to what this operation created.
 */
export function removePartialSpaceAvailability(
  state: StaveOperationState,
  spaceId: string,
  resolve: MFunctionType,
): StaveRemovePartialSpaceAvailability {
  const partial = partialSpaceFromError(state.error, spaceId);
  if (partial === null) {
    return { kind: "unavailable", hint: resolve(NO_PARTIAL_SPACE_HINT) };
  }
  const operation = buildRemovePartialSpaceOperation(partial);
  if (operation === null) {
    return {
      kind: "unavailable",
      hint: resolve(
        msg(
          "Stave reported a partial space at {path} but its manifest stamp is unknown; remove it with `stave space destroy {spaceId}` after checking it is yours.",
          { path: partial.spacePath, spaceId: partial.spaceId },
        ),
      ),
    };
  }
  return { kind: "available", operation };
}

export function overallStatusLabel(state: StaveOperationState, resolve: MFunctionType): string {
  switch (state.status) {
    case "idle":
      return resolve(msg("Not started", { $context: "Stave operation status" }));
    case "running":
      return resolve(msg("Running…"));
    case "finished":
      return resolve(msg("Finished", { $context: "Stave operation status" }));
    case "failed":
      return resolve(msg("Failed", { $context: "Stave operation status" }));
    case "disconnected":
      return resolve(msg("Disconnected"));
  }
}

/** Text of one output line as shown: Stave's notes are prefixed so they read apart from raw stdout. */
export function outputLineText(line: StaveOperationOutputLine): string {
  return line.stream === "notes" ? `note: ${line.text}` : line.text;
}

export interface StaveOutputRun {
  readonly stream: StaveOperationOutputLine["stream"];
  /** 1-based number of the run's first line within the phase; keys the run in the view. */
  readonly startLine: number;
  /** The run's lines as shown, newline-joined. */
  readonly text: string;
}

/** Consecutive lines of one stream collapse into a single styled block. */
export function outputRuns(
  lines: ReadonlyArray<StaveOperationOutputLine>,
): ReadonlyArray<StaveOutputRun> {
  const runs: Array<StaveOutputRun> = [];
  lines.forEach((line, index) => {
    const last = runs[runs.length - 1];
    const text = outputLineText(line);
    if (last !== undefined && last.stream === line.stream) {
      runs[runs.length - 1] = { ...last, text: `${last.text}\n${text}` };
    } else {
      runs.push({ stream: line.stream, startLine: index + 1, text });
    }
  });
  return runs;
}

export function truncatedNotice(state: StaveOperationState, resolve: MFunctionType): string | null {
  if (!state.truncated) return null;
  return state.earliestSequence === undefined
    ? resolve(msg("Earlier output was evicted."))
    : resolve(
        msg("Earlier output was evicted; showing from sequence {sequence}.", {
          sequence: state.earliestSequence,
        }),
      );
}
