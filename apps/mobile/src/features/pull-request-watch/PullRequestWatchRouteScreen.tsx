import { T, msg, useGT, useMessages } from "gt-react-native";
import { AccountTintScope } from "../../lib/AccountTintScope";
import { PullRequestWatchAccountGuard } from "./PullRequestWatchAccountGuard";
import { ArcaneBackdrop } from "../../components/ArcaneBackdrop";
import { GlassCard } from "../../components/GlassCard";
import { WatchActivityFrame, WatchCheckSegments } from "./WatchActivityVisuals";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { cardIsVisible } from "./watch-visuals";
import { ProviderIcon } from "../../components/ProviderIcon";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import {
  mergeHandoffMessage,
  selectMergeHandoffThread,
} from "@lecturn/client-runtime/state/pullRequestHandoff";
import { useThreadProjection } from "../../state/use-thread-detail";
import {
  activityVisualColor,
  activityVisualState,
  runActivityState,
  watchActivityStates,
  watchManagerActivityState,
  activityStateLabel,
  activityVisualPresentation,
  describeThreadActivity,
  threadActivityExcerpt,
} from "@lecturn/client-runtime/state/activityContext";
import { useMobileSagaIndex } from "../../state/stave";
import { isRepositoryWatchManagerEligible } from "@lecturn/client-runtime/state/repositoryScope";
import { useNavigation, useIsFocused, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  MessageId,
  type PullRequestCheck,
  type PullRequestState,
  type PullRequestWatch,
  type PullRequestWatchAuthorization,
  type PullRequestWatchObservation,
  type PullRequestWatchCommandInput,
  type ThreadId,
} from "@lecturn/contracts";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import * as Cause from "effect/Cause";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { NativeHeaderPage } from "../../components/ui/NativeHeaderPage";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { uuidv4 } from "../../lib/uuid";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import {
  useThreadShell,
  useVisibleThreadShells,
  useProjects,
  useEnvironmentServerConfig,
} from "../../state/entities";
import { listedThreadShells } from "../../state/listed-entities";
import { useEnvironmentQuery } from "../../state/query";
import { pullRequestWatchEnvironment } from "../../state/pull-request-watch";
import { environmentSession } from "../../state/session";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { useOpenThreadOverPage } from "../layout/workspace/useOpenThreadOverPage";

const PULL_REQUEST_STATE_LABELS: Readonly<Record<PullRequestState, string>> = {
  open: msg("open", { $context: "pull request state" }),
  closed: msg("closed", { $context: "pull request state" }),
  merged: msg("merged", { $context: "pull request state" }),
};
const CI_LABELS: Readonly<Record<PullRequestWatchObservation["checksState"], string>> = {
  passing: msg("CI passing"),
  failing: msg("CI failing"),
  pending: msg("CI pending"),
  none: msg("CI none", { $context: "no CI checks exist" }),
  unknown: msg("CI unknown"),
};
const REQUIRED_CHECKS_LABELS: Readonly<Record<PullRequestWatchObservation["checksState"], string>> =
  {
    passing: msg("Required checks: passing"),
    failing: msg("Required checks: failing"),
    pending: msg("Required checks: pending"),
    none: msg("Required checks: none"),
    unknown: msg("Required checks: unknown"),
  };
const CHECK_STATUS_LABELS: Readonly<Record<PullRequestCheck["status"], string>> = {
  pending: msg("pending", { $context: "CI check status" }),
  "action-required": msg("action-required", { $context: "CI check status" }),
  success: msg("success", { $context: "CI check status" }),
  failure: msg("failure", { $context: "CI check status" }),
  skipped: msg("skipped", { $context: "CI check status" }),
  neutral: msg("neutral", { $context: "CI check status" }),
  cancelled: msg("cancelled", { $context: "CI check status" }),
};
const MANAGER_STATUS_LABELS: Readonly<Record<PullRequestWatch["managerStatus"], string>> = {
  working: msg("working", { $context: "status of the thread that manages a pull request" }),
  monitoring: msg("monitoring", { $context: "status of the thread that manages a pull request" }),
  idle: msg("idle", { $context: "status of the thread that manages a pull request" }),
  offline: msg("offline", { $context: "status of the thread that manages a pull request" }),
  unassigned: msg("unassigned", { $context: "status of the thread that manages a pull request" }),
};
const AUTOMATIC_MERGE_LABELS: Readonly<Record<PullRequestWatchAuthorization["status"], string>> = {
  waiting: msg("Automatic merge: waiting"),
  armed: msg("Automatic merge: armed"),
  merged: msg("Automatic merge: merged"),
  "needs-authorization": msg("Automatic merge: needs-authorization"),
  blocked: msg("Automatic merge: blocked"),
};

function Action(props: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-11 justify-center rounded-full border border-border bg-glass-surface px-4 py-2 active:bg-subtle-strong disabled:opacity-40"
    >
      <View className="flex-row items-center gap-2">
        {props.icon ? (
          <SymbolView name={props.icon} size={18} tintColorClassName="accent-primary" />
        ) : null}
        <Text className="text-primary font-lecturn-medium">{props.label}</Text>
      </View>
    </Pressable>
  );
}

function Disclosure(props: {
  label: string;
  icon: AppSymbolName;
  children: ReactNode;
  summary?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <GlassCard radius={22}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${props.label}${props.summary ? `, ${props.summary}` : ""}`}
        onPress={() => setExpanded((value) => !value)}
        className="min-h-14 flex-row items-center gap-2.5 px-4 py-3"
      >
        <SymbolView name={props.icon} size={19} tintColorClassName="accent-primary" />
        <Text className="font-lecturn-medium text-foreground">{props.label}</Text>
        <Text className="flex-1 text-right text-xs text-foreground-muted" numberOfLines={1}>
          {props.summary}
        </Text>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {expanded ? <View className="gap-3 px-4 pb-4">{props.children}</View> : null}
    </GlassCard>
  );
}

function StatusCue(props: {
  icon: AppSymbolName;
  label: string;
  value: string;
  tone?: "good" | "bad" | "pending" | "neutral";
}) {
  const { themeAppearance } = useAppearancePreferences();
  return (
    <View
      accessible
      accessibilityLabel={`${props.label}: ${props.value}`}
      className="flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-glass-surface px-3 py-2"
    >
      <SymbolView
        name={props.icon}
        size={16}
        tintColor={
          props.tone === "good"
            ? activityVisualColor("complete", themeAppearance)
            : props.tone === "bad"
              ? activityVisualColor("failed", themeAppearance)
              : props.tone === "pending"
                ? activityVisualColor("active", themeAppearance)
                : activityVisualColor("idle", themeAppearance)
        }
      />
      <Text className="text-xs text-foreground-muted">{props.value}</Text>
    </View>
  );
}

function checkIcon(status: string): AppSymbolName {
  return status === "success"
    ? "checkmark.circle"
    : status === "action-required"
      ? "exclamationmark.triangle"
      : status === "failure"
        ? "xmark.circle.fill"
        : status === "pending"
          ? "clock"
          : "ellipsis.circle";
}

function ManagerChoice(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const gt = useGT();
  const thread = useThreadShell({ environmentId: props.environmentId, threadId: props.threadId });
  if (!thread) return null;
  return (
    <Action
      label={thread.title}
      accessibilityLabel={
        props.selected
          ? gt("Managing: {title}", { title: thread.title })
          : gt("Assign manager: {title}", { title: thread.title })
      }
      icon={props.selected ? "checkmark.circle" : "text.bubble"}
      disabled={props.disabled}
      onPress={props.onPress}
    />
  );
}

/** URLs select a watch only. Every write requires the authenticated session and a user action. */
export function PullRequestWatchRouteScreen({
  route,
}: StaticScreenProps<{ environmentId: string; watchId: string; accountId?: string }>) {
  const gt = useGT();
  const content = (
    <View className="flex-1 bg-screen">
      <ArcaneBackdrop />
      <PullRequestWatchControls
        key={`${route.params.environmentId}:${route.params.watchId}`}
        environmentId={EnvironmentId.make(route.params.environmentId)}
        watchId={route.params.watchId}
      />
    </View>
  );
  return (
    <NativeHeaderPage title={gt("Pull request watch")}>
      <PullRequestWatchAccountGuard
        environmentId={route.params.environmentId}
        accountId={route.params.accountId}
      >
        <AccountTintScope environmentId={EnvironmentId.make(route.params.environmentId)}>
          {content}
        </AccountTintScope>
      </PullRequestWatchAccountGuard>
    </NativeHeaderPage>
  );
}

function PullRequestWatchControls({
  environmentId,
  watchId,
}: {
  readonly environmentId: EnvironmentId;
  readonly watchId: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { themeAppearance } = useAppearancePreferences();
  const navigation = useNavigation();
  const openThread = useOpenThreadOverPage();
  const focused = useIsFocused();
  const projects = useProjects();
  const config = useEnvironmentServerConfig(environmentId);
  const [viewport, setViewport] = useState({ y: 0, height: 0 });
  const [cardLayouts, setCardLayouts] = useState<Record<string, { y: number; height: number }>>({});
  const sagaIndex = useMobileSagaIndex(projects, true);
  const threads = useVisibleThreadShells();
  const runtime = useRemoteEnvironmentRuntime(environmentId);
  const access = useEnvironmentQuery(environmentSession.sessionStateAtom(environmentId));
  const connected = runtime?.connectionState === "connected";
  const authenticated = access.data?.authenticated === true;
  const canOperate =
    connected &&
    authenticated &&
    access.data?.scopes?.includes(AuthOrchestrationOperateScope) === true;
  const query = useEnvironmentQuery(
    authenticated && connected
      ? pullRequestWatchEnvironment.list({ environmentId, input: {} })
      : null,
  );
  const watch = query.data?.watches.find((item) => item.id === watchId);
  const manager = useThreadShell(
    watch?.managerThreadId ? { environmentId, threadId: watch.managerThreadId } : null,
  );
  const managerDetail = useThreadProjection({
    environmentId: focused && connected && authenticated && manager ? environmentId : null,
    threadId: focused && connected && authenticated ? (manager?.id ?? null) : null,
  });
  const runCommand = useAtomCommand(pullRequestWatchEnvironment.command, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [steer, setSteer] = useState("");
  const [queued, setQueued] = useState(false);
  const [mergeQueuedTo, setMergeQueuedTo] = useState<string | null>(null);
  const observation = watch?.observation;
  const eligibleManagers = watch
    ? listedThreadShells(projects, threads).filter(
        (thread) =>
          !thread.archivedAt &&
          isRepositoryWatchManagerEligible({ projects, sagaIndex, environmentId, thread, watch }),
      )
    : [];
  const recipient = watch ? selectMergeHandoffThread(watch, eligibleManagers) : null;
  const legacyAuthorization =
    watch?.authorization && !["merged", "needs-authorization"].includes(watch.authorization.status);
  const command = async (input: Omit<PullRequestWatchCommandInput, "requestId" | "watchId">) => {
    if (!canOperate || !watch || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    await (async () => {
      const result = await runCommand({
        environmentId,
        input: { ...input, watchId, requestId: uuidv4() },
      });
      if (result._tag === "Failure") {
        const failure = Cause.squash(result.cause);
        setError(thrownErrorMessage(failure, m) ?? gt("Could not update the pull request watch."));
      }
    })().finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };
  const sendMergeHandoff = async () => {
    if (!canOperate || !watch || !recipient || legacyAuthorization || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    await (async () => {
      // This explicit handoff assigns the sole associated recipient before
      // delivery, so subsequent monitoring identifies who owns the work.
      if (watch.managerThreadId === null) {
        const assignment = await runCommand({
          environmentId,
          input: {
            requestId: uuidv4(),
            watchId,
            action: "set-manager",
            managerThreadId: recipient.id,
            expectedBinding: watch.binding,
          },
        });
        if (assignment._tag === "Failure") {
          const failure = Cause.squash(assignment.cause);
          throw failure instanceof Error
            ? failure
            : new Error(
                gt("Could not assign the managing thread. Merge instructions were not sent."),
              );
        }
      }
      const metadata = makeQueuedMessageMetadata();
      await enqueueThreadOutboxMessage({
        environmentId,
        threadId: recipient.id,
        messageId: MessageId.make(metadata.messageId),
        commandId: CommandId.make(metadata.commandId),
        text: mergeHandoffMessage(watch),
        attachments: [],
        createdAt: metadata.createdAt,
      });
      setMergeQueuedTo(recipient.title);
    })()
      .catch((failure: unknown) => {
        setError(thrownErrorMessage(failure, m) ?? gt("Could not queue merge instructions."));
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };
  const sendSteer = async () => {
    const text = steer.trim();
    if (!canOperate || !manager || !text || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    await (async () => {
      const metadata = makeQueuedMessageMetadata();
      await enqueueThreadOutboxMessage({
        environmentId,
        threadId: manager.id,
        messageId: MessageId.make(metadata.messageId),
        commandId: CommandId.make(metadata.commandId),
        text,
        attachments: [],
        createdAt: metadata.createdAt,
      });
      setSteer((value) => (value.trim() === text ? "" : value));
      setQueued(true);
    })()
      .catch((failure: unknown) => {
        setError(
          thrownErrorMessage(failure, m) ??
            gt("Could not save the message. Your text is still here."),
        );
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };

  const managerProject = manager
    ? projects.find(
        (project) => project.environmentId === environmentId && project.id === manager.projectId,
      )
    : null;
  const managerProvider = config?.providers.find(
    (provider) => provider.instanceId === manager?.providerInstanceId,
  );
  const managerBlocked = manager?.hasPendingApprovals || manager?.hasPendingUserInput;
  const managerVisualState = activityVisualState({
    states: [
      !connected
        ? "offline"
        : managerBlocked
          ? "attention"
          : manager?.runtime
            ? runActivityState(manager.runtime.status)
            : watchManagerActivityState(watch?.managerStatus),
    ],
    settled: manager?.settledOverride === "settled",
  });
  const prVisualState = activityVisualState({
    states: !connected
      ? ["offline"]
      : [
          ...watchActivityStates(watch),
          managerBlocked ? "attention" : null,
          manager?.runtime
            ? runActivityState(manager.runtime.status)
            : watch?.managerStatus === "offline"
              ? "idle"
              : watchManagerActivityState(watch?.managerStatus),
        ],
    checks: observation?.checks ?? [],
  });

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-transparent"
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 32 }}
      keyboardShouldPersistTaps="handled"
      onLayout={({ nativeEvent }) =>
        setViewport((current) => ({ ...current, height: nativeEvent.layout.height }))
      }
      onScroll={({ nativeEvent }) =>
        setViewport({
          y: nativeEvent.contentOffset.y,
          height: nativeEvent.layoutMeasurement.height,
        })
      }
      scrollEventThrottle={160}
    >
      {!connected || !authenticated ? (
        <View className="gap-3">
          <Text className="text-foreground">
            <T>Connect to this environment to view current pull request state and controls.</T>
          </Text>
          <Action
            label={gt("Open connections")}
            onPress={() => navigation.navigate("Connections")}
          />
        </View>
      ) : null}
      {query.error || error ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error ?? query.error}
        </Text>
      ) : null}
      {connected && authenticated && !watch ? (
        <Text className="text-foreground-muted">
          {query.isPending
            ? gt("Loading pull request…")
            : gt("This pull request watch is unavailable.")}
        </Text>
      ) : null}
      {watch ? (
        <>
          <WatchActivityFrame
            state={prVisualState}
            visible={
              focused && connected && watch.watching && cardIsVisible(cardLayouts.pr, viewport)
            }
            onLayout={({ nativeEvent }) =>
              setCardLayouts((current) => ({ ...current, pr: nativeEvent.layout }))
            }
          >
            <Text className="text-xl font-lecturn-bold text-foreground">
              #{watch.reference.number} · {watch.reference.repository}
            </Text>
            <Text className="text-foreground">
              {observation?.title ?? gt("Waiting for the first observation")}
            </Text>
            <View className="flex-row flex-wrap items-center gap-2">
              <StatusCue
                icon={PullRequestGlyph.pullRequest}
                label={gt("Pull request")}
                value={
                  observation
                    ? m(PULL_REQUEST_STATE_LABELS[observation.state])
                    : gt("Unknown", { $context: "pull request state is not known yet" })
                }
              />
              <StatusCue
                icon={
                  observation?.checksState === "passing"
                    ? "checkmark.circle"
                    : observation?.checksState === "failing"
                      ? "xmark.circle.fill"
                      : observation?.checksState === "pending"
                        ? "clock"
                        : "ellipsis.circle"
                }
                label="CI"
                value={m(CI_LABELS[observation?.checksState ?? "unknown"])}
                tone={
                  observation?.checksState === "passing"
                    ? "good"
                    : observation?.checksState === "failing"
                      ? "bad"
                      : observation?.checksState === "pending"
                        ? "pending"
                        : "neutral"
                }
              />
              <StatusCue
                icon={watch.watching ? "eye" : "stop.fill"}
                label={gt("Watch", { $context: "noun, whether Lecturn watches this pull request" })}
                value={
                  watch.watching
                    ? gt("Watching", { $context: "pull request watch state" })
                    : gt("Paused", { $context: "pull request watch state" })
                }
              />
            </View>
            <WatchCheckSegments checks={observation?.checks ?? []} />
          </WatchActivityFrame>
          {manager ? (
            <WatchActivityFrame
              state={managerVisualState}
              visible={focused && connected && cardIsVisible(cardLayouts.manager, viewport)}
              onLayout={({ nativeEvent }) =>
                setCardLayouts((current) => ({ ...current, manager: nativeEvent.layout }))
              }
            >
              <View className="flex-row items-center gap-2">
                {managerProject ? (
                  <ProjectFavicon
                    environmentId={environmentId}
                    projectTitle={managerProject.title}
                    workspaceRoot={managerProject.workspaceRoot}
                    faviconPath={managerProject.faviconPath}
                    size={19}
                  />
                ) : null}
                <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                  {managerProject?.title ?? gt("Managing thread")}
                </Text>
                <ProviderIcon provider={managerProvider?.driver} size={18} />
                <Text
                  accessibilityLabel={activityStateLabel(managerVisualState, m)}
                  style={{
                    color: activityVisualColor(managerVisualState, themeAppearance),
                    fontSize: 18,
                  }}
                >
                  {activityVisualPresentation[managerVisualState].glyph}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Open managing thread: {title}", { title: manager.title })}
                onPress={() => openThread({ environmentId, threadId: manager.id })}
              >
                <Text className="font-lecturn-medium text-foreground" numberOfLines={2}>
                  {manager.title}
                </Text>
              </Pressable>
              <Text className="text-sm text-foreground-muted" numberOfLines={3}>
                {threadActivityExcerpt(manager, m, managerDetail?.projection.messages)}
              </Text>
            </WatchActivityFrame>
          ) : null}
          {manager ? (
            <GlassCard className="gap-3 p-4">
              <View className="flex-row items-center gap-2">
                <SymbolView
                  name="square.and.pencil"
                  size={18}
                  tintColorClassName="accent-primary"
                />
                <Text accessibilityRole="header" className="font-lecturn-medium text-foreground">
                  {gt("Steer", { $context: "verb, heading above instructions for the agent" })}
                </Text>
                <Text
                  className="min-w-0 flex-1 text-right text-xs text-foreground-muted"
                  numberOfLines={1}
                >
                  {manager.title}
                </Text>
              </View>
              <Text className="text-foreground-muted">
                {describeThreadActivity(manager, m, managerDetail?.projection.messages)}
              </Text>
              <TextInput
                accessibilityLabel={gt("Instructions for managing thread")}
                placeholder={gt("What should the agent do next?")}
                multiline
                value={steer}
                onChangeText={(value) => {
                  setSteer(value);
                  setQueued(false);
                }}
                editable={canOperate}
                className="min-h-24 rounded-2xl border border-border bg-glass-surface p-3 text-foreground"
              />
              <Action
                label={gt("Send")}
                accessibilityLabel={gt("Queue instructions for {title}", { title: manager.title })}
                icon="arrow.up"
                disabled={!canOperate || busy || !steer.trim()}
                onPress={() => {
                  void sendSteer();
                }}
              />
              {queued ? (
                <View accessibilityLiveRegion="polite" className="flex-row items-center gap-2">
                  <SymbolView
                    name="checkmark.circle"
                    size={16}
                    tintColorClassName="accent-primary"
                  />
                  <Text className="text-sm text-foreground-muted">
                    <T>Instructions queued</T>
                  </Text>
                </View>
              ) : null}
            </GlassCard>
          ) : null}
          {watch.error || watch.authorization?.message ? (
            <Text className="text-danger-foreground">
              {watch.error ?? watch.authorization?.message}
            </Text>
          ) : null}
          {!canOperate ? (
            <Text className="text-foreground-muted">
              <T>
                This connection needs permission to operate the environment before changing the
                watch or sending instructions.
              </T>
            </Text>
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            <Action
              label={gt("Refresh")}
              icon="arrow.clockwise"
              disabled={!canOperate || busy}
              onPress={() => {
                void command({ action: "refresh" });
              }}
            />
            <Action
              label={watch.watching ? gt("Pause") : gt("Resume")}
              icon={watch.watching ? "stop.fill" : "eye"}
              accessibilityLabel={watch.watching ? gt("Pause watching") : gt("Resume watching")}
              disabled={!canOperate || busy}
              onPress={() => {
                void command({ action: watch.watching ? "pause" : "resume" });
              }}
            />
            {observation?.url ? (
              <Action
                label="PR"
                icon="safari"
                accessibilityLabel={gt("Open pull request")}
                onPress={() => {
                  void tryOpenExternalUrl(observation.url, "pull-request");
                }}
              />
            ) : null}
          </View>
          <Disclosure
            label={gt("CI jobs")}
            icon="server.rack"
            summary={gt("{passed}/{total} passed", {
              passed: observation?.checks.filter((check) => check.status === "success").length ?? 0,
              total: observation?.checks.length ?? 0,
            })}
          >
            <Text className="text-xs text-foreground-muted">
              {m(REQUIRED_CHECKS_LABELS[observation?.requiredChecks ?? "unknown"])}
            </Text>
            {observation?.checks.length ? (
              observation.checks.map((check) => (
                <Pressable
                  key={`${check.name}:${check.url ?? check.description ?? ""}`}
                  accessibilityRole={check.url ? "link" : "text"}
                  accessibilityLabel={`${check.name}: ${m(CHECK_STATUS_LABELS[check.status])}${check.description ? `. ${check.description}` : ""}`}
                  disabled={!check.url}
                  onPress={() => {
                    if (check.url) void tryOpenExternalUrl(check.url, "pull-request");
                  }}
                  className="min-h-12 flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-glass-surface px-3 py-2"
                >
                  <SymbolView
                    name={checkIcon(check.status)}
                    size={18}
                    tintColor={
                      check.status === "success"
                        ? activityVisualColor("complete", themeAppearance)
                        : check.status === "failure"
                          ? activityVisualColor("failed", themeAppearance)
                          : check.status === "action-required"
                            ? activityVisualColor("attention", themeAppearance)
                            : check.status === "pending"
                              ? activityVisualColor("active", themeAppearance)
                              : activityVisualColor("idle", themeAppearance)
                    }
                  />
                  <View className="flex-1">
                    <Text className="text-sm text-foreground">{check.name}</Text>
                    {check.description ? (
                      <Text className="text-xs text-foreground-muted">{check.description}</Text>
                    ) : null}
                  </View>
                  <Text className="text-xs text-foreground-muted">
                    {m(CHECK_STATUS_LABELS[check.status])}
                  </Text>
                  {check.url ? (
                    <SymbolView
                      name="arrow.up.right"
                      size={12}
                      tintColorClassName="accent-foreground-muted"
                    />
                  ) : null}
                </Pressable>
              ))
            ) : (
              <Text className="text-foreground-muted">
                <T>No checks reported yet.</T>
              </Text>
            )}
          </Disclosure>
          <Action
            label={gt("Merge when ready")}
            icon="arrow.triangle.branch"
            disabled={
              !canOperate ||
              busy ||
              observation?.state !== "open" ||
              !recipient ||
              !!legacyAuthorization
            }
            onPress={() => void sendMergeHandoff()}
          />
          <Text className="text-foreground-muted" accessibilityLiveRegion="polite">
            {mergeQueuedTo
              ? gt("Queued for {title}", { title: mergeQueuedTo })
              : recipient
                ? gt("Send to {title}", { title: recipient.title })
                : gt("Choose a managing thread below")}
          </Text>
          {watch.authorization ? (
            <>
              {legacyAuthorization ? (
                <Text className="text-foreground-muted">
                  <T>Revoke automatic merging before handing off.</T>
                </Text>
              ) : null}
              <Action
                label={gt("Revoke automatic merge")}
                disabled={!canOperate || busy}
                onPress={() => void command({ action: "revoke-merge" })}
              />
            </>
          ) : null}
          <Disclosure
            label={gt("Manager", { $context: "the thread that manages this pull request" })}
            icon="person.crop.circle"
            summary={manager?.title ?? gt("Choose thread")}
          >
            <Text className="text-xs text-foreground-muted">
              {m(MANAGER_STATUS_LABELS[watch.managerStatus])}
            </Text>
            {eligibleManagers.map(({ id: threadId }) => (
              <ManagerChoice
                key={threadId}
                environmentId={environmentId}
                threadId={threadId}
                selected={watch.managerThreadId === threadId}
                disabled={!canOperate || busy}
                onPress={() => {
                  void command({ action: "set-manager", managerThreadId: threadId });
                }}
              />
            ))}
            {eligibleManagers.length === 0 ? (
              <Text className="text-foreground-muted">
                <T>No eligible threads in this workspace.</T>
              </Text>
            ) : null}
            {watch.managerThreadId ? (
              <View className="flex-row flex-wrap gap-2">
                <Action
                  label={gt("Open thread")}
                  icon="text.bubble"
                  onPress={() => openThread({ environmentId, threadId: watch.managerThreadId! })}
                />
                <Action
                  label={gt("Unassign")}
                  icon="xmark"
                  accessibilityLabel={gt("Unassign manager")}
                  disabled={!canOperate || busy}
                  onPress={() => {
                    void command({ action: "set-manager", managerThreadId: null });
                  }}
                />
              </View>
            ) : null}
          </Disclosure>
          <Disclosure label={gt("Details")} icon="info.circle" summary={observation?.baseBranch}>
            {observation ? (
              <Text className="text-xs text-foreground-muted">
                {gt("Observed {time}", { time: new Date(observation.observedAt).toLocaleString() })}
              </Text>
            ) : null}
            {watch.authorization ? (
              <Text className="text-xs text-foreground-muted">
                {m(AUTOMATIC_MERGE_LABELS[watch.authorization.status])}
              </Text>
            ) : null}
            {manager ? (
              <Text className="text-foreground-muted">
                {describeThreadActivity(manager, m, managerDetail?.projection.messages)}
              </Text>
            ) : null}
            <Text className="text-xs text-foreground-muted">
              <T>Merge when ready sends instructions to the thread named above.</T>
            </Text>
          </Disclosure>
        </>
      ) : null}
    </ScrollView>
  );
}
