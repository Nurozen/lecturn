import { useSettingsAccountGlass } from "../settings/useSettingsAccountGlass";
import { useAtomValue } from "@effect/atom-react";
import { staveRpcErrorMessage, thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import type {
  EnvironmentId,
  StaveOperation,
  StaveSagaMembership,
  StaveSagaReview,
} from "@lecturn/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { m } from "../../i18n/messages";
import { notifyStaveMutation } from "../../staveMutation";
import { staveSagaReviewLines } from "../../lib/staveProjectDeletion.logic";
import { randomUUID } from "../../lib/utils";
import {
  staveOperationUnavailableReason,
  staveUnsupportedOperation,
} from "./staveCompatibility.logic";
import { staveDryRun, staveSpaceStatusRead, useStaveStatus } from "../../state/stave";
import { staveOperations } from "../../state/staveOperations";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogPopup,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { GoldThreadSpinner } from "../ui/gold-thread-spinner";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { StaveOperationProgress } from "./StaveOperationProgressBody";
import { showStaveArchiveUndoToast } from "./staveArchiveToast";
import {
  bindStaveSagaReview,
  canForceStaveOperation,
  forceStaveOperation,
  staveOperationLossCopy,
  staveRefusalCode,
} from "./staveConfirm.logic";

const MEMORY_FATE_LABELS = {
  keep: msg("keep", { $context: "what happens to the memory of a Stave space" }),
  contribute: msg("contribute", { $context: "what happens to the memory of a Stave space" }),
  destroy: msg("destroy", { $context: "what happens to the memory of a Stave space" }),
};

type Preview = {
  key: string;
  plan?: readonly string[];
  sagaReview?: StaveSagaReview | undefined;
  error?: string;
  code?: string | undefined;
};

/**
 * A confirmation is bound to the exact payload whose dry run is displayed.
 * With `closeOnFinish` a successful run closes the dialog right after
 * `onFinished`, so one confirmation is the whole action; a failure stays open
 * with its error.
 */
export function StaveConfirmDialog({
  environmentId,
  operation: initial,
  title,
  onClose,
  onFinished,
  closeOnFinish = false,
  membershipWorkspaceRoot,
  lifecycleIsSaga,
}: {
  environmentId: EnvironmentId;
  operation: StaveOperation;
  title: string;
  onClose: () => void;
  onFinished: () => void;
  closeOnFinish?: boolean | undefined;
  membershipWorkspaceRoot?: string | undefined;
  lifecycleIsSaga?: boolean | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const glass = useSettingsAccountGlass(environmentId);
  const [forced, setForced] = useState("force" in initial && initial.force);
  const [sagaConfirmed, setSagaConfirmed] = useState(false);
  const [membership, setMembership] = useState<StaveSagaMembership | null>(null);
  const [memory, setMemory] = useState<"keep" | "contribute" | "destroy">(
    "memory" in initial && typeof initial.memory === "string" ? initial.memory : "keep",
  );
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [operationId, setOperationId] = useState(randomUUID);
  const [started, setStarted] = useState(false);
  const operation = ((): StaveOperation => {
    let next = initial;
    if (
      (next.kind === "destroySpace" ||
        next.kind === "removePartialSpace" ||
        (next.kind === "lifecycleAction" &&
          next.action === "retry" &&
          next.target === "destroy")) &&
      sagaConfirmed
    )
      next = { ...next, sagaRemoveConfirmed: true };
    if (next.kind === "destroySpace" || next.kind === "sagaDestroy") next = { ...next, memory };
    if (next.kind === "archiveSpace" || next.kind === "sagaArchive") {
      next = { ...next, memory: memory === "destroy" ? "keep" : memory };
    }
    if (
      next.kind === "lifecycleAction" &&
      (next.action === "retry" || next.action === "archiveNow")
    ) {
      next = {
        ...next,
        memory:
          next.action === "archiveNow" || next.target === "archive"
            ? memory === "destroy"
              ? "keep"
              : memory
            : memory,
      };
    }
    return forced ? forceStaveOperation(next) : next;
  })();
  const status = useStaveStatus(environmentId);
  const unsupported = staveUnsupportedOperation(status.data, operation, lifecycleIsSaga);
  const unavailableReason = staveOperationUnavailableReason(
    status.data,
    operation,
    messages,
    lifecycleIsSaga,
  );
  const key = JSON.stringify([environmentId, operation, attempt, unsupported]);
  const state = useAtomValue(staveOperations.stateAtom(operationId));
  const dryRun = useAtomCommand(staveDryRun, { reportFailure: false });
  const run = useAtomCommand(staveOperations.run, { reportFailure: false });
  const readStatus = useAtomCommand(staveSpaceStatusRead, { reportFailure: false });
  const notified = useRef<string | null>(null);
  const mounted = useRef(true);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- tracks mount so a run settling after the dialog unmounts still notifies the Stave mutation bus
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- runs the Stave dry-run RPC for the current operation and ignores replies for a stale request
  useEffect(() => {
    let stale = false;
    if (started) return;
    if (unsupported !== null) return;
    void dryRun({ environmentId, input: { operation } }).then((result) => {
      if (stale) return;
      if (result._tag === "Success")
        setPreview({ key, plan: result.value.plan, sagaReview: result.value.sagaReview });
      else {
        const error = squashAtomCommandFailure(result);
        setPreview({
          key,
          error:
            staveRpcErrorMessage(error, m) ??
            thrownErrorMessage(error, m) ??
            m(msg("The dry run failed.")),
          code: staveRefusalCode(error),
        });
      }
    });
    return () => {
      stale = true;
    };
  }, [environmentId, operation, key, dryRun, started, unsupported]);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- notifies the Stave mutation bus and the dialog's owner once the streamed operation reaches a terminal state
  useEffect(() => {
    if (
      (state.status === "finished" || state.status === "failed") &&
      notified.current !== operationId
    ) {
      notified.current = operationId;
      notifyStaveMutation(environmentId);
      if (state.status === "finished") {
        onFinished();
        if (closeOnFinish) onClose();
      }
    }
  }, [state.status, operationId, onFinished, onClose, closeOnFinish, environmentId]);

  const currentPreview = unavailableReason
    ? { key, error: unavailableReason }
    : preview?.key === key
      ? preview
      : null;
  const reviewedOperation = bindStaveSagaReview(
    operation,
    currentPreview?.sagaReview,
    lifecycleIsSaga,
  );
  // Only a live stream holds the dialog open. Closing while it starts or after it
  // dropped leaves the operation running on the server; its refresh still lands.
  const busy = started && state.status === "running";
  const refusal = started ? state.error?.code : currentPreview?.code;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- reads the workspace's saga membership over RPC when a destroy is refused for saga membership
  useEffect(() => {
    let stale = false;
    const workspaceRoot =
      initial.kind === "destroySpace" || initial.kind === "lifecycleAction"
        ? initial.workspaceRoot
        : membershipWorkspaceRoot;
    const destroys =
      initial.kind === "destroySpace" ||
      initial.kind === "removePartialSpace" ||
      (initial.kind === "lifecycleAction" &&
        initial.action === "retry" &&
        initial.target === "destroy");
    if (!destroys || refusal !== "saga_member" || workspaceRoot === undefined) return;
    void readStatus({ environmentId, input: { workspaceRoot } }).then((result) => {
      if (!stale && result._tag === "Success" && !result.value.membershipUnknown) {
        setMembership(result.value.sagaMembership ?? null);
      }
    });
    return () => {
      stale = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A retry (attempt bump) re-reads the saga membership the refusal is about.
  }, [environmentId, initial, readStatus, refusal, attempt, membershipWorkspaceRoot]);
  const forceAvailable = canForceStaveOperation(operation, refusal);
  const changesMemory =
    operation.kind === "destroySpace" ||
    operation.kind === "sagaDestroy" ||
    operation.kind === "archiveSpace" ||
    operation.kind === "sagaArchive" ||
    (operation.kind === "lifecycleAction" &&
      (operation.action === "retry" || operation.action === "archiveNow"));
  const canDestroyMemory =
    operation.kind === "destroySpace" ||
    operation.kind === "sagaDestroy" ||
    (operation.kind === "lifecycleAction" &&
      operation.action === "retry" &&
      operation.target === "destroy");

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogPopup {...glass} surface="glass" className="max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {staveOperationLossCopy(operation, messages)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto px-6 pb-6">
          {changesMemory && !started ? (
            <Label className="flex items-center justify-between">
              <T>Memory fate</T>
              <Select
                value={memory}
                onValueChange={(value) => {
                  if (
                    value === "keep" ||
                    value === "contribute" ||
                    (value === "destroy" && canDestroyMemory)
                  )
                    setMemory(value);
                }}
              >
                <SelectTrigger data-lecturn-hover className="ms-1 w-44">
                  <SelectValue>{() => messages(MEMORY_FATE_LABELS[memory])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem data-lecturn-hover value="keep">
                    {gt("Keep", { $context: "keep the memory of a Stave space" })}
                  </SelectItem>
                  <SelectItem data-lecturn-hover value="contribute">
                    <T>Contribute and keep</T>
                  </SelectItem>
                  {canDestroyMemory ? (
                    <SelectItem data-lecturn-hover value="destroy">
                      <T>Destroy owned memory</T>
                    </SelectItem>
                  ) : null}
                </SelectPopup>
              </Select>
            </Label>
          ) : null}
          {memory === "destroy" && changesMemory ? (
            <p className="text-sm text-destructive-foreground">
              <T>Owned memory stores will be permanently destroyed.</T>
            </p>
          ) : null}
          {operation.kind === "removePartialSpace" ? (
            <p className="text-sm text-destructive-foreground">
              <T>
                Owned memory created for this partial space will be destroyed. Stores owned
                elsewhere are kept.
              </T>
            </p>
          ) : null}
          {forced ? (
            <p className="text-sm font-medium text-destructive-foreground">
              <T>
                Force may discard uncommitted changes and affect dependent spaces. Memory-in-use
                guards still apply.
              </T>
            </p>
          ) : null}
          {membership && (refusal === "saga_member" || sagaConfirmed) ? (
            <p className="text-sm text-destructive-foreground">
              {gt(
                "{count, plural, one {This space belongs to saga {saga}. Removing it also drops {count} dependent ordering edges. If destruction fails, use the reported edges to repair membership manually.} other {This space belongs to saga {saga}. Removing it also drops {count} dependent ordering edges. If destruction fails, use the reported edges to repair membership manually.}}",
                { count: membership.dependentEdges.length, saga: membership.sagaId },
              )}
            </p>
          ) : null}
          {!started && currentPreview?.sagaReview ? (
            <div className="whitespace-pre-wrap text-sm">
              {staveSagaReviewLines(currentPreview.sagaReview, messages).join("\n")}
            </div>
          ) : null}
          {!started && currentPreview?.plan && reviewedOperation === null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              <T>A matching saga review is required. Refresh the plan before confirming.</T>
            </p>
          ) : null}
          {!started ? (
            currentPreview === null ? (
              <p className="text-sm text-muted-foreground">
                <T>Preparing the dry-run plan…</T>
              </p>
            ) : currentPreview.error ? (
              <p role="alert" className="whitespace-pre-wrap text-sm text-destructive-foreground">
                {currentPreview.error}
              </p>
            ) : (
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/35 p-3 text-xs">
                {currentPreview.plan?.join("\n") || gt("Stave reported no planned changes.")}
              </pre>
            )
          ) : state.status === "idle" ? (
            <p aria-live="polite" className="flex items-center gap-3 text-sm font-medium">
              <GoldThreadSpinner />
              <T>Starting…</T>
            </p>
          ) : (
            <StaveOperationProgress environmentId={environmentId} operationId={operationId} />
          )}
        </div>
        <AlertDialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {state.status === "finished" ? gt("Done") : started ? gt("Close") : gt("Cancel")}
          </Button>
          {forceAvailable ? (
            <Button
              variant="destructive-outline"
              onClick={() => {
                setForced(true);
                setStarted(false);
                setOperationId(randomUUID());
              }}
            >
              <T>Review forced operation</T>
            </Button>
          ) : null}
          {refusal === "saga_member" && membership && !sagaConfirmed ? (
            <Button
              variant="destructive-outline"
              onClick={() => {
                setSagaConfirmed(true);
                setStarted(false);
                setOperationId(randomUUID());
              }}
            >
              <T>Review removal from saga and destroy</T>
            </Button>
          ) : null}
          {!started && currentPreview?.error ? (
            <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
              <T>Retry dry run</T>
            </Button>
          ) : null}
          {!started ? (
            <Button
              variant={
                operation.kind === "lifecycleAction" &&
                (operation.action === "keep" || operation.action === "dismiss")
                  ? "default"
                  : "destructive"
              }
              disabled={
                currentPreview?.plan === undefined ||
                unavailableReason !== null ||
                reviewedOperation === null
              }
              onClick={() => {
                if (!reviewedOperation) return;
                setStarted(true);
                // A mutation can move this dialog's own project (archive), unmounting
                // it before the terminal event; the refresh and the archive's undo
                // toast must still happen, so both run from the settled run.
                void run({ environmentId, operationId, operation: reviewedOperation }).then(
                  (result) => {
                    if (!mounted.current) notifyStaveMutation(environmentId);
                    if (result._tag === "Success" && result.value.status === "finished")
                      showStaveArchiveUndoToast(environmentId, result.value.result);
                  },
                );
              }}
            >
              {forced ? gt("Confirm force") : gt("Confirm")}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
