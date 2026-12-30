import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import type { EnvironmentId, StaveCreateSpaceOperation } from "@lecturn/contracts";
import { msg, T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { m } from "../../../i18n/messages";
import { staveDryRun } from "../../../state/stave";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../ui/button";
import { reviewCommandLines } from "@lecturn/client-runtime/state/stave-space-wizard";

type DryRunResult =
  | { readonly status: "ok"; readonly plan: ReadonlyArray<string> }
  | { readonly status: "failed"; readonly message: string };

type DryRunView = DryRunResult | { readonly status: "pending" };

function describeFailure(error: unknown): string {
  const message = thrownErrorMessage(error, m);
  return message?.trim() ? message : m(msg("The dry run failed."));
}

/**
 * `stave ... --dry-run` for `operation`, re-run whenever it changes or on
 * retry. The settled result remembers which request it answers, so a stale
 * answer reads as pending instead of being cleared in an effect.
 */
function useDryRun(environmentId: EnvironmentId, operation: StaveCreateSpaceOperation) {
  const dryRun = useAtomCommand(staveDryRun, { reportFailure: false });
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{
    readonly operation: StaveCreateSpaceOperation;
    readonly attempt: number;
    readonly result: DryRunResult;
  } | null>(null);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- runs the Stave dry-run RPC for the current operation and attempt and ignores replies for a stale request
  useEffect(() => {
    let stale = false;
    void dryRun({ environmentId, input: { operation } }).then((result) => {
      if (stale) return;
      setSettled({
        operation,
        attempt,
        result:
          result._tag === "Success"
            ? { status: "ok", plan: result.value.plan }
            : { status: "failed", message: describeFailure(squashAtomCommandFailure(result)) },
      });
    });
    return () => {
      stale = true;
    };
  }, [attempt, dryRun, environmentId, operation]);

  const view: DryRunView =
    settled !== null && settled.operation === operation && settled.attempt === attempt
      ? settled.result
      : { status: "pending" };
  return { view, retry: () => setAttempt((count) => count + 1) };
}

/** The command Lecturn will run and Stave's dry-run plan for it. */
export function ReviewStep(props: {
  readonly environmentId: EnvironmentId;
  readonly operation: StaveCreateSpaceOperation;
  readonly onDryRunPendingChange: (pending: boolean) => void;
}) {
  const { environmentId, operation, onDryRunPendingChange } = props;
  const gt = useGT();
  const { view, retry } = useDryRun(environmentId, operation);
  const pending = view.status === "pending";
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- reports the dry run's pending state to the wizard, which owns the create button the dry run gates
  useEffect(() => {
    onDryRunPendingChange(pending);
  }, [onDryRunPendingChange, pending]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium">
          {gt("Command", { $context: "noun, the shell command that will run" })}
        </p>
        <div className="rounded-lg border border-border/70 bg-muted/35 p-2.5">
          {reviewCommandLines(operation).map((line) => (
            <code key={line} className="block break-all font-mono text-xs">
              {line}
            </code>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">
            {gt("Plan", { $context: "noun, the changes a command will make" })}
          </p>
          {view.status === "failed" ? (
            <Button size="xs" variant="outline" onClick={retry}>
              <T>Retry</T>
            </Button>
          ) : null}
        </div>
        {view.status === "pending" ? (
          <p className="text-xs text-muted-foreground">
            <T>Running dry run…</T>
          </p>
        ) : view.status === "failed" ? (
          <p className="text-xs text-destructive-foreground">{view.message}</p>
        ) : view.plan.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>Stave reported an empty plan.</T>
          </p>
        ) : (
          <pre className="max-h-64 overflow-auto rounded-lg border border-border/70 bg-muted/35 p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            {view.plan.join("\n")}
          </pre>
        )}
      </div>
    </div>
  );
}
