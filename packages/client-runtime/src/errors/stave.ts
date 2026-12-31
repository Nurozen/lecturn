/**
 * Readable messages for Stave admission refusals, used by web and mobile before falling back to
 * `error.message`. Matches the typed `_tag` first, then the wire `code` (the HTTP path serialises
 * errors as `{code}` envelopes), so either transport renders the same text.
 */
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

const STAVE_ADMISSION_ERROR_TAGS = [
  "StaveWorktreeForbiddenError",
  "StaveArchivedProjectError",
  "StaveSpaceTransitioningError",
] as const;
export type StaveAdmissionErrorTag = (typeof STAVE_ADMISSION_ERROR_TAGS)[number];

const STAVE_ADMISSION_ERROR_CODES = [
  "stave_worktree_forbidden",
  "archived_project",
  "space_transitioning",
] as const;
export type StaveAdmissionErrorCode = (typeof STAVE_ADMISSION_ERROR_CODES)[number];

const MESSAGE_BY_TAG: Record<StaveAdmissionErrorTag, string> = {
  StaveWorktreeForbiddenError: msg(
    "Stave spaces always run in the space root. Threads cannot use a separate worktree here.",
  ),
  StaveArchivedProjectError: msg(
    "This Stave space is archived. Restore it before starting or changing threads.",
  ),
  StaveSpaceTransitioningError: msg(
    "This Stave space is being archived or destroyed. Try again once it settles.",
  ),
};

const TAG_BY_CODE: Record<StaveAdmissionErrorCode, StaveAdmissionErrorTag> = {
  stave_worktree_forbidden: "StaveWorktreeForbiddenError",
  archived_project: "StaveArchivedProjectError",
  space_transitioning: "StaveSpaceTransitioningError",
};

function isStaveAdmissionTag(value: unknown): value is StaveAdmissionErrorTag {
  return (
    typeof value === "string" && (STAVE_ADMISSION_ERROR_TAGS as readonly string[]).includes(value)
  );
}

function isStaveAdmissionCode(value: unknown): value is StaveAdmissionErrorCode {
  return (
    typeof value === "string" && (STAVE_ADMISSION_ERROR_CODES as readonly string[]).includes(value)
  );
}

function readField(error: unknown, field: string): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  return (error as Record<string, unknown>)[field];
}

/** Resolve the admission refusal an arbitrary failure represents, if any. */
export function staveAdmissionErrorTag(error: unknown): StaveAdmissionErrorTag | null {
  const tag = readField(error, "_tag");
  if (isStaveAdmissionTag(tag)) return tag;
  const code = readField(error, "code");
  if (isStaveAdmissionCode(code)) return TAG_BY_CODE[code];
  // Squashed causes and RPC envelopes often nest the typed error one level down.
  for (const nested of [readField(error, "error"), readField(error, "cause")]) {
    if (nested !== undefined && nested !== error) {
      const nestedTag = staveAdmissionErrorTag(nested);
      if (nestedTag !== null) return nestedTag;
    }
  }
  return null;
}

export function isStaveAdmissionError(error: unknown): boolean {
  return staveAdmissionErrorTag(error) !== null;
}

/**
 * Human-readable description for a Stave admission refusal, or `null` when
 * the failure is something else and the caller's usual message applies.
 */
export function staveAdmissionErrorMessage(error: unknown, resolve: MFunctionType): string | null {
  const tag = staveAdmissionErrorTag(error);
  return tag === null ? null : resolve(MESSAGE_BY_TAG[tag]);
}

/**
 * Readable messages for the failures the Stave RPCs themselves raise
 * (feature gate, not-a-space, non-zero verb exit). These never come back as
 * wire `code` envelopes, so matching is by `_tag` only, with the same nested
 * `error`/`cause` lookup the admission mapping uses.
 */

const STAVE_RPC_ERROR_TAGS = [
  "StaveUnavailableError",
  "StaveNotSpaceError",
  "StaveCommandError",
] as const;
export type StaveRpcErrorTag = (typeof STAVE_RPC_ERROR_TAGS)[number];

const UNAVAILABLE_MESSAGE_BY_REASON: Record<string, string> = {
  disabled_by_server: msg("Stave is turned off on this server (LECTURN_STAVE=false)."),
  disabled_in_settings: msg(
    "Stave is disabled in settings. Turn it on under Settings → General → Stave.",
  ),
  binary_missing: msg(
    "No runnable Stave binary was found. Set a binary path under Settings → General → Stave.",
  ),
};

function isStaveRpcTag(value: unknown): value is StaveRpcErrorTag {
  return typeof value === "string" && (STAVE_RPC_ERROR_TAGS as readonly string[]).includes(value);
}

function readString(error: unknown, field: string): string | null {
  const value = readField(error, field);
  return typeof value === "string" ? value : null;
}

/** Resolve the typed RPC failure an arbitrary error wraps, or `null`. */
function findStaveRpcError(error: unknown): { tag: StaveRpcErrorTag; error: unknown } | null {
  const tag = readField(error, "_tag");
  if (isStaveRpcTag(tag)) return { tag, error };
  for (const nested of [readField(error, "error"), readField(error, "cause")]) {
    if (nested !== undefined && nested !== error) {
      const found = findStaveRpcError(nested);
      if (found !== null) return found;
    }
  }
  return null;
}

export function isStaveRpcError(error: unknown): boolean {
  return findStaveRpcError(error) !== null;
}

/**
 * Human-readable description for a Stave RPC failure, or `null` when the
 * failure is something else and the caller's usual message applies.
 */
export function staveRpcErrorMessage(error: unknown, resolve: MFunctionType): string | null {
  const found = findStaveRpcError(error);
  if (found === null) return null;
  switch (found.tag) {
    case "StaveUnavailableError": {
      const reason = readString(found.error, "reason");
      const known = reason === null ? undefined : UNAVAILABLE_MESSAGE_BY_REASON[reason];
      if (known !== undefined) return resolve(known);
      return readString(found.error, "message") ?? resolve(msg("Stave is unavailable."));
    }
    case "StaveNotSpaceError":
      return resolve(msg("This project is not a Stave space (no .stave.yaml at its root)."));
    case "StaveCommandError": {
      const verb = readString(found.error, "verb") ?? "?";
      const code = readString(found.error, "code") ?? "unknown";
      const message = readString(found.error, "message") ?? "";
      return resolve(msg("`stave {verb}` failed ({code}): {message}", { verb, code, message }));
    }
  }
}
