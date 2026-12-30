import { msg, T, useGT, useMessages } from "gt-react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import {
  SendIcon,
  RefreshCwIcon,
  EyeIcon,
  EyeOffIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  ClockIcon,
  MinusCircleIcon,
  MessageSquareIcon,
} from "lucide-react";
import {
  mergeHandoffMessage,
  selectMergeHandoffThread,
} from "@lecturn/client-runtime/state/pullRequestHandoff";
import {
  activityVisualState,
  runActivityState,
  watchActivityStates,
  watchManagerActivityState,
  describeThreadActivity,
  threadActivityExcerpt,
} from "@lecturn/client-runtime/state/activityContext";
import { ActivityWatchFrame, ActivityWatchState, ActivityCheckBar } from "./ActivityWatchVisual";
import {
  CHECK_STATUS_LABELS,
  PULL_REQUEST_STATE_LABELS,
  REQUIRED_CHECKS_LABELS,
  WATCH_MANAGER_LABELS,
} from "./pullRequestWatchLabels";
import { useEnvironment, useEnvironmentProviders } from "../../state/environments";
import { ProjectFavicon } from "../ProjectFavicon";
import { PullRequestGlyph } from "./pullRequestIcons";
import { StaveIcon } from "../StaveIcon";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { useSagaRepositoryIndex } from "../../state/stave";
import { DesktopActivityToggle } from "./DesktopActivityToggle";
import { randomUUID } from "../../lib/utils";
import { useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type PullRequestCheckStatus,
  type PullRequestRef,
  type PullRequestWatch,
  type PullRequestWatchAuthorization,
  type PullRequestWatchCommandInput,
  type PullRequestWatchObservation,
  type ThreadId,
} from "@lecturn/contracts";
import { isHiddenInProjectsMode } from "@lecturn/client-runtime/state/app-projects";
import { isRepositoryWatchManagerEligible } from "@lecturn/client-runtime/state/repositoryScope";
import { formatEnvironmentQueryError } from "../../state/query";
import { useProjects, useThreadProjection, useVisibleThreadShells } from "../../state/entities";
import { pullRequestWatchEnvironment, usePullRequestWatches } from "../../state/pullRequestWatch";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { useQuickSteer } from "./useQuickSteer";

const REQUIRED_LABELS: Readonly<Record<PullRequestWatchObservation["requiredChecks"], string>> = {
  passing: msg("Required: passing", { $context: "required CI checks" }),
  failing: msg("Required: failing", { $context: "required CI checks" }),
  pending: msg("Required: pending", { $context: "required CI checks" }),
  none: msg("Required: none", { $context: "required CI checks" }),
  unknown: msg("Required: unknown", { $context: "required CI checks" }),
};
const CI_LABELS: Readonly<Record<PullRequestWatchObservation["checksState"], string>> = {
  passing: msg("CI: passing"),
  failing: msg("CI: failing"),
  pending: msg("CI: pending"),
  none: msg("CI: none", { $context: "no CI checks exist" }),
  unknown: msg("CI: unknown"),
};
const AUTOMATIC_MERGE_LABELS: Readonly<Record<PullRequestWatchAuthorization["status"], string>> = {
  waiting: msg("Automatic merge: waiting"),
  armed: msg("Automatic merge: armed"),
  merged: msg("Automatic merge: merged"),
  "needs-authorization": msg("Automatic merge: needs authorization"),
  blocked: msg("Automatic merge: blocked"),
};

function WatchIconAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Button
          size="xs"
          variant="outline"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function CheckStatusGlyph({ status }: { status: PullRequestCheckStatus }) {
  const label = useMessages()(CHECK_STATUS_LABELS[status]);
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex shrink-0" aria-label={label} />}>
        {status === "success" ? (
          <CheckCircle2Icon className="size-3.5 text-success" />
        ) : status === "failure" ? (
          <CircleAlertIcon className="size-3.5 text-destructive" />
        ) : status === "action-required" ? (
          <CircleAlertIcon className="size-3.5 text-warning" />
        ) : status === "pending" ? (
          <ClockIcon className="size-3.5 text-primary" />
        ) : (
          <MinusCircleIcon className="size-3.5 text-muted-foreground" />
        )}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function PullRequestWatchButton({
  environmentId,
  reference,
  threadId,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  threadId?: ThreadId;
}) {
  const gt = useGT();
  const { values } = usePullRequestWatches([environmentId]);
  const watch = values[0]?.[1].watches.find(
    (item) =>
      item.reference.projectId === reference.projectId &&
      item.reference.repository.toLowerCase() === reference.repository.toLowerCase() &&
      (item.reference.host ?? "github.com").toLowerCase() ===
        (reference.host ?? "github.com").toLowerCase() &&
      item.reference.number === reference.number,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const track = useAtomCommand(pullRequestWatchEnvironment.track);
  const command = useAtomCommand(pullRequestWatchEnvironment.command);
  const [pending, setPending] = useState(false);
  if (!canOperate) return null;
  return (
    <WatchIconAction
      label={watch?.watching ? gt("Stop watching") : gt("Watch pull request")}
      disabled={pending}
      onClick={async () => {
        setPending(true);
        const attempt = async () => {
          if (watch)
            await command({
              environmentId,
              input: {
                requestId: randomUUID(),
                watchId: watch.id,
                action: watch.watching ? "pause" : "resume",
              },
            });
          else
            await track({
              environmentId,
              input: {
                requestId: randomUUID(),
                reference,
                ...(threadId ? { threadId, manage: true } : {}),
              },
            });
        };
        return await attempt().finally(() => {
          setPending(false);
        });
      }}
    >
      {watch?.watching ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
    </WatchIconAction>
  );
}

function WatchCard({
  environmentId,
  watch,
}: {
  environmentId: EnvironmentId;
  watch: PullRequestWatch;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const projects = useProjects();
  const environment = useEnvironment(environmentId);
  const environmentProviders = useEnvironmentProviders().get(environmentId);
  const sagaIndex = useSagaRepositoryIndex(projects);
  const allThreads = useVisibleThreadShells();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const hiddenProjectIds = new Set(
    projects
      .filter((item) => item.environmentId === environmentId && isHiddenInProjectsMode(item))
      .map((item) => item.id),
  );
  const threads = allThreads.filter(
    (thread) =>
      !thread.archivedAt &&
      (thread.id === watch.managerThreadId || !hiddenProjectIds.has(thread.projectId)) &&
      isRepositoryWatchManagerEligible({ projects, sagaIndex, environmentId, thread, watch }),
  );
  const command = useAtomCommand(pullRequestWatchEnvironment.command, { reportFailure: false });
  const navigate = useNavigate();
  const steer = useQuickSteer();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const recipient = selectMergeHandoffThread(watch, threads);
  const legacyAuthorization =
    watch.authorization && !["merged", "needs-authorization"].includes(watch.authorization.status);
  const observation = watch.observation;
  const act = async (
    action: PullRequestWatchCommandInput["action"],
    extra: Partial<PullRequestWatchCommandInput> = {},
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      const result = await command({
        environmentId,
        input: { requestId: randomUUID(), watchId: watch.id, action, ...extra },
      });
      if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause));
    };
    return await attempt().finally(() => {
      setBusy(false);
    });
  };
  const manager = allThreads.find(
    (thread) => thread.environmentId === environmentId && thread.id === watch.managerThreadId,
  );
  const managerMessages = useThreadProjection(
    manager ? { environmentId, threadId: manager.id } : null,
  )?.projection.messages;
  const project = projects.find(
    (candidate) =>
      candidate.environmentId === environmentId &&
      candidate.id === (manager?.projectId ?? watch.reference.projectId),
  );
  const provider = environmentProviders?.find(
    (candidate) => candidate.instanceId === manager?.modelSelection.instanceId,
  );
  const model = provider?.models.find(
    (candidate) =>
      candidate.slug === manager?.modelSelection.model ||
      (manager && candidate.aliases?.includes(manager.modelSelection.model)),
  );
  const state = activityVisualState({
    states:
      environment?.connection.phase !== "connected"
        ? ["offline"]
        : [
            error ? "failed" : null,
            busy ? "active" : null,
            ...watchActivityStates(watch),
            manager?.hasPendingApprovals || manager?.hasPendingUserInput
              ? "attention"
              : manager?.runtime
                ? runActivityState(manager.runtime.status)
                : watch.managerStatus === "offline"
                  ? "idle"
                  : watchManagerActivityState(watch.managerStatus),
          ],
    ...(watch.watching ? { checks: observation?.checks ?? [] } : {}),
  });
  const stateDetail = [
    watch.watching
      ? gt("Watching", { $context: "pull request watch" })
      : gt("Paused", { $context: "pull request watch" }),
    resolveMessage(WATCH_MANAGER_LABELS[watch.managerStatus]),
    observation ? resolveMessage(PULL_REQUEST_STATE_LABELS[observation.state]) : gt("Unobserved"),
  ].join(" · ");
  return (
    <ActivityWatchFrame state={state}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted-foreground">
            {watch.reference.repository} #{watch.reference.number}
          </div>
          <strong className="mt-0.5 block">
            {observation?.title ?? gt("Awaiting observation")}
          </strong>
        </div>
        <ActivityWatchState state={state} detail={stateDetail} />
      </div>
      {project || manager ? (
        <div className="space-y-1.5 rounded-md bg-background/30 p-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {project ? (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {project.stave ? <StaveIcon className="size-3.5 text-primary" /> : null}
                {!project.stave || project.projectIcon || project.faviconPath ? (
                  <ProjectFavicon
                    project={{
                      environmentId,
                      workspaceRoot: project.workspaceRoot,
                      title: project.title,
                      faviconPath: project.faviconPath,
                      projectIcon: project.projectIcon,
                    }}
                    className="size-3.5"
                  />
                ) : null}
                <span className="max-w-56 truncate">{project.title}</span>
              </span>
            ) : null}
            {provider ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      tabIndex={0}
                      className="inline-flex min-w-0 items-center gap-1.5 rounded"
                    />
                  }
                >
                  <ProviderInstanceIcon
                    driverKind={provider.driver}
                    displayName={provider.displayName ?? provider.instanceId}
                    accentColor={provider.accentColor}
                    showBadge={
                      (environmentProviders?.filter(
                        (candidate) => candidate.driver === provider.driver,
                      ).length ?? 0) > 1
                    }
                    iconClassName="size-3.5"
                  />
                  <span className="max-w-56 truncate">
                    {model
                      ? getTriggerDisplayModelName(model, provider.driver)
                      : manager?.modelSelection.model}
                  </span>
                </TooltipTrigger>
                <TooltipPopup>{provider.displayName ?? provider.instanceId}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
          {manager ? (
            <>
              <button
                type="button"
                data-lecturn-hover
                className="flex max-w-full items-center gap-1.5 rounded text-left text-xs font-medium hover:text-primary"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId, threadId: manager.id },
                  })
                }
              >
                <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{manager.title}</span>
              </button>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {threadActivityExcerpt(manager, resolveMessage, managerMessages)}
              </p>
            </>
          ) : null}
        </div>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <div tabIndex={0} className="flex items-center gap-2 text-xs text-muted-foreground" />
          }
        >
          <span>
            {observation
              ? resolveMessage(PULL_REQUEST_STATE_LABELS[observation.state])
              : gt("Unknown")}
          </span>
          <span aria-label={stateDetail} className="inline-flex items-center gap-1">
            {watch.watching ? (
              <EyeIcon aria-hidden className="size-3.5" />
            ) : (
              <EyeOffIcon aria-hidden className="size-3.5" />
            )}
          </span>
          <span className="ml-auto">
            {resolveMessage(REQUIRED_LABELS[observation?.requiredChecks ?? "unknown"])}
          </span>
        </TooltipTrigger>
        <TooltipPopup>
          {stateDetail}.{" "}
          {observation
            ? [
                resolveMessage(CI_LABELS[observation.checksState]),
                resolveMessage(REQUIRED_CHECKS_LABELS[observation.requiredChecks]),
                gt("Observed {time}", { time: new Date(observation.observedAt).toLocaleString() }),
              ].join(". ")
            : gt("Not yet observed")}
        </TooltipPopup>
      </Tooltip>
      {observation?.checks.length ? <ActivityCheckBar checks={observation.checks} /> : null}
      {observation?.checks.length ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {gt("CI jobs ({count})", { count: observation.checks.length })}
          </summary>
          <ul className="mt-2 space-y-2">
            {observation.checks.map((check) => (
              <li key={JSON.stringify(check)} className="flex items-center gap-2 text-xs">
                <CheckStatusGlyph status={check.status} />
                <span>
                  {check.name}
                  {check.description ? (
                    <span className="block text-muted-foreground">{check.description}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {watch.error ? (
        <p role="alert" className="text-destructive">
          {watch.error}
        </p>
      ) : null}
      {watch.authorization ? (
        <p>
          {[
            resolveMessage(AUTOMATIC_MERGE_LABELS[watch.authorization.status]),
            legacyAuthorization ? gt("Revoke before handing off") : null,
            watch.authorization.message,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {canOperate ? (
        <div className="flex flex-wrap items-center gap-2">
          <WatchIconAction
            label={watch.watching ? gt("Stop watching") : gt("Resume watch")}
            disabled={busy}
            onClick={() => void act(watch.watching ? "pause" : "resume")}
          >
            {watch.watching ? (
              <EyeOffIcon className="size-3.5" />
            ) : (
              <EyeIcon className="size-3.5" />
            )}
          </WatchIconAction>
          <WatchIconAction
            label={gt("Refresh pull request")}
            disabled={busy}
            onClick={() => void act("refresh")}
          >
            <RefreshCwIcon className="size-3.5" />
          </WatchIconAction>
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button
                size="xs"
                disabled={
                  busy || observation?.state !== "open" || !recipient || !!legacyAuthorization
                }
                onClick={async () => {
                  if (!recipient || busy) return;
                  setBusy(true);
                  setError(null);
                  const attempt = async () => {
                    if (!watch.managerThreadId) {
                      const assigned = await command({
                        environmentId,
                        input: {
                          requestId: randomUUID(),
                          watchId: watch.id,
                          action: "set-manager",
                          expectedBinding: watch.binding,
                          managerThreadId: recipient.id,
                        },
                      });
                      if (assigned._tag === "Failure")
                        throw new Error(formatEnvironmentQueryError(assigned.cause));
                    }
                    await steer(environmentId, recipient.id, mergeHandoffMessage(watch));
                    setSentTo(recipient.title);
                  };
                  return await attempt()
                    .catch((cause: unknown) => {
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : gt("Could not send merge instructions."),
                      );
                    })
                    .finally(() => {
                      setBusy(false);
                    });
                }}
              >
                <PullRequestGlyph.merged className="size-3.5" /> <T>Merge when ready</T>
              </Button>
            </TooltipTrigger>
            <TooltipPopup>
              {legacyAuthorization
                ? gt("Revoke the existing automatic merge authorization first")
                : recipient
                  ? gt("Send merge instructions to {title}", { title: recipient.title })
                  : gt("Choose a managing thread below")}
            </TooltipPopup>
          </Tooltip>
          <span className="text-xs text-muted-foreground" role="status">
            {sentTo
              ? gt("Sent to {thread}", { thread: sentTo })
              : recipient
                ? `→ ${recipient.title}`
                : gt("Choose a managing thread")}
          </span>
          {watch.authorization ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void act("revoke-merge")}
            >
              <T>Revoke merge</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      {canOperate || manager ? (
        <details className="space-y-3">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            <MessageSquareIcon className="mr-1 inline size-3.5" />{" "}
            {recipient ? gt("Agent") : gt("Choose agent")}
          </summary>
          <div className="flex flex-wrap items-center gap-2">
            {canOperate ? (
              <label>
                <T>Managing thread</T>{" "}
                <select
                  className="max-w-64 rounded border bg-background p-1"
                  value={watch.managerThreadId ?? ""}
                  disabled={busy}
                  onChange={(event) =>
                    void act("set-manager", {
                      managerThreadId: (event.target.value || null) as ThreadId | null,
                    })
                  }
                >
                  <option value="">
                    <T>Unassigned</T>
                  </option>
                  {threads.map((thread) => (
                    <option key={thread.id} value={thread.id}>
                      {thread.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {manager ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId, threadId: manager.id },
                  })
                }
              >
                <T>Open thread</T>
              </Button>
            ) : null}
          </div>
          {manager ? (
            <p className="whitespace-pre-line text-xs text-muted-foreground">
              {describeThreadActivity(manager, resolveMessage, managerMessages)}
            </p>
          ) : null}
          {manager && canOperate ? (
            <form
              className="flex gap-2"
              onSubmit={async (event) => {
                event.preventDefault();
                if (!text.trim() || busy) return;
                setBusy(true);
                setError(null);
                const submitted = text;
                const attempt = async () => {
                  await steer(environmentId, manager.id, submitted);
                  setText((current) => (current === submitted ? "" : current));
                };
                return await attempt()
                  .catch((cause: unknown) => {
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : gt("Could not send steering message."),
                    );
                  })
                  .finally(() => {
                    setBusy(false);
                  });
              }}
            >
              <input
                aria-label={gt("Steer managing thread")}
                placeholder={gt("Steer managing thread…")}
                className="min-w-0 flex-1 rounded border bg-background px-2 py-1"
                maxLength={8000}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <Button size="xs" disabled={busy || !text.trim()}>
                <SendIcon className="size-3.5" /> <T>Send</T>
              </Button>
            </form>
          ) : null}
        </details>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </ActivityWatchFrame>
  );
}

export function PullRequestWatchSection({
  environmentIds,
  projectIdsByEnvironment,
}: {
  environmentIds: readonly EnvironmentId[];
  projectIdsByEnvironment?: readonly {
    environmentId: EnvironmentId;
    projectIds?: readonly ProjectId[];
  }[];
}) {
  const gt = useGT();
  const query = usePullRequestWatches(environmentIds);
  const errors = query.errors;
  const values = query.values.map(([environmentId, snapshot]) => {
    // A long project list is split into several scopes for the same environment.
    const scopes = projectIdsByEnvironment?.filter(
      (scope) => scope.environmentId === environmentId,
    );
    return [
      environmentId,
      {
        ...snapshot,
        watches: snapshot.watches.filter(
          (watch) =>
            !scopes ||
            scopes.some(
              ({ projectIds }) => !projectIds || projectIds.includes(watch.reference.projectId),
            ),
        ),
      },
    ] as const;
  });
  const [openHistory, setOpenHistory] = useState<ReadonlySet<EnvironmentId>>(new Set());
  return (
    <details className="rounded-lg border p-3" open>
      <summary className="cursor-pointer text-sm font-medium">
        {gt("Watched pull requests ({count})", {
          count: values.reduce(
            (total, [, snapshot]) =>
              total + snapshot.watches.filter((watch) => watch.watching).length,
            0,
          ),
        })}
      </summary>
      <div className="mt-3 space-y-3">
        <DesktopActivityToggle />
        {[...new Set(errors)].map((error) => (
          <p role="alert" key={error} className="text-xs text-destructive">
            {error}
          </p>
        ))}
        {values.map(([environmentId, snapshot]) => (
          <div key={environmentId} className="space-y-3">
            {snapshot.watches
              .filter((watch) => watch.watching)
              .map((watch) => (
                <WatchCard key={watch.id} environmentId={environmentId} watch={watch} />
              ))}
            {snapshot.watches.some((watch) => !watch.watching) ? (
              <details
                className="rounded border p-2"
                onToggle={(event) => {
                  const open = event.currentTarget.open;
                  setOpenHistory((current) => {
                    const next = new Set(current);
                    if (open) next.add(environmentId);
                    else next.delete(environmentId);
                    return next;
                  });
                }}
              >
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  {gt("Watch history ({count})", {
                    count: snapshot.watches.filter((watch) => !watch.watching).length,
                  })}
                </summary>
                <div className="mt-2 space-y-3">
                  {(openHistory.has(environmentId) ? snapshot.watches : [])
                    .filter((watch) => !watch.watching)
                    .map((watch) => (
                      <WatchCard key={watch.id} environmentId={environmentId} watch={watch} />
                    ))}
                </div>
              </details>
            ) : null}
          </div>
        ))}
        {values.every(([, snapshot]) => snapshot.watches.every((watch) => !watch.watching)) ? (
          <p className="text-xs text-muted-foreground">
            <T>Watch a pull request to follow checks and send instructions to its agent.</T>
          </p>
        ) : null}
      </div>
    </details>
  );
}
