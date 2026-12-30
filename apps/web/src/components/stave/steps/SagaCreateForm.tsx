import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@lecturn/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useNavigate } from "@tanstack/react-router";
import { m } from "../../../i18n/messages";
import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { openExistingProjectAndThread } from "../../../lib/addProject";
import { notifyStaveMutation } from "../../../staveMutation";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import { staveDryRun } from "../../../state/stave";
import { randomUUID } from "../../../lib/utils";
import { staveOperations } from "../../../state/staveOperations";
import { useAtomCommand } from "../../../state/use-atom-command";
import { closeStaveWizard } from "../../../staveWizard";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Textarea } from "../../ui/textarea";
import {
  buildCreateSagaOperation,
  createInitialSagaWizardState,
  type StaveSagaWizardState,
  syncRepoRows,
  toggleMemoryEntry,
  validateSagaWizard,
  validateSpaceId,
} from "@lecturn/client-runtime/state/stave-space-wizard";
import {
  ExistingStaveSpacePicker,
  StaveWizardModeToggle,
  type StaveWizardMode,
} from "../ExistingStaveSpacePicker";
import { StaveOperationProgress } from "../StaveOperationProgress";
import { StaveRepoPicker } from "../StaveRepoPicker";
import { useStaveWizardData } from "../useStaveWizardData";
import { MemoryStep } from "./MemoryStep";

/** No operation started yet: the placeholder atom stays `idle`. */
const IDLE_OPERATION_ID = "stave-saga-form:idle";

/**
 * The `kind: "saga"` wizard: one form for `stave saga create` (id, title,
 * spec, reference repos, memory) followed by the operation's progress.
 */
export function SagaCreateForm(props: {
  readonly environmentId: EnvironmentId;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { environmentId, onBusyChange } = props;
  const gt = useGT();
  const messages = useMessages();
  const data = useStaveWizardData(environmentId);
  const { context } = data;
  const [state, setState] = useState<StaveSagaWizardState>(() =>
    createInitialSagaWizardState(context.repos),
  );
  const [operationId, setOperationId] = useState<string | null>(null);
  const [mode, setMode] = useState<StaveWizardMode>("new");
  const [pickerBusy, setPickerBusy] = useState(false);
  const runOperation = useAtomCommand(staveOperations.run, { reportFailure: false });
  const operation = useAtomValue(staveOperations.stateAtom(operationId ?? IDLE_OPERATION_ID));
  const running =
    operationId !== null && operation.status !== "finished" && operation.status !== "failed";
  const terminal = operation.status === "finished" || operation.status === "failed";
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const opened = useRef(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const result = operation.status === "finished" ? operation.result : undefined;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- notifies the Stave mutation bus and navigates the router to the created saga once the operation finishes
  useEffect(() => {
    if (result?.kind !== "createSaga" || opened.current) return;
    opened.current = true;
    notifyStaveMutation(environmentId);
    void openExistingProjectAndThread({
      environmentId,
      projectId: result.result.projectId,
      sequence: result.result.sequence,
      navigate,
      handleNewThread,
    }).then((outcome) => {
      if (outcome.status === "failed") {
        setOpenError(thrownErrorMessage(outcome.error, m) ?? m(msg("Opening the saga failed.")));
      } else closeStaveWizard();
    });
  }, [environmentId, result, navigate, handleNewThread]);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- reports the running operation or picker task to the wizard's close guard and clears it on unmount
  useEffect(() => {
    onBusyChange(running || pickerBusy);
    return () => onBusyChange(false);
  }, [onBusyChange, pickerBusy, running]);

  // Reference rows follow the registry, adjusted in render when it changes.
  const [seenRepos, setSeenRepos] = useState(context.repos);
  if (seenRepos !== context.repos) {
    setSeenRepos(context.repos);
    setState((current) => ({
      ...current,
      references: syncRepoRows(current.references, context.repos),
    }));
  }

  const dryRun = useAtomCommand(staveDryRun, { reportFailure: false });
  const payload = buildCreateSagaOperation(state);
  const payloadKey = JSON.stringify([environmentId, payload]);
  const [preview, setPreview] = useState<{
    key: string;
    plan?: readonly string[];
    error?: string;
  } | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const currentPreview = preview?.key === payloadKey ? preview : null;
  const gate = validateSagaWizard(state, context.spaces, messages);
  const id = validateSpaceId(state.sagaId, context.spaces, messages);
  const idMessage = state.sagaId.length > 0 && !id.ok ? id.message : undefined;

  const create = () => {
    if (!gate.ok || operationId !== null || previewPending) return;
    if (!currentPreview?.plan) {
      setPreviewPending(true);
      void dryRun({ environmentId, input: { operation: payload } }).then((result) => {
        if (result._tag === "Success") setPreview({ key: payloadKey, plan: result.value.plan });
        else {
          const error = squashAtomCommandFailure(result);
          setPreview({
            key: payloadKey,
            error: thrownErrorMessage(error, m) ?? gt("Could not preview saga creation."),
          });
        }
        setPreviewPending(false);
      });
      return;
    }
    const nextId = randomUUID();
    setOperationId(nextId);
    void runOperation({
      environmentId,
      operationId: nextId,
      operation: payload,
    });
  };

  if (mode === "existing") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            <T>Existing Stave saga</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Add a saga that is not a project yet, or restore an archived one; its archived members
              come back with it.
            </T>
          </DialogDescription>
          {pickerBusy ? null : <StaveWizardModeToggle kind="saga" mode={mode} onChange={setMode} />}
        </DialogHeader>
        <ExistingStaveSpacePicker
          environmentId={environmentId}
          kind="saga"
          onBusyChange={setPickerBusy}
        />
      </>
    );
  }

  return (
    <div
      className="contents"
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        const target = event.target;
        if (!(target instanceof HTMLInputElement)) return;
        event.preventDefault();
        create();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>New Stave saga</T>
        </DialogTitle>
        <DialogDescription>
          <T>A saga groups spaces that land in order. Members join it from the space wizard.</T>
        </DialogDescription>
        {operationId === null ? (
          <StaveWizardModeToggle kind="saga" mode={mode} onChange={setMode} />
        ) : null}
      </DialogHeader>
      <DialogPanel>
        {operationId !== null ? (
          <div className="flex flex-col gap-3">
            <StaveOperationProgress
              environmentId={environmentId}
              operationId={operationId}
              spaceId={state.sagaId.trim()}
            />
            {openError ? (
              <Alert variant="error">
                <AlertTitle>
                  <T>Could not open saga</T>
                </AlertTitle>
                <AlertDescription>{openError}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {data.error !== null ? (
              <Alert variant="error">
                <AlertTitle>
                  <T>Could not read the Stave registry</T>
                </AlertTitle>
                <AlertDescription>{data.error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="stave-saga-id">
                <T>Saga id</T>
              </Label>
              <Input
                id="stave-saga-id"
                autoFocus
                size="sm"
                value={state.sagaId}
                placeholder="my-saga"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={idMessage === undefined ? undefined : true}
                onChange={(event) => setState({ ...state, sagaId: event.target.value })}
              />
              {idMessage !== undefined ? (
                <p className="text-xs text-destructive-foreground">{idMessage}</p>
              ) : id.warning !== undefined ? (
                <p className="text-xs text-muted-foreground">{id.warning}</p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="stave-saga-title">
                {gt("Title", { $context: "field label, the title of the space or saga" })}
              </Label>
              <Input
                id="stave-saga-title"
                size="sm"
                value={state.title}
                placeholder={
                  state.sagaId.trim().length > 0 ? state.sagaId.trim() : gt("defaults to id")
                }
                onChange={(event) => setState({ ...state, title: event.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="stave-saga-spec">
                {gt("Spec", { $context: "field label, a specification document" })}
              </Label>
              <Textarea
                id="stave-saga-spec"
                size="sm"
                rows={4}
                value={state.specText}
                placeholder={gt("What the saga delivers as a whole.")}
                onChange={(event) => setState({ ...state, specText: event.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-medium">
                {gt("References", { $context: "repositories a Stave space may read but not edit" })}
              </p>
              <StaveRepoPicker
                rows={state.references}
                registry={context.repos}
                listClassName="flex flex-col gap-2 p-0.5"
                empty={
                  <p className="text-xs text-muted-foreground">
                    {data.isPending
                      ? gt("Loading registry…")
                      : gt("No repos are registered with Stave yet.")}
                  </p>
                }
                renderRow={(row) => (
                  <div key={row.repo} className="flex flex-wrap items-center gap-2">
                    <Label variant="checkbox" className="min-w-40">
                      <Checkbox
                        data-lecturn-hover
                        checked={row.mode === "reference"}
                        onCheckedChange={(checked) =>
                          setState({
                            ...state,
                            references: state.references.map((entry) =>
                              entry.repo === row.repo
                                ? { ...entry, mode: checked === true ? "reference" : "none" }
                                : entry,
                            ),
                          })
                        }
                      />
                      {row.repo}
                    </Label>
                    {row.mode === "reference" ? (
                      <Input
                        size="sm"
                        font="mono"
                        className="min-w-40 flex-1"
                        value={row.ref}
                        placeholder={gt("pin to a ref")}
                        spellCheck={false}
                        aria-label={gt("{repo} reference", {
                          repo: row.repo,
                          $context: "git ref a referenced repository is pinned to",
                        })}
                        onChange={(event) =>
                          setState({
                            ...state,
                            references: state.references.map((entry) =>
                              entry.repo === row.repo
                                ? { ...entry, ref: event.target.value }
                                : entry,
                            ),
                          })
                        }
                      />
                    ) : null}
                  </div>
                )}
              />
            </div>
            {context.memoryAvailable ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-sm font-medium">
                  {gt("Memory", { $context: "agent memory stores of a Stave space" })}
                </p>
                <MemoryStep
                  memory={state.memory}
                  context={context}
                  onToggle={(spec) =>
                    setState({ ...state, memory: toggleMemoryEntry(state.memory, spec) })
                  }
                />
              </div>
            ) : null}
          </div>
        )}
        {operationId === null && currentPreview?.plan ? (
          <div className="mt-4 rounded-lg border p-3">
            <p className="mb-2 text-sm font-medium">
              <T>Creation plan</T>
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-xs">
              {currentPreview.plan.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>
        ) : null}
        {operationId === null && currentPreview?.error ? (
          <p className="mt-3 text-xs text-destructive-foreground">{currentPreview.error}</p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        {operationId === null ? (
          <>
            {!gate.ok && state.sagaId.length > 0 ? (
              <p className="self-center text-xs text-muted-foreground sm:me-auto">{gate.message}</p>
            ) : null}
            <Button variant="outline" onClick={closeStaveWizard}>
              <T>Cancel</T>
            </Button>
            <Button disabled={!gate.ok || previewPending} onClick={create}>
              {previewPending
                ? gt("Reading plan…")
                : currentPreview?.plan
                  ? gt("Create saga")
                  : gt("Review plan")}
            </Button>
          </>
        ) : terminal ? (
          <Button variant="outline" onClick={closeStaveWizard}>
            <T>Close</T>
          </Button>
        ) : (
          <Button disabled>
            <T>Creating…</T>
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}
