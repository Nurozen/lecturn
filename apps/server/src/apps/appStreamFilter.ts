// @effect-diagnostics nodeBuiltinImport:off
/**
 * Server-side filtering of shell data and settings for `app:` and `embed:` sessions, so a
 * connected app never learns about projects it does not own. Every entry
 * point returns its input untouched for other sessions: their payloads stay
 * byte-identical and pay no per-item work.
 */
import * as NodeCrypto from "node:crypto";

import {
  type ContextualStatusResult,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2GetTurnItemResult,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadOpens,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ProjectSnapshot,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  type ServerProvider,
  type ServerSettings,
  UsageLimitSourceId,
  type UsageLimitSourceSnapshots,
} from "@lecturn/contracts";
import { withoutNativeAccounts } from "@lecturn/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import {
  WITHHELD,
  outsideMessage,
  outsideRows,
  outsideSubagent,
  outsideThread,
  outsideThreadProjection,
  outsideTurnItem,
  withPayload,
} from "../orchestration-v2/outsideView.ts";
import { AppAuthorization } from "./services.ts";
import { type AppSubject, parseAppSubject } from "./subjects.ts";

/** Project shells carry their binding, so ownership needs no lookup. */
const ownsProjectShell = (
  subject: AppSubject,
  project: Pick<OrchestrationProjectShell, "id" | "appBinding">,
): boolean =>
  project.appBinding?.appId === subject.appId &&
  (subject.kind === "app" || project.id === subject.projectId);

/**
 * `opens.picks` is what the user typed in the palette to pick a thread. Only the palette reads
 * it, so a connected app gets none of it, even for its own threads.
 */
const withoutPalettePicks = <
  Thread extends { readonly opens?: OrchestrationV2ThreadOpens | null | undefined },
>(
  thread: Thread,
): Thread =>
  thread.opens?.picks.length ? { ...thread, opens: { ...thread.opens, picks: [] } } : thread;

const filterThreadRecord = <Thread extends object>(
  thread: Thread & { readonly opens?: OrchestrationV2ThreadOpens | null | undefined },
): Thread => withoutPalettePicks(outsideThread(thread));

const filterShellSnapshot = (
  subject: AppSubject,
  snapshot: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot => {
  const projects = snapshot.projects.filter((project) => ownsProjectShell(subject, project));
  const visible = new Set<ProjectId>(projects.map((project) => project.id));
  const { olderSettled } = snapshot;
  return {
    ...snapshot,
    ...(olderSettled && {
      olderSettled: {
        ...olderSettled,
        counts: olderSettled.counts.filter((row) => visible.has(row.projectId)),
      },
    }),
    projects,
    threads: snapshot.threads
      .filter((thread) => visible.has(thread.projectId))
      .map(filterThreadRecord),
    archivedThreads: snapshot.archivedThreads
      .filter((thread) => visible.has(thread.projectId))
      .map(filterThreadRecord),
  };
};

/**
 * `ownsProject` is asked only for a thread update outside an embed token's
 * own project check. Removals pass: they carry an id the client either
 * already holds or ignores.
 */
export const filterShellItem = <E, R>(
  subject: AppSubject,
  item: OrchestrationV2ShellStreamItem,
  ownsProject: (projectId: ProjectId) => Effect.Effect<boolean, E, R>,
): Effect.Effect<Option.Option<OrchestrationV2ShellStreamItem>, E, R> => {
  switch (item.kind) {
    case "snapshot": {
      const snapshot = filterShellSnapshot(subject, item.snapshot);
      const roots = item.resolvedRepositoryIdentityRoots;
      const ownRoots = new Set(snapshot.projects.map((project) => project.workspaceRoot));
      return Effect.succeedSome({
        ...item,
        snapshot,
        // Absent and empty differ to clients, so an empty list stays.
        ...(roots && {
          resolvedRepositoryIdentityRoots: roots.filter((root) => ownRoots.has(root)),
        }),
      });
    }
    case "project.updated":
      return Effect.succeed(
        ownsProjectShell(subject, item.project) ? Option.some(item) : Option.none(),
      );
    case "thread.updated": {
      const update = { ...item, thread: filterThreadRecord(item.thread) };
      if (subject.kind === "embed") {
        // Embed tokens are minted only for a project bound to their app.
        return Effect.succeed(
          item.thread.projectId === subject.projectId ? Option.some(update) : Option.none(),
        );
      }
      return ownsProject(item.thread.projectId).pipe(
        Effect.map((owned) => (owned ? Option.some(update) : Option.none())),
      );
    }
    case "synchronized":
    case "snapshot-required":
    case "project.removed":
    case "thread.removed":
      return Effect.succeedSome(item);
  }
};

export const filterShellStream =
  (session: AuthenticatedSession) =>
  <E, R>(
    stream: Stream.Stream<OrchestrationV2ShellStreamItem, E, R>,
  ): Stream.Stream<OrchestrationV2ShellStreamItem, E, R | AppAuthorization> =>
    parseAppSubject(session.subject) === null
      ? stream
      : Stream.unwrap(
          Effect.service(AppAuthorization).pipe(
            Effect.map((apps) =>
              stream.pipe(
                Stream.mapEffect((item) => apps.filterShellItem(session, item)),
                Stream.filter(Option.isSome),
                Stream.map((item) => item.value),
              ),
            ),
          ),
        );

const filterThreadProjection = <Projection extends OrchestrationV2ThreadProjection>(
  projection: Projection,
  ownEnvironmentId: EnvironmentId,
): Projection => {
  const outside = outsideThreadProjection(projection, {
    message: (message) => outsideMessage(message, ownEnvironmentId),
    item: (item) => outsideTurnItem(item, ownEnvironmentId),
  });
  return { ...outside, thread: withoutPalettePicks(outside.thread) };
};

/** Null withholds the event. */
const filterThreadEvent = (
  event: OrchestrationV2DomainEvent,
  ownEnvironmentId: EnvironmentId,
): OrchestrationV2DomainEvent | null => {
  if (event.type === "message.updated") {
    return withPayload(event, outsideMessage(event.payload, ownEnvironmentId));
  }
  if (event.type === "turn-item.updated") {
    const item = outsideTurnItem(event.payload, ownEnvironmentId);
    return item === null ? null : withPayload(event, item);
  }
  if (event.type === "subagent.updated") {
    return withPayload(event, outsideSubagent(event.payload));
  }
  // Thread events carry the whole thread as their payload; no other payload has its fields.
  return withPayload(event, filterThreadRecord(event.payload));
};

const filterThreadStreamItem = (
  item: OrchestrationV2ThreadStreamItem,
  ownEnvironmentId: EnvironmentId,
): OrchestrationV2ThreadStreamItem | null => {
  switch (item.kind) {
    case "snapshot":
      return { ...item, projection: filterThreadProjection(item.projection, ownEnvironmentId) };
    case "event": {
      const event = filterThreadEvent(item.event, ownEnvironmentId);
      return event === null ? null : { ...item, event };
    }
    default:
      return item;
  }
};

export const filterThreadStream =
  (session: AuthenticatedSession, ownEnvironmentId: EnvironmentId) =>
  <E, R>(
    stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
  ): Stream.Stream<OrchestrationV2ThreadStreamItem, E, R> =>
    parseAppSubject(session.subject) === null
      ? stream
      : stream.pipe(
          Stream.map((item) => filterThreadStreamItem(item, ownEnvironmentId)),
          Stream.filter(Predicate.isNotNull),
        );

/** For a thread projection returned whole, by RPC or the HTTP thread routes. */
export const filterThreadProjectionForSubject =
  (subject: string, ownEnvironmentId: EnvironmentId) =>
  <Projection extends OrchestrationV2ThreadProjection>(projection: Projection): Projection =>
    parseAppSubject(subject) === null
      ? projection
      : filterThreadProjection(projection, ownEnvironmentId);

/** For one turn item, read by id. */
export const filterTurnItemForSubject =
  (subject: string, ownEnvironmentId: EnvironmentId) =>
  (result: OrchestrationV2GetTurnItemResult): OrchestrationV2GetTurnItemResult =>
    result.item === null || parseAppSubject(subject) === null
      ? result
      : { ...result, item: outsideTurnItem(result.item, ownEnvironmentId) };

/** For a transcript or a page of older history. */
export const filterTimelineForSubject =
  (subject: string, ownEnvironmentId: EnvironmentId) =>
  <
    Row extends { readonly item: OrchestrationV2TurnItem },
    Timeline extends { readonly items: ReadonlyArray<Row> },
  >(
    timeline: Timeline & { readonly items: ReadonlyArray<Row> },
  ): Timeline =>
    parseAppSubject(subject) === null
      ? timeline
      : {
          ...timeline,
          items: outsideRows(timeline.items, (item) => outsideTurnItem(item, ownEnvironmentId)),
        };

/** For the HTTP shell snapshot, which has the subject but no apps services in reach. */
export const filterShellSnapshotForSubject =
  (subject: string) =>
  (snapshot: OrchestrationV2ShellSnapshot): OrchestrationV2ShellSnapshot => {
    const app = parseAppSubject(subject);
    return app === null ? snapshot : filterShellSnapshot(app, snapshot);
  };

/**
 * `/api/projects` rows carry no binding. Only embed tokens reach the route,
 * and an embed token's project is the one project it may see.
 */
export const filterProjectSnapshotForSubject =
  (subject: string) =>
  (snapshot: ProjectSnapshot): ProjectSnapshot => {
    const app = parseAppSubject(subject);
    if (app === null) return snapshot;
    return {
      ...snapshot,
      projects:
        app.kind === "embed"
          ? snapshot.projects.filter((project) => project.id === app.projectId)
          : [],
    };
  };

/**
 * Settings an embed's page never reads: the host's folders and addresses, and what only the
 * settings pages, voice input, scripts and usage reports use, all closed to connected apps.
 */
const HOST_ONLY_SETTINGS = [
  "worktreesDirectory",
  "previousWorktreesDirectories",
  "addProjectBaseDirectory",
  "deviceHosts",
  "easDeviceHosts",
  "simlockDeviceHosts",
  "textGenerators",
  "usageLimitSources",
  "secretProviders",
  "observability",
  "defaultProjectScripts",
  "speechProjectCustomWords",
  "threadTitleInstructions",
  "branchNameInstructions",
  "reviewGuideInstructions",
  "sourceControlWritingStyle",
  "usagePriceOverrides",
  "usageModelAliases",
  "sourceControlHosts",
  "cloudSpeechCredentials",
  "branchNamePrefix",
] as const satisfies ReadonlyArray<keyof ServerSettings>;

/** The parts of a provider's config that the page reads for its models and icon. */
const SHOWN_PROVIDER_CONFIG = ["enabled", "customModels", "source", "agentId", "registryIconUrl"];

/** Without the instance's variables, binary and home folders. */
const filterProviderInstance = ({
  environment: _environment,
  config,
  ...instance
}: ProviderInstanceConfig): ProviderInstanceConfig =>
  Predicate.isObject(config)
    ? {
        ...instance,
        config: Object.fromEntries(
          Object.entries(config).filter(([key]) => SHOWN_PROVIDER_CONFIG.includes(key)),
        ),
      }
    : instance;

/** Settings are host-wide, but the embed's chat view reads only its own project's overrides. */
const filterServerSettings = (
  app: AppSubject,
  { usageModelFilter: _filter, ...settings }: ServerSettings,
): ServerSettings => {
  const ownEntry = <V>(byProject: Readonly<Record<ProjectId, V>>): Record<ProjectId, V> =>
    app.kind === "embed" && Object.hasOwn(byProject, app.projectId)
      ? ({ [app.projectId]: byProject[app.projectId] } as Record<ProjectId, V>)
      : {};
  return {
    ...settings,
    ...Struct.pick(DEFAULT_SERVER_SETTINGS, HOST_ONLY_SETTINGS),
    projectSettingsOverrides: ownEntry(settings.projectSettingsOverrides),
    projectScriptOverrides: ownEntry(settings.projectScriptOverrides),
    projectAutoPullOverrides: ownEntry(settings.projectAutoPullOverrides),
    projectAgentBrowserAccessOverrides: ownEntry(settings.projectAgentBrowserAccessOverrides),
    providerInstances: Record.map(settings.providerInstances, filterProviderInstance),
    stave: { ...settings.stave, binaryPath: "", configPath: "" },
  };
};

const OPAQUE_KEY = NodeCrypto.randomBytes(32);

/** Equal for equal values while the server runs, which is all a page compares them for. */
const opaque = (value: string) =>
  NodeCrypto.createHmac("sha256", OPAQUE_KEY).update(value).digest("hex");

/**
 * A continuation group is named after a home folder, and only the settings page shows what an
 * update printed. The account keeps its email, not the ids the host matches it by.
 */
const filterProvider = ({
  runtimePaths: _paths,
  auth: { profileId: _profile, workspaceId: _workspace, ...auth },
  continuation,
  usageLimits,
  updateState,
  ...provider
}: ServerProvider): ServerProvider => ({
  ...provider,
  auth,
  ...(continuation && { continuation: { groupKey: opaque(continuation.groupKey) } }),
  ...(usageLimits && { usageLimits: Struct.omit(usageLimits, ["credentialFingerprint"]) }),
  ...(updateState && { updateState: { ...updateState, output: null } }),
});

/**
 * The numbers the usage panel shows. Accounts and hubs lose their names, so what the panel would
 * have matched to a signed-in provider by email is left out here instead.
 */
const filterUsageLimitSources = (
  providers: ReadonlyArray<ServerProvider>,
  sources: UsageLimitSourceSnapshots,
): UsageLimitSourceSnapshots =>
  withoutNativeAccounts(providers, sources).map(({ kind, checkedAt, accounts, error }, index) => ({
    id: UsageLimitSourceId.make(`hub-${index + 1}`),
    kind,
    label: `Usage hub ${index + 1}`,
    checkedAt,
    accounts: accounts.map(({ id, driver, plan, usageLimits }) => {
      const { windows, resetCredits, unavailable } = usageLimits;
      return {
        id: `Account ${opaque(id).slice(0, 6)}`,
        driver,
        ...(plan && { plan }),
        usageLimits: {
          checkedAt: usageLimits.checkedAt,
          windows,
          ...(resetCredits && {
            resetCredits: {
              availableCount: resetCredits.availableCount,
              ...(resetCredits.nextExpiresAt && { nextExpiresAt: resetCredits.nextExpiresAt }),
            },
          }),
          ...(unavailable && { unavailable: { reason: unavailable.reason } }),
        },
      };
    }),
    ...(error && { error: "Usage could not be read." }),
  }));

/** For the answer to a provider refresh. */
export const filterProvidersForSubject =
  (subject: string) =>
  (providers: ReadonlyArray<ServerProvider>): ReadonlyArray<ServerProvider> =>
    parseAppSubject(subject) === null ? providers : providers.map(filterProvider);

/** Reads well where the page shows the host's name: "Collection on this host". */
const UNNAMED_HOST = "this host";

/** For a thread's Contextual status, which names the host and that of each source. */
export const filterContextualStatusForSubject =
  (subject: string) =>
  (status: ContextualStatusResult): ContextualStatusResult =>
    parseAppSubject(subject) === null
      ? status
      : {
          ...status,
          hostName: UNNAMED_HOST,
          ...(status.permittedSources && {
            permittedSources: status.permittedSources.map((source) => ({
              ...source,
              hostName: UNNAMED_HOST,
            })),
          }),
        };

/** For a provider's install progress, without where it is installed. */
export const filterProviderInstallForSubject =
  (subject: string) =>
  (state: ProviderInstallState): ProviderInstallState =>
    parseAppSubject(subject) === null ? state : Struct.omit(state, ["executablePath"]);

/** The host's folders and addresses stay on the host; an embed knows its project's own folder. */
const filterServerConfig = (app: AppSubject, config: ServerConfig): ServerConfig => {
  const {
    scratchWorkspaceRoot: _scratch,
    newProjectsRoot: _projects,
    remoteOpenTargets: _ssh,
    directEndpoints: _endpoints,
    managedPolicy: _policy,
    // Sent as an event of its own, never in a snapshot.
    usageLimitSources: _sources,
    ...rest
  } = config;
  const { localTracingEnabled, otlpTracesEnabled, otlpMetricsEnabled, otlpLogsEnabled } =
    config.observability;
  return {
    ...rest,
    cwd: WITHHELD,
    keybindingsConfigPath: WITHHELD,
    // An issue quotes the owner's keybindings file, which only the owner can mend.
    issues: [],
    providers: config.providers.map(filterProvider),
    observability: {
      logsDirectoryPath: WITHHELD,
      localTracingEnabled,
      otlpTracesEnabled,
      otlpMetricsEnabled,
      otlpLogsEnabled,
    },
    settings: filterServerSettings(app, config.settings),
  };
};

export const filterServerConfigForSubject =
  (subject: string) =>
  (config: ServerConfig): ServerConfig => {
    const app = parseAppSubject(subject);
    return app === null ? config : filterServerConfig(app, config);
  };

/** For the config stream, whose later snapshots add what the server found out meanwhile. */
export const filterServerConfigEventForSubject = (subject: string) => {
  const app = parseAppSubject(subject);
  // The stream opens with a snapshot, so these are known before any usage arrives.
  let providers: ReadonlyArray<ServerProvider> = [];
  return (event: ServerConfigStreamEvent): ServerConfigStreamEvent => {
    if (app === null) return event;
    switch (event.type) {
      case "snapshot":
        providers = event.config.providers;
        return { ...event, config: filterServerConfig(app, event.config) };
      case "settingsUpdated":
        return {
          ...event,
          payload: { settings: filterServerSettings(app, event.payload.settings) },
        };
      case "keybindingsUpdated":
        return { ...event, payload: { ...event.payload, issues: [] } };
      case "providerStatuses":
        providers = event.payload.providers;
        return { ...event, payload: { providers: providers.map(filterProvider) } };
      case "usageLimitSourcesUpdated":
        return {
          ...event,
          payload: { sources: filterUsageLimitSources(providers, event.payload.sources) },
        };
      // The palettes the page can be drawn in.
      case "environmentThemesUpdated":
        return event;
    }
  };
};

/** The welcome event describes the project the server was started in, whoever owns it. */
export const filterLifecycleEventForSubject =
  (subject: string) =>
  (event: ServerLifecycleStreamEvent): ServerLifecycleStreamEvent => {
    if (event.type !== "welcome" || parseAppSubject(subject) === null) return event;
    const { environment, bootstrapStatus } = event.payload;
    return {
      ...event,
      payload: {
        environment,
        cwd: WITHHELD,
        projectName: WITHHELD,
        ...(bootstrapStatus === undefined ? {} : { bootstrapStatus }),
      },
    };
  };
