// @effect-diagnostics nodeBuiltinImport:off
/**
 * Server-side filtering of shell data and settings for `app:` and `embed:` sessions, so a
 * connected app never learns about projects it does not own. Every entry
 * point returns its input untouched for other sessions: their payloads stay
 * byte-identical and pay no per-item work.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import {
  applyServerProviderDeltas,
  type AssetCreateUrlResult,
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
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type Project,
  type ProjectId,
  type ProjectSnapshot,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ProviderOptionDescriptor,
  type RepositoryIdentity,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  type ServerProvider,
  type ServerProviderDelta,
  type ServerProviderModel,
  type ServerProviderSkill,
  type ServerProviderUsageLimits,
  type ServerSettings,
  type VcsStatusStreamEvent,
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
  decidedFields,
  isThreadRecordEvent,
  outsideMessage,
  outsideProviderSession,
  outsideProviderThread,
  outsideProviderTurn,
  outsideRows,
  outsideRun,
  outsideSubagent,
  outsideThread,
  outsideThreadProjection,
  outsideTurnItem,
  plainAddress,
  withPayload,
  withPlainAddresses,
  withheldEvent,
  withoutFields,
  withoutFolder,
  withoutHostPlaces,
} from "../orchestration-v2/outsideView.ts";
import { isWrittenByServer } from "../orchestration-v2/UserFacingErrors.ts";
import { messageForApps } from "./appsErrors.ts";
import {
  PROJECT_FIELDS,
  PROVIDER_AUTH_FIELDS,
  PROVIDER_FIELDS,
  PROVIDER_INSTANCE_FIELDS,
  SERVER_CONFIG_FIELDS,
  SERVER_SETTINGS_FIELDS,
} from "./outsideFields.ts";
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

/**
 * Threads of several projects can share the provider session whose failure a shell repeats. One
 * without a class is not known to be from the thread's own run.
 */
const filterThreadShell = (thread: OrchestrationV2ThreadShell): OrchestrationV2ThreadShell => ({
  ...filterThreadRecord(thread),
  ...(thread.lastError && !thread.lastErrorClass && { lastError: null }),
});

type RemoteFields = Partial<
  Pick<RepositoryIdentity, "displayName" | "name" | "owner" | "webUrl"> & { remoteUrl: string }
>;
const REMOTE_FIELDS = ["displayName", "name", "owner", "webUrl", "remoteUrl"] as const;

/** Its names are parts of the address, so they are shown together or not at all. */
const filterRemote = <Remote extends RemoteFields & { readonly canonicalKey: string }>(
  remote: Remote,
  address = remote.remoteUrl,
): Remote => {
  const shown = Object.fromEntries(
    ["canonicalKey" as const, ...REMOTE_FIELDS].flatMap((field) => {
      const value = remote[field];
      return value ? [[field, plainAddress(value)]] : [];
    }),
  );
  if (![...Object.values(shown), address && plainAddress(address)].includes(WITHHELD)) {
    return { ...remote, ...shown };
  }
  return {
    ...withoutFields(remote, REMOTE_FIELDS),
    canonicalKey: WITHHELD,
    ...(remote.remoteUrl && { remoteUrl: WITHHELD }),
  };
};

const filterRepository = (repository: RepositoryIdentity): RepositoryIdentity => {
  const { locator, origin } = repository;
  return {
    ...filterRemote(repository, locator.remoteUrl),
    locator: { ...locator, remoteUrl: plainAddress(locator.remoteUrl) },
    ...(origin && { origin: filterRemote(origin) }),
  };
};

const isOutside = (root: string, path: string): boolean => {
  const relative = NodePath.relative(root, NodePath.resolve(root, path));
  return relative.split(NodePath.sep)[0] === ".." || NodePath.isAbsolute(relative);
};

/** Clients only compare an icon's path, so one from outside the project keeps its file type. */
const filterProject = <
  Row extends Pick<Project, "faviconPath" | "repositoryIdentity" | "scripts" | "workspaceRoot">,
>(
  project: Row,
): Row => {
  const { faviconPath, repositoryIdentity, scripts, workspaceRoot } = project;
  return {
    ...decidedFields(project, PROJECT_FIELDS),
    ...(scripts && { scripts: withPlainAddresses(scripts) }),
    ...(repositoryIdentity && { repositoryIdentity: filterRepository(repositoryIdentity) }),
    ...(faviconPath &&
      isOutside(workspaceRoot, faviconPath) && {
        faviconPath: `${WITHHELD}-${opaque(faviconPath).slice(0, 12)}${NodePath.extname(faviconPath)}`,
      }),
  };
};

/**
 * A Stave space can check its repositories out beyond the project's folder. Its notice is for the
 * sidebar and the settings page, which an embed does not have.
 */
const filterProjectShell = (whole: OrchestrationProjectShell): OrchestrationProjectShell => {
  const project = filterProject(whole);
  const { stave, workspaceRoot } = project;
  if (!stave) return project;
  const isAway = (path: string | undefined) => path !== undefined && isOutside(workspaceRoot, path);
  const filterIdentity = (identity: RepositoryIdentity) =>
    filterRepository(isAway(identity.rootPath) ? withoutFields(identity, ["rootPath"]) : identity);
  const { primaryRepoPath, primaryRepositoryIdentity, repos, ...space } = stave;
  return {
    ...project,
    stave: {
      ...space,
      repos: repos.map(({ bareRepoPath: _bare, resolvedPath, repositoryIdentity, ...repo }) => ({
        ...repo,
        path: isAway(repo.path) ? WITHHELD : repo.path,
        ...(resolvedPath && !isAway(resolvedPath) && { resolvedPath }),
        ...(repositoryIdentity && { repositoryIdentity: filterIdentity(repositoryIdentity) }),
      })),
      ...(primaryRepoPath && !isAway(primaryRepoPath) && { primaryRepoPath }),
      ...(primaryRepositoryIdentity && {
        primaryRepositoryIdentity: filterIdentity(primaryRepositoryIdentity),
      }),
    },
  };
};

const filterShellSnapshot = (
  subject: AppSubject,
  snapshot: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot => {
  const projects = snapshot.projects
    .filter((project) => ownsProjectShell(subject, project))
    .map(filterProjectShell);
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
      .map(filterThreadShell),
    archivedThreads: snapshot.archivedThreads
      .filter((thread) => visible.has(thread.projectId))
      .map(filterThreadShell),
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
        ownsProjectShell(subject, item.project)
          ? Option.some({ ...item, project: filterProjectShell(item.project) })
          : Option.none(),
      );
    case "thread.updated": {
      const update = { ...item, thread: filterThreadShell(item.thread) };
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
  if (isThreadRecordEvent(event)) return withPayload(event, filterThreadRecord(event.payload));
  switch (event.type) {
    case "message.updated":
      return withPayload(event, outsideMessage(event.payload, ownEnvironmentId));
    case "turn-item.updated": {
      const item = outsideTurnItem(event.payload, ownEnvironmentId);
      return item === null ? null : withPayload(event, item);
    }
    case "subagent.updated":
      return withPayload(event, outsideSubagent(event.payload));
    case "provider-thread.updated":
      return withPayload(event, outsideProviderThread(event.payload));
    case "run.created":
    case "run.updated":
      return withPayload(event, outsideRun(event.payload));
    case "provider-session.attached":
    case "provider-session.updated":
      return withPayload(event, outsideProviderSession(event.payload));
    case "provider-turn.updated":
      return withPayload(event, outsideProviderTurn(event.payload));
    case "thread.pull-request-link-updated":
      return withPayload(event, withPlainAddresses(event.payload));
    case "checkpoint-scope.created":
      return withPayload(event, withoutFolder(event.payload));
    case "thread.visit-recorded":
      return withPayload(event, filterThreadRecord(event.payload));
    case "run.background-work-cancelled":
    case "run-attempt.created":
    case "run-attempt.updated":
    case "node.updated":
    case "provider-session.detached":
    case "runtime-request.updated":
    case "plan.updated":
    case "checkpoint.captured":
    case "checkpoint.rollback-requested":
    case "context-handoff.updated":
    case "context-transfer.created":
    case "context-transfer.updated":
      return event;
    // What a workflow's run returned as data is for the workflow.
    case "run.output-submitted":
      return null;
    default:
      return withheldEvent(event);
  }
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
    case "synchronized":
    case "unknown-event":
      return item;
    default:
      return withheldEvent(item);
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
    Timeline extends {
      readonly items: ReadonlyArray<Row>;
      readonly subagents?: ReadonlyArray<OrchestrationV2Subagent> | undefined;
    },
  >(
    timeline: Timeline & { readonly items: ReadonlyArray<Row> },
  ): Timeline =>
    parseAppSubject(subject) === null
      ? timeline
      : {
          ...timeline,
          items: outsideRows(timeline.items, (item) => outsideTurnItem(item, ownEnvironmentId)),
          ...(timeline.subagents && { subagents: timeline.subagents.map(outsideSubagent) }),
        };

/** For a turn's diff. The other repositories of a thread are folders elsewhere on the host. */
export const filterTurnDiffForSubject =
  (subject: string) =>
  <Diff extends object>(diff: Diff): Diff =>
    parseAppSubject(subject) === null ? diff : withoutFields(diff, ["repositories"]);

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
          ? snapshot.projects.filter((project) => project.id === app.projectId).map(filterProject)
          : [],
    };
  };

const DEFAULTS_OF_WITHHELD_SETTINGS = withoutFields(
  DEFAULT_SERVER_SETTINGS,
  Struct.keys(SERVER_SETTINGS_FIELDS).filter((field) => SERVER_SETTINGS_FIELDS[field]),
);

/** The parts of a provider's config that the page reads for its models and icon. */
export const SHOWN_PROVIDER_CONFIG = [
  "enabled",
  "customModels",
  "source",
  "agentId",
  "registryIconUrl",
];

/** Without the instance's variables, binary and home folders. */
const filterProviderInstance = (whole: ProviderInstanceConfig): ProviderInstanceConfig => {
  const { config, ...instance } = decidedFields(whole, PROVIDER_INSTANCE_FIELDS);
  return Predicate.isObject(config)
    ? {
        ...instance,
        config: withPlainAddresses(
          Object.fromEntries(
            Object.entries(config).filter(([key]) => SHOWN_PROVIDER_CONFIG.includes(key)),
          ),
        ),
      }
    : instance;
};

/** Settings are host-wide, but the embed's chat view reads only its own project's overrides. */
const filterServerSettings = (app: AppSubject, settings: ServerSettings): ServerSettings => {
  const ownEntry = <V>(byProject: Readonly<Record<ProjectId, V>>): Record<ProjectId, V> =>
    app.kind === "embed" && Object.hasOwn(byProject, app.projectId)
      ? ({ [app.projectId]: withPlainAddresses(byProject[app.projectId]) } as Record<ProjectId, V>)
      : {};
  return {
    ...decidedFields(settings, SERVER_SETTINGS_FIELDS),
    ...DEFAULTS_OF_WITHHELD_SETTINGS,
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

/** A banked reset is spent by its id, which only the owner's sessions may do. */
const filterUsageLimits = ({
  checkedAt,
  windows,
  zeroSpendCap,
  externalUsage,
  resetCredits,
  unavailable,
}: ServerProviderUsageLimits): ServerProviderUsageLimits => ({
  checkedAt,
  windows,
  ...(zeroSpendCap !== undefined && { zeroSpendCap }),
  ...(externalUsage && { externalUsage }),
  ...(resetCredits && {
    resetCredits: {
      availableCount: resetCredits.availableCount,
      ...(resetCredits.nextExpiresAt && { nextExpiresAt: resetCredits.nextExpiresAt }),
    },
  }),
  ...(unavailable && { unavailable: { reason: unavailable.reason } }),
});

const PLUGIN_FOLDER = /\/\.(?:codex|agents)\/plugins\//;

/**
 * A skill's path names a home folder. Clients read from it only whether a plugin brought the
 * skill, and send the skill by its name.
 */
const filterSkill = (skill: ServerProviderSkill): ServerProviderSkill => {
  const [plugins = "/"] = PLUGIN_FOLDER.exec(skill.path.replaceAll("\\", "/")) ?? [];
  return { ...skill, path: `${WITHHELD}${plugins}${opaque(skill.path).slice(0, 12)}` };
};

/** Which option is an agent's own mode matters to the server alone. */
const filterDescriptors = (descriptors: ReadonlyArray<ProviderOptionDescriptor>) =>
  descriptors.map(({ agentMode: _, ...descriptor }) => descriptor);

const filterModels = (models: ReadonlyArray<ServerProviderModel>) =>
  models.map((model) => {
    const descriptors = model.capabilities?.optionDescriptors;
    return descriptors?.some(({ agentMode }) => agentMode)
      ? {
          ...model,
          capabilities: {
            ...model.capabilities,
            optionDescriptors: filterDescriptors(descriptors),
          },
        }
      : model;
  });

/** What the page says about a provider; the host's own message can quote its folders. */
const providerMessage = ({ installed, auth, status }: ServerProviderDelta): string | undefined => {
  // The page names a provider that is not installed and says how to go on.
  if (status === "ready" || status === "disabled" || !installed) return undefined;
  if (auth.status === "unauthenticated") {
    return "Sign in on this environment's computer, then check again.";
  }
  return status === "error"
    ? "This provider is unavailable. Check it on this environment's computer."
    : "This provider has limited availability.";
};

/**
 * Drivers whose sign-in label is a plan or a kind of account. Others put a login, the name of a
 * key or an agent's own text in it.
 */
const PLAN_LABEL_DRIVERS: ReadonlyArray<string> = [
  "antigravity",
  "claudeAgent",
  "codex",
  "grok",
  "kiro",
  "muse",
];

/** How a provider is signed in, without whose account it is. */
const filterProviderAuth = ({ auth, driver }: ServerProviderDelta): ServerProvider["auth"] =>
  withoutFields(
    decidedFields(auth, PROVIDER_AUTH_FIELDS),
    PLAN_LABEL_DRIVERS.includes(driver) ? [] : ["label"],
  );

/**
 * A continuation group is named after a home folder. Accounts of one provider are told apart by
 * the names the owner gave them.
 */
const filterProvider = <Provider extends ServerProviderDelta>(whole: Provider): Provider => {
  const {
    continuation,
    discovery,
    message,
    models,
    skills,
    workspaceSnapshots,
    usageLimits,
    updateState,
    ...provider
  }: ServerProviderDelta = decidedFields(whole, PROVIDER_FIELDS);
  const shownMessage = message && providerMessage(whole);
  const shown: ServerProviderDelta = {
    ...provider,
    auth: filterProviderAuth(whole),
    ...(models && { models: filterModels(models) }),
    ...(skills && { skills: skills.map(filterSkill) }),
    ...(workspaceSnapshots && {
      workspaceSnapshots: workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        skills: snapshot.skills.map(filterSkill),
        ...(snapshot.optionDescriptors && {
          optionDescriptors: filterDescriptors(snapshot.optionDescriptors),
        }),
        ...(snapshot.models && { models: filterModels(snapshot.models) }),
      })),
    }),
    ...(shownMessage && { message: shownMessage }),
    ...(continuation && { continuation: { groupKey: opaque(continuation.groupKey) } }),
    ...(discovery && { discovery: { status: discovery.status, phase: discovery.phase } }),
    ...(usageLimits && { usageLimits: filterUsageLimits(usageLimits) }),
    ...(updateState && { updateState: { ...updateState, message: null, output: null } }),
  };
  return shown as Provider;
};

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
    accounts: accounts.map(
      ({ id, driver, plan, usageLimits: { externalUsage: _, ...limits } }) => ({
        id: `Account ${opaque(id).slice(0, 6)}`,
        driver,
        ...(plan && { plan }),
        usageLimits: filterUsageLimits(limits),
      }),
    ),
    ...(error && { error: "Usage could not be read." }),
  }));

/** For the answer to a provider refresh. */
export const filterProvidersForSubject =
  (subject: string) =>
  (providers: ReadonlyArray<ServerProvider>): ReadonlyArray<ServerProvider> =>
    parseAppSubject(subject) === null ? providers : providers.map(filterProvider);

/** Reads well where the page shows the host's name: "Collection on this host". */
const UNNAMED_HOST = "this host";

/** For an asset's address. No client reads where the file is. */
export const filterAssetForSubject =
  (subject: string) =>
  (asset: AssetCreateUrlResult): AssetCreateUrlResult =>
    parseAppSubject(subject) === null ? asset : Struct.omit(asset, ["sourcePath"]);

/** For the project's version control status, which names its host and pull request. */
export const filterVcsStatusForSubject =
  (subject: string) =>
  (status: VcsStatusStreamEvent): VcsStatusStreamEvent =>
    parseAppSubject(subject) === null ? status : withPlainAddresses(status);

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

/** For a provider's install progress, without where it is installed or what the installer said. */
export const filterProviderInstallForSubject =
  (subject: string) =>
  (state: ProviderInstallState): ProviderInstallState =>
    parseAppSubject(subject) === null
      ? state
      : { ...Struct.omit(state, ["executablePath"]), message: null };

/** For the owner's sessions alone: issues, linking environments, feedback and the server itself. */
const OWNER_CAPABILITIES = [
  "accessTokenRenewal",
  "agentFeedback",
  "issueLinkedThreads",
  "issueTrackerAccounts",
  "issues",
  "linkClientPairing",
  "linkPairingForLink",
  "linkThreadStream",
  "peerLinkPairingCodes",
  "previewTunnelSetting",
  "serverInstallation",
  "serverUpdateStaging",
] as const;

const filterEnvironment = (
  environment: ServerConfig["environment"],
): ServerConfig["environment"] => ({
  ...environment,
  capabilities: Struct.omit(environment.capabilities, OWNER_CAPABILITIES),
});

/** The palettes the page can be drawn in. A theme's CSS and image are for Lecturn's own pages. */
const withoutThemeCss = <
  Theme extends { readonly background?: string | undefined; readonly css?: string | undefined },
>(
  themes: ReadonlyArray<Theme>,
) => themes.map((theme) => Struct.omit(theme, ["background", "css"]) as Theme);

/** The host's folders and addresses stay on the host; an embed knows its project's own folder. */
const filterServerConfig = (app: AppSubject, config: ServerConfig): ServerConfig => {
  const { localTracingEnabled, otlpTracesEnabled, otlpMetricsEnabled, otlpLogsEnabled } =
    config.observability;
  return {
    ...decidedFields(config, SERVER_CONFIG_FIELDS),
    environment: filterEnvironment(config.environment),
    cwd: WITHHELD,
    keybindingsConfigPath: WITHHELD,
    // An issue quotes the owner's keybindings file, which only the owner can mend.
    issues: [],
    providers: config.providers.map(filterProvider),
    ...(config.environmentThemes && {
      environmentThemes: withoutThemeCss(config.environmentThemes),
    }),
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
      case "providerStatusDeltas":
        providers = applyServerProviderDeltas(providers, event.payload.providers);
        return { ...event, payload: { providers: event.payload.providers.map(filterProvider) } };
      case "usageLimitSourcesUpdated":
        return {
          ...event,
          payload: { sources: filterUsageLimitSources(providers, event.payload.sources) },
        };
      case "environmentThemesUpdated":
        return { ...event, payload: { themes: withoutThemeCss(event.payload.themes) } };
    }
  };
};

/**
 * The config stream as the subject may read it. A page cannot match a hub's nameless accounts to
 * a provider, so the hubs go out again when a provider's own usage changes which are left.
 */
export const filterServerConfigStreamForSubject =
  (subject: string) =>
  <E, R>(
    stream: Stream.Stream<ServerConfigStreamEvent, E, R>,
  ): Stream.Stream<ServerConfigStreamEvent, E, R> => {
    if (parseAppSubject(subject) === null) return stream;
    return stream.pipe(
      Stream.mapAccum(
        () => ({
          filter: filterServerConfigEventForSubject(subject),
          hubs: undefined as ServerConfigStreamEvent | undefined,
          sent: "",
        }),
        (state, event) => {
          const { filter, hubs } = state;
          const shown = filter(event);
          if (event.type === "usageLimitSourcesUpdated") {
            return [{ filter, hubs: event, sent: JSON.stringify(shown) }, [shown]];
          }
          if (
            hubs === undefined ||
            !["providerStatuses", "providerStatusDeltas", "snapshot"].includes(event.type)
          ) {
            return [state, [shown]];
          }
          const matched = filter(hubs);
          const sent = JSON.stringify(matched);
          return [{ filter, hubs, sent }, sent === state.sent ? [shown] : [shown, matched]];
        },
      ),
    );
  };

/** The welcome event names the project the server was started in; `ready` tells of its update. */
export const filterLifecycleEventForSubject =
  (subject: string) =>
  (event: ServerLifecycleStreamEvent): ServerLifecycleStreamEvent => {
    if (parseAppSubject(subject) === null) return event;
    switch (event.type) {
      case "welcome": {
        const { environment, bootstrapStatus } = event.payload;
        return {
          ...event,
          payload: {
            environment: filterEnvironment(environment),
            cwd: WITHHELD,
            projectName: WITHHELD,
            ...(bootstrapStatus === undefined ? {} : { bootstrapStatus }),
          },
        };
      }
      case "ready":
        return {
          ...event,
          payload: {
            ...Struct.omit(event.payload, ["updateOutcome"]),
            environment: filterEnvironment(event.payload.environment),
          },
        };
      case "legacyThreadMigration":
        return event;
    }
  };

/** Error fields that name a folder or a program of the host. */
const ERROR_PLACES = ["command", "configPath", "cwd", "normalizedCwd", "settingsPath"];

const HOST_DETAIL = "The host keeps the details.";

/** What an error says to the app. One of ours is written for it; what the host met is not. */
const callErrorMessage = (error: object & { readonly message?: unknown }) => {
  const isDispatch = Predicate.isTagged(error, "OrchestrationV2DispatchCommandError");
  const cause = Predicate.hasProperty(error, "cause") ? error.cause : undefined;
  if (isDispatch && !isWrittenByServer(cause)) return "The server could not do this.";
  // An `AppsError` answers the app itself and may repeat the folder the app sent.
  const { message } = error;
  if (Predicate.isTagged(error, "AppsError")) return messageForApps(error) ?? message;
  return typeof message === "string" ? withoutHostPlaces(message) : message;
};

/**
 * A failed call's error for a connected app: what failed, without where on the host, by whose
 * policy or what caused it.
 */
export const filterCallError = <E>(error: E): E => {
  if (!Predicate.hasProperty(error, "_tag")) return error;
  const hasMessage = Object.hasOwn(error, "message");
  const fields: Record<string, unknown> = {
    ...withoutFields(error, ["checkedPath", "environmentVariable", "managedBy", "managedSetting"]),
    // An error keeps these two out of what a spread copies, and some do not encode without a cause.
    ...(hasMessage && { message: callErrorMessage(error) }),
    ...(Object.hasOwn(error, "cause") && { cause: new Error(HOST_DETAIL) }),
  };
  for (const place of ERROR_PLACES) if (fields[place] !== undefined) fields[place] = WITHHELD;
  if (hasMessage) delete fields.detail;
  else if (fields.detail !== undefined) fields.detail = HOST_DETAIL;
  return new (error.constructor as new (fields: object) => E & object)(fields);
};
