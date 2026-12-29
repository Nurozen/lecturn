// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import {
  AppId,
  AuthOrchestrationReadScope,
  AuthSessionId,
  type ContextualStatusResult,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type ProjectSnapshot,
  ServerConfig,
  DEFAULT_SERVER_SETTINGS,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  ServerConfigStreamEvent as ServerConfigStreamEventSchema,
  OrchestrationV2ShellSnapshot as ShellSnapshotSchema,
  OrchestrationV2ShellStreamItem as ShellStreamItemSchema,
  type ProviderInstallState,
  ServerProvider,
  ServerProviderAuth,
  ServerProviderUsageLimits,
  ServerSettings,
  type VcsStatusStreamEvent,
} from "@lecturn/contracts";
import { derive } from "@lecturn/provider-core/server/IdAllocator";
import { resolveProjectSettings } from "@lecturn/shared/projectSettings";
import { collectProviderUsageLimits } from "@lecturn/shared/usageLimits";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import {
  filterContextualStatusForSubject,
  filterLifecycleEventForSubject,
  filterProjectSnapshotForSubject,
  filterProviderInstallForSubject,
  filterProvidersForSubject,
  filterServerConfigEventForSubject,
  filterServerConfigStreamForSubject,
  filterShellItem,
  filterShellSnapshotForSubject,
  filterThreadProjectionForSubject,
  filterThreadStream,
  filterTimelineForSubject,
  filterTurnItemForSubject,
  filterShellStream,
  filterVcsStatusForSubject,
} from "./appStreamFilter.ts";
import {
  hasWithheldMention,
  outsideMessage,
  withMentionIds,
} from "../orchestration-v2/outsideView.ts";
import { AppAuthorization } from "./services.ts";
import { type AppSubject, formatAppSubject, formatEmbedSubject } from "./subjects.ts";

const own = EnvironmentId.make("own-environment");
const rocketwright = AppId.make("dev.rocketwright.app");
const otherApp = AppId.make("dev.other.app");
const rocketProject = ProjectId.make("rocket-project");
const rocketSecondProject = ProjectId.make("rocket-second-project");
const otherAppProject = ProjectId.make("other-app-project");
const normalProject = ProjectId.make("normal-project");

// Only the fields the filter reads; the rest of a shell is irrelevant to ownership.
const project = (id: ProjectId, appId?: AppId) =>
  ({
    id,
    title: id,
    workspaceRoot: `/work/${id}`,
    ...(appId === undefined ? {} : { appBinding: { appId, workspaceRoot: `/work/${id}` } }),
  }) as unknown as OrchestrationProjectShell;

const remote = (canonicalKey: string, remoteUrl = `https://${canonicalKey}`) => ({
  canonicalKey,
  locator: { source: "git-remote", remoteName: "origin", remoteUrl },
});

const thread = (id: string, projectId: ProjectId) =>
  ({ id: ThreadId.make(id), projectId, title: id }) as unknown as OrchestrationV2ThreadShell;

const snapshot: OrchestrationV2ShellSnapshot = {
  schemaVersion: 1,
  snapshotSequence: 7,
  projects: [
    project(rocketProject, rocketwright),
    project(rocketSecondProject, rocketwright),
    project(otherAppProject, otherApp),
    project(normalProject),
  ],
  threads: [
    thread("rocket-thread", rocketProject),
    thread("rocket-second-thread", rocketSecondProject),
    thread("other-thread", otherAppProject),
    thread("normal-thread", normalProject),
  ],
  archivedThreads: [
    thread("normal-archived", normalProject),
    thread("rocket-archived", rocketProject),
  ],
};

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeSettings = Schema.encodeSync(ServerSettings);
const decodeEvent = Schema.decodeUnknownSync(ServerConfigStreamEventSchema);
const encodeEvent = Schema.encodeSync(ServerConfigStreamEventSchema);

const appSubject: AppSubject = { kind: "app", appId: rocketwright };
const embedSubject: AppSubject = { kind: "embed", appId: rocketwright, projectId: rocketProject };

const ids = (rows: ReadonlyArray<{ readonly id: string }>) => rows.map((row) => row.id);

const session = (subject: string): AuthenticatedSession => ({
  sessionId: AuthSessionId.make("session-1"),
  subject,
  method: "bearer-access-token",
  scopes: [AuthOrchestrationReadScope],
});

const ownedByRocketwright = (projectId: ProjectId) =>
  Effect.succeed(projectId === rocketProject || projectId === rocketSecondProject);

describe("app shell filter", () => {
  it.effect("narrows a snapshot to the subject's projects and their threads", () =>
    Effect.gen(function* () {
      const forApp = yield* filterShellItem(
        appSubject,
        { kind: "snapshot", snapshot },
        ownedByRocketwright,
      );
      const appSnapshot = Option.getOrThrow(forApp);
      expect(appSnapshot.kind === "snapshot" && ids(appSnapshot.snapshot.projects)).toEqual([
        rocketProject,
        rocketSecondProject,
      ]);
      expect(appSnapshot.kind === "snapshot" && ids(appSnapshot.snapshot.threads)).toEqual([
        "rocket-thread",
        "rocket-second-thread",
      ]);

      const forEmbed = filterShellSnapshotForSubject(
        formatEmbedSubject(rocketwright, rocketProject),
      )(snapshot);
      expect(ids(forEmbed.projects)).toEqual([rocketProject]);
      expect(ids(forEmbed.threads)).toEqual(["rocket-thread"]);
      expect(ids(forEmbed.archivedThreads)).toEqual(["rocket-archived"]);
      expect(forEmbed.snapshotSequence).toBe(7);
    }),
  );

  it.effect("names only the subject's projects next to the snapshot too", () =>
    Effect.gen(function* () {
      const roots = snapshot.projects.map((row) => row.workspaceRoot);
      const olderSettled = {
        before: "2026-12-01T00:00:00.000Z",
        asOfSequence: 7,
        counts: snapshot.projects.map((row) => ({ projectId: row.id, count: 2 })),
      };
      const shown = (subject: AppSubject, resolved?: ReadonlyArray<string>) =>
        filterShellItem(
          subject,
          {
            kind: "snapshot",
            snapshot: { ...snapshot, olderSettled },
            ...(resolved && { resolvedRepositoryIdentityRoots: resolved }),
          },
          ownedByRocketwright,
        ).pipe(
          Effect.map(Option.getOrThrow),
          Effect.map((item) => (item.kind === "snapshot" ? item : expect.fail("not a snapshot"))),
        );
      const forEmbed = yield* shown(embedSubject, roots);
      expect(forEmbed.resolvedRepositoryIdentityRoots).toEqual([`/work/${rocketProject}`]);
      expect(forEmbed.snapshot.olderSettled).toEqual({
        ...olderSettled,
        counts: [{ projectId: rocketProject, count: 2 }],
      });
      expect(JSON.stringify(forEmbed)).not.toMatch(/normal-|other-/);
      const forApp = yield* shown(appSubject, roots);
      expect(forApp.resolvedRepositoryIdentityRoots).toHaveLength(2);
      // Clients read an absent list as a full snapshot and an empty one as a refresh.
      expect((yield* shown(embedSubject, [])).resolvedRepositoryIdentityRoots).toEqual([]);
      expect(yield* shown(embedSubject)).not.toHaveProperty("resolvedRepositoryIdentityRoots");
    }),
  );

  // A new field fails here until the filter narrows it or it is known to name no project.
  it("has a decision for every field of a shell item", () => {
    expect(Object.keys(ShellSnapshotSchema.fields).toSorted()).toEqual([
      "archivedThreads",
      "olderSettled",
      "projects",
      "schemaVersion",
      "snapshotSequence",
      "threads",
    ]);
    expect(
      Object.fromEntries(
        ShellStreamItemSchema.members.map(({ fields: { kind, ...fields } }) => [
          kind.literal,
          Object.keys(fields).toSorted(),
        ]),
      ),
    ).toEqual({
      synchronized: [],
      "snapshot-required": [],
      snapshot: ["resolvedRepositoryIdentityRoots", "snapshot"],
      "project.updated": ["project", "sequence"],
      "project.removed": ["projectId", "sequence"],
      "thread.updated": ["location", "sequence", "thread"],
      "thread.removed": ["location", "sequence", "threadId"],
    });
  });

  it.effect("drops updates for foreign projects", () =>
    Effect.gen(function* () {
      const keep = (subject: AppSubject, item: OrchestrationV2ShellStreamItem) =>
        filterShellItem(subject, item, ownedByRocketwright).pipe(Effect.map(Option.isSome));
      const projectUpdate = (id: ProjectId, appId?: AppId): OrchestrationV2ShellStreamItem => ({
        kind: "project.updated",
        sequence: 8,
        project: project(id, appId),
      });
      const threadUpdate = (projectId: ProjectId): OrchestrationV2ShellStreamItem => ({
        kind: "thread.updated",
        sequence: 9,
        location: "active",
        thread: thread("t", projectId),
      });

      expect(yield* keep(appSubject, projectUpdate(rocketSecondProject, rocketwright))).toBe(true);
      expect(yield* keep(appSubject, projectUpdate(otherAppProject, otherApp))).toBe(false);
      expect(yield* keep(appSubject, projectUpdate(normalProject))).toBe(false);
      expect(yield* keep(embedSubject, projectUpdate(rocketSecondProject, rocketwright))).toBe(
        false,
      );
      expect(yield* keep(appSubject, threadUpdate(rocketSecondProject))).toBe(true);
      expect(yield* keep(appSubject, threadUpdate(normalProject))).toBe(false);
      expect(yield* keep(embedSubject, threadUpdate(rocketProject))).toBe(true);
      expect(yield* keep(embedSubject, threadUpdate(rocketSecondProject))).toBe(false);
      expect(yield* keep(embedSubject, { kind: "synchronized" })).toBe(true);
    }),
  );

  it.effect("keeps a Stave project's repositories to its own folder", () =>
    Effect.gen(function* () {
      const root = `/work/${rocketProject}`;
      const inside = { path: "api", resolvedPath: `${root}/api` };
      const stave = {
        spaceId: "rocket",
        primaryRepoPath: "/elsewhere/web",
        primaryRepositoryIdentity: { ...remote("web"), rootPath: "/elsewhere/web" },
        repos: [
          { name: "api", ...inside, bareRepoPath: "/elsewhere/bare/api.git" },
          { name: "web", path: "../../elsewhere/web", resolvedPath: "/elsewhere/web" },
        ],
      };
      const own = {
        ...project(rocketProject, rocketwright),
        stave,
        notice: { message: "/elsewhere/web has changes" },
      } as unknown as OrchestrationProjectShell;
      const item = { kind: "project.updated", sequence: 8, project: own } as const;
      const shown = yield* filterShellItem(embedSubject, item, ownedByRocketwright);
      const expected = {
        ...project(rocketProject, rocketwright),
        stave: {
          spaceId: "rocket",
          primaryRepositoryIdentity: remote("web"),
          repos: [
            { name: "api", ...inside },
            { name: "web", path: "withheld" },
          ],
        },
      };
      expect(Option.getOrThrow(shown)).toEqual({ ...item, project: expected });
      const { projects } = filterShellSnapshotForSubject(
        formatEmbedSubject(rocketwright, rocketProject),
      )({ ...snapshot, projects: [own] });
      expect(projects).toEqual([expected]);
    }),
  );

  it("keeps an icon's place to the host when it is outside the project", () => {
    const shownIcon = (faviconPath: string) => {
      const own = { ...project(rocketProject, rocketwright), faviconPath };
      const embed = formatEmbedSubject(rocketwright, rocketProject);
      const shell = filterShellSnapshotForSubject(embed)({ ...snapshot, projects: [own] });
      const listed = filterProjectSnapshotForSubject(embed)({
        projects: [own],
        updatedAt: "now",
      } as unknown as ProjectSnapshot);
      expect(listed.projects[0]?.faviconPath).toBe(shell.projects[0]?.faviconPath);
      return shell.projects[0]?.faviconPath;
    };
    expect(shownIcon("docs/icon.svg")).toBe("docs/icon.svg");
    expect(shownIcon("/elsewhere/icon.svg")).toMatch(/^withheld-[0-9a-f]{12}\.svg$/);
    expect(shownIcon("/elsewhere/icon.svg")).toBe(shownIcon("/elsewhere/icon.svg"));
    expect(shownIcon("/elsewhere/icon.svg")).not.toBe(shownIcon("/elsewhere/other.svg"));
  });

  it.each([
    ["https://a:b@git.example/team/app.git", "https://git.example/team/app.git"],
    ["https://a@git.example/team/app.git?c=d", "https://git.example/team/app.git"],
    ["https://git.example/team/app.git#c=d", "https://git.example/team/app.git"],
    ["https://git.example/team/app.git;c=d", "https://git.example/team/app.git"],
    ["ssh://a@git.example:22/team/app.git", "ssh://git.example:22/team/app.git"],
    ["a@git.example:team/app.git", "git.example:team/app.git"],
    ["https://git.example/team/app.git", "https://git.example/team/app.git"],
    ["/work/bare/app.git", "/work/bare/app.git"],
  ])("shows the address %s in its plain form", (remoteUrl, shown) => {
    const identity = (url: string) => ({
      ...remote("git.example/team/app", url),
      displayName: "team/app",
      origin: { canonicalKey: "git.example/team/app", remoteUrl: url },
    });
    const row = (url: string) => ({
      ...project(rocketProject, rocketwright),
      repositoryIdentity: identity(url),
      stave: {
        spaceId: "rocket",
        primaryRepositoryIdentity: identity(url),
        repos: [{ name: "app", path: "app", repositoryIdentity: identity(url) }],
      },
    });
    const own = row(remoteUrl) as unknown as OrchestrationProjectShell;
    const embed = formatEmbedSubject(rocketwright, rocketProject);
    const shell = filterShellSnapshotForSubject(embed)({ ...snapshot, projects: [own] });
    expect(shell.projects).toEqual([row(shown)]);
    const listed = filterProjectSnapshotForSubject(embed)({
      projects: [own],
      updatedAt: "now",
    } as unknown as ProjectSnapshot);
    expect(listed.projects[0]?.repositoryIdentity).toEqual(identity(shown));
  });

  it("names a repository in its plain form", () => {
    const names = {
      canonicalKey: "https://a:b@git.example/app",
      displayName: "https://a:b@git.example/app",
      owner: "https://a:b@git.example",
      name: "app",
    };
    const repositoryIdentity = { ...remote("app"), ...names, origin: names };
    const own = {
      ...project(rocketProject, rocketwright),
      repositoryIdentity,
    } as unknown as OrchestrationProjectShell;
    const { projects } = filterShellSnapshotForSubject(
      formatEmbedSubject(rocketwright, rocketProject),
    )({ ...snapshot, projects: [own] });
    const shown = {
      canonicalKey: "https://git.example/app",
      displayName: "https://git.example/app",
      owner: "https://git.example",
      name: "app",
    };
    expect(projects[0]?.repositoryIdentity).toMatchObject({ ...shown, origin: shown });
  });

  it.each([
    "https://a:b/c@git.example/team/app",
    "https:/a:b@git.example/team/app",
    "https://a:b?c@git.example/team/app",
    "https://a:b:git.example/team/app",
    "https://a%3Ab%40git.example/team/app",
    "mirror.example/https:/a:b@git.example/team/app",
  ])("withholds %s, which has no plain form", (address) => {
    const names = { canonicalKey: address, displayName: "b/c", owner: "a:b", name: "app" };
    const repositoryIdentity = {
      ...remote("app", address),
      ...names,
      origin: { ...names, remoteUrl: address },
    };
    const own = {
      ...project(rocketProject, rocketwright),
      repositoryIdentity,
    } as unknown as OrchestrationProjectShell;
    const { projects } = filterShellSnapshotForSubject(
      formatEmbedSubject(rocketwright, rocketProject),
    )({ ...snapshot, projects: [own] });
    expect(projects[0]?.repositoryIdentity).toEqual({
      ...remote("withheld", "withheld"),
      origin: { canonicalKey: "withheld", remoteUrl: "withheld" },
    });
  });

  it("shows pull request links and the project's host in plain form", () => {
    const embed = formatEmbedSubject(rocketwright, rocketProject);
    const link = (user: string) => ({ url: `https://${user}git.example/team/app/pull/1` });
    const linked = (user: string) => ({
      ...thread("rocket-thread", rocketProject),
      pullRequests: [link(user)],
      linkedPullRequest: link(user),
      branchPullRequest: link(user),
    });
    const { threads } = filterShellSnapshotForSubject(embed)({
      ...snapshot,
      threads: [linked("a:b@") as unknown as OrchestrationV2ThreadShell],
    });
    expect(threads).toEqual([linked("")]);
    const status = (user: string) =>
      ({
        _tag: "remoteUpdated",
        remote: { sourceControlProvider: { baseUrl: `https://${user}git.example` } },
      }) as unknown as VcsStatusStreamEvent;
    expect(filterVcsStatusForSubject(embed)(status("a:b@"))).toEqual(status(""));
    const whole = status("a:b@");
    expect(filterVcsStatusForSubject("owner")(whole)).toBe(whole);
  });

  it("shows a script's preview address in plain form and its command as written", () => {
    const script = (previewUrl: string) => ({
      id: "dev",
      command: "curl https://a:b@localhost:3000/?c=d",
      previewUrl,
    });
    const own = {
      ...project(rocketProject, rocketwright),
      title: "https://a:b@git.example",
      scripts: [
        script("http://a:b@localhost:3000/app?c=d#e"),
        script("http://a:b/c@localhost:3000/app"),
      ],
    } as unknown as OrchestrationProjectShell;
    const { projects } = filterShellSnapshotForSubject(
      formatEmbedSubject(rocketwright, rocketProject),
    )({ ...snapshot, projects: [own] });
    expect(projects).toEqual([
      { ...own, scripts: [script("http://localhost:3000/app"), script("withheld")] },
    ]);
  });

  it.each([
    ["host", "a:b@git.example:8443", "git.example:8443"],
    ["host", "a:b:git.example", "withheld"],
    ["host", "git.example", "git.example"],
    ["url", "https://git.example/team/app/pull/1?c=d#e", "https://git.example/team/app/pull/1"],
    ["url", "//a:b@git.example/team/app", "//git.example/team/app"],
    ["url", "https://a:b/c@git.example/team/app", "withheld"],
    ["avatarUrl", "https://a:b@img.example/1?v=4", "https://img.example/1?v=4"],
    ["avatarUrl", "https://a:b/c@img.example/1?v=4", "withheld"],
  ])("shows a pull request's %s %s as %s", (field, value, shown) => {
    const linked = (address: string) =>
      ({
        ...thread("rocket-thread", rocketProject),
        pullRequests: [{ title: "https://a:b@git.example", snapshot: { [field]: address } }],
      }) as unknown as OrchestrationV2ThreadShell;
    const { threads } = filterShellSnapshotForSubject(
      formatEmbedSubject(rocketwright, rocketProject),
    )({ ...snapshot, threads: [linked(value)] });
    expect(threads).toEqual([linked(shown)]);
  });

  it("shows a thread's failure when it is known to be from its own run", () => {
    const failed = (fields: object) =>
      ({
        ...thread("rocket-thread", rocketProject),
        ...fields,
      }) as unknown as OrchestrationV2ThreadShell;
    const limited = failed({ lastError: "Limit reached", lastErrorClass: "usage_limit" });
    const shared = failed({ lastError: "The session ended", lastErrorClass: null });
    const { threads } = filterShellSnapshotForSubject(
      formatEmbedSubject(rocketwright, rocketProject),
    )({ ...snapshot, threads: [limited, shared] });
    expect(threads).toEqual([limited, { ...shared, lastError: null }]);
  });

  it("leaves ordinary sessions' shell data untouched", () => {
    const items: ReadonlyArray<OrchestrationV2ShellStreamItem> = [
      { kind: "snapshot", snapshot },
      { kind: "synchronized" },
    ];
    const source = Stream.fromIterable(items);
    // The same stream value: no per-item work and byte-identical frames.
    expect(filterShellStream(session("owner"))(source)).toBe(source);
    expect(filterShellSnapshotForSubject("owner")(snapshot)).toBe(snapshot);
    const projects = { projects: [], updatedAt: "now" } as unknown as ProjectSnapshot;
    expect(filterProjectSnapshotForSubject("owner")(projects)).toBe(projects);
  });

  it.effect("filters an app session's stream through the apps service", () =>
    Effect.gen(function* () {
      const items: ReadonlyArray<OrchestrationV2ShellStreamItem> = [
        { kind: "project.updated", sequence: 1, project: project(otherAppProject, otherApp) },
        { kind: "project.updated", sequence: 2, project: project(rocketProject, rocketwright) },
      ];
      const apps = Layer.succeed(AppAuthorization)({
        authorizeRpc: () => Effect.void,
        authorizeHttp: () => Effect.void,
        mintEmbedToken: () => Effect.die("unused"),
        filterShellItem: (_session, item) => filterShellItem(appSubject, item, ownedByRocketwright),
      });
      const kept = yield* filterShellStream(session(formatAppSubject(rocketwright)))(
        Stream.fromIterable(items),
      ).pipe(Stream.runCollect, Effect.provide(apps));
      expect(kept.map((item) => item.kind === "project.updated" && item.sequence)).toEqual([2]);
    }),
  );

  it("shows an embed only its own row in /api/projects", () => {
    const projects = {
      projects: [{ id: rocketProject }, { id: rocketSecondProject }, { id: normalProject }],
      updatedAt: "now",
    } as unknown as ProjectSnapshot;
    expect(
      ids(
        filterProjectSnapshotForSubject(formatEmbedSubject(rocketwright, rocketProject))(projects)
          .projects,
      ),
    ).toEqual([rocketProject]);
    expect(
      filterProjectSnapshotForSubject(formatAppSubject(rocketwright))(projects).projects,
    ).toEqual([]);
  });
});

describe("palette picks", () => {
  const opens = { openedAt: 1, score: 2, picks: [{ query: "secret plan", at: 1 }] };
  const scrubbed = { ...opens, picks: [] };
  const picked = (id: string, projectId: ProjectId) =>
    ({ ...thread(id, projectId), opens }) as unknown as OrchestrationV2ThreadShell;
  const pickedSnapshot: OrchestrationV2ShellSnapshot = {
    ...snapshot,
    threads: [picked("rocket-thread", rocketProject)],
    archivedThreads: [picked("rocket-archived", rocketProject)],
  };
  const threadUpdate: OrchestrationV2ShellStreamItem = {
    kind: "thread.updated",
    sequence: 9,
    location: "active",
    thread: picked("t", rocketProject),
  };
  const projection = {
    thread: picked("t", rocketProject),
    messages: [],
    runs: [],
    providerSessions: [],
    checkpointScopes: [],
    subagents: [],
    providerThreads: [],
    turnItems: [],
    visibleTurnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const visited = {
    type: "thread.visited",
    payload: picked("t", rocketProject),
  } as unknown as OrchestrationV2DomainEvent;
  const threadItems: ReadonlyArray<OrchestrationV2ThreadStreamItem> = [
    { kind: "snapshot", snapshotSequence: 1, projection },
    { kind: "event", sequence: 2, event: visited },
    {
      kind: "event",
      sequence: 3,
      event: {
        type: "turn-item.updated",
        payload: { id: "item" },
      } as unknown as OrchestrationV2DomainEvent,
    },
    { kind: "synchronized" },
  ];

  it.effect("stays out of an app or embed session's shell, keeping the ranking", () =>
    Effect.gen(function* () {
      for (const subject of [appSubject, embedSubject]) {
        const item = Option.getOrThrow(
          yield* filterShellItem(subject, threadUpdate, ownedByRocketwright),
        );
        expect(item.kind === "thread.updated" && item.thread.opens).toEqual(scrubbed);
        const first = Option.getOrThrow(
          yield* filterShellItem(
            subject,
            { kind: "snapshot", snapshot: pickedSnapshot },
            ownedByRocketwright,
          ),
        );
        if (first.kind !== "snapshot") throw new Error("expected a snapshot");
        expect(first.snapshot.threads[0]?.opens).toEqual(scrubbed);
        expect(first.snapshot.archivedThreads[0]?.opens).toEqual(scrubbed);
      }
      const http = filterShellSnapshotForSubject(formatEmbedSubject(rocketwright, rocketProject))(
        pickedSnapshot,
      );
      expect(http.threads[0]?.opens).toEqual(scrubbed);
    }),
  );

  it.effect("stays out of an embed session's thread stream and projections", () =>
    Effect.gen(function* () {
      const embed = formatEmbedSubject(rocketwright, rocketProject);
      const [first, second, third, fourth] = yield* filterThreadStream(
        session(embed),
        own,
      )(Stream.fromIterable(threadItems)).pipe(Stream.runCollect);
      expect(first?.kind === "snapshot" && first.projection.thread.opens).toEqual(scrubbed);
      expect(second?.kind === "event" && second.event.payload).toMatchObject({ opens: scrubbed });
      expect(third).toEqual(threadItems[2]);
      expect(fourth).toEqual({ kind: "synchronized" });
      expect(filterThreadProjectionForSubject(embed, own)(projection).thread.opens).toEqual(
        scrubbed,
      );
    }),
  );

  it("leaves other sessions' thread payloads untouched", () => {
    const source = Stream.fromIterable(threadItems);
    expect(filterThreadStream(session("owner"), own)(source)).toBe(source);
    expect(filterThreadProjectionForSubject("owner", own)(projection)).toBe(projection);
  });
});

describe("linked machines", () => {
  const remoteChild = { environmentId: "vps", threadId: "vps-thread", label: "VPS" };
  const imported = { driverKind: "codex", importedAt: "2026-12-26T00:00:00.000Z" };
  const share = { id: "share", guestName: "Ann", messages: [] };
  const linked = {
    ...thread("t", rocketProject),
    lineage: { rootThreadId: "t", parentThreadId: null, relationshipToParent: null },
    delegatedFrom: { environmentId: "vps", threadId: "vps-parent", title: "Private" },
    linkOrigin: { sessionId: "session", label: "VPS" },
    importedFrom: { ...imported, cwd: "/elsewhere", sessionId: "session", title: "Private" },
    guestShare: { ...share, host: "tunnel.host.example" },
  } as unknown as OrchestrationV2ThreadShell;
  const threadMention = (contextId: string, environmentId: string, threadId: string) => ({
    version: 1,
    kind: "thread",
    contextId,
    label: "Budget",
    environmentId,
    threadId,
    title: "Budget",
  });
  const mention = (box: string, budget: string, environmentId: string, threadId: string) => ({
    id: "ask",
    type: "user_message",
    text: `Deploy [Budget](t3-context://v1/thread/${budget}) and [Here](t3-context://v1/thread/thread_t-here) on [Box](t3-context://v1/environment/${box})`,
    context: {
      version: 1,
      records: [
        { version: 1, kind: "environment", contextId: box, label: "Box", environmentId },
        threadMention(budget, environmentId, threadId),
        threadMention("thread_t-here", own, "t-here"),
      ],
    },
  });
  const asked = mention("environment_vps", "thread_vps-thread", "vps", "vps-thread");
  const withheld = (id: string) =>
    `withheld-${NodeCrypto.createHash("sha256").update(id).digest("hex").slice(0, 32)}`;
  const shownAsk = mention(
    withheld("environment_vps"),
    withheld("thread_vps-thread"),
    "withheld",
    "withheld",
  );
  const linkAnswer = (outcome: string, summary: string, text: string) => {
    const notification = { source: { kind: "background_task" }, outcome, summary };
    const messageId = MessageId.make("message:link-request:turn-item:link-request:t:n:k");
    return {
      message: { id: messageId, text, notification },
      item: { id: derive.userTurnItem({ messageId }), type: "notification", ...notification },
    };
  };
  const answers = [
    linkAnswer("completed", "Linked VPS", "The user linked VPS. Pass environmentId vps."),
    linkAnswer("failed", "Could not link https://vps.example", "Linking https://vps failed."),
    linkAnswer("cancelled", "Declined to link vps", "The user declined to link vps."),
  ];
  const shownAnswers = [
    ["completed", "Linked another environment"],
    ["failed", "Could not link another environment"],
    ["cancelled", "Declined to link another environment"],
  ].map(([outcome, text]) => linkAnswer(outcome!, text!, text!));
  const plan = { id: "plan", type: "proposed_plan" };
  const task = { id: "task", type: "subagent", childThreadId: null, prompt: "Check" };
  const workflow = { phases: [], agents: [] };
  const items = [
    asked,
    { ...task, remoteChild },
    { id: "link", type: "link_request", url: "https://vps.example" },
    ...answers.map((answer) => answer.item),
    plan,
  ];
  const shownItems = [shownAsk, task, ...shownAnswers.map((answer) => answer.item), plan];
  const rows = (of: ReadonlyArray<object>) => of.map((item) => ({ visibility: "local", item }));
  const checkout = { type: "existing_worktree", branch: "main" };
  const runHandles = { transcriptDir: "/home/me/.claude/x", scriptPath: "/home/me/x.js" };
  const projection = {
    thread: linked,
    messages: [asked, ...answers.map((answer) => answer.message)],
    runs: [{ id: "run", workspacePreparation: { ...checkout, worktreePath: "/work/other" } }],
    providerSessions: [{ id: "shared", cwd: "/work/other" }],
    checkpointScopes: [{ id: "scope", cwd: "/" }],
    subagents: [{ ...task, remoteChild, workflow: { ...workflow, runHandles } }],
    providerThreads: [],
    turnItems: items,
    visibleTurnItems: rows(items),
  } as unknown as OrchestrationV2ThreadProjection;
  const shown = {
    thread: {
      ...thread("t", rocketProject),
      importedFrom: { ...imported, cwd: "withheld", sessionId: "withheld", title: "" },
      guestShare: { ...share, host: "withheld" },
    },
    messages: [shownAsk, ...shownAnswers.map((answer) => answer.message)],
    runs: [{ id: "run", workspacePreparation: { ...checkout, worktreePath: "withheld" } }],
    providerSessions: [{ id: "shared", cwd: "withheld" }],
    checkpointScopes: [{ id: "scope", cwd: "withheld" }],
    subagents: [{ ...task, workflow }],
    turnItems: shownItems,
    visibleTurnItems: rows(shownItems),
  };
  const streamItems = [
    { kind: "snapshot", snapshotSequence: 1, projection },
    ...[
      ["thread.visited", linked],
      ...projection.messages.map((message) => ["message.updated", message]),
      ["subagent.updated", projection.subagents[0]],
      ["run.updated", projection.runs[0]],
      ["provider-session.updated", projection.providerSessions[0]],
      ["checkpoint-scope.created", projection.checkpointScopes[0]],
      ...items.map((item) => ["turn-item.updated", item]),
    ].map(([type, payload], index) => ({
      kind: "event",
      sequence: index + 2,
      event: { type, payload },
    })),
  ] as unknown as ReadonlyArray<OrchestrationV2ThreadStreamItem>;
  const outsiders = [
    formatAppSubject(rocketwright),
    formatEmbedSubject(rocketwright, rocketProject),
  ];

  it.effect("are not named to an app or embed session, wherever it reads the thread", () =>
    Effect.gen(function* () {
      for (const subject of outsiders) {
        expect(filterThreadProjectionForSubject(subject, own)(projection)).toMatchObject(shown);
        const [first, ...events] = yield* filterThreadStream(
          session(subject),
          own,
        )(Stream.fromIterable(streamItems)).pipe(Stream.runCollect);
        expect(first?.kind === "snapshot" && first.projection).toMatchObject(shown);
        expect(events.map((item) => item.kind === "event" && item.event.payload)).toMatchObject([
          shown.thread,
          ...shown.messages,
          ...shown.subagents,
          ...shown.runs,
          ...shown.providerSessions,
          ...shown.checkpointScopes,
          ...shownItems,
        ]);
        const read = (item: object) =>
          filterTurnItemForSubject(subject, own)({ item } as never).item;
        expect(items.map(read)).toEqual([...shownItems.slice(0, 2), null, ...shownItems.slice(2)]);
        const timeline = filterTimelineForSubject(subject, own)({ items: rows(items) as never });
        expect(timeline.items).toEqual(rows(shownItems));
        const wire = JSON.stringify([first, events, timeline]);
        for (const kept of ["vps", "VPS", "/home/me", "/elsewhere", "Private", "host.example"])
          expect(wire).not.toContain(kept);
      }
      const update = yield* filterShellItem(
        embedSubject,
        { kind: "thread.updated", sequence: 9, location: "active", thread: linked },
        ownedByRocketwright,
      );
      expect(JSON.stringify(update)).not.toMatch(/vps|VPS|Private|elsewhere|host.example/);
      const shell = filterShellSnapshotForSubject(outsiders[1]!)({
        ...snapshot,
        threads: [linked],
      });
      expect(shell.threads).toHaveLength(1);
      expect(JSON.stringify(shell)).not.toMatch(/vps|VPS|Private|elsewhere|host.example/);
    }),
  );

  it("come back from the stored message when a reader sends its copy back", () => {
    const other = mention("environment_nas", "thread_nas-thread", "nas", "nas-thread");
    const stored = [{ ...other, id: "earlier" }, asked];
    // Any order and any selection of chips finds its own ids, and new text stays.
    const [box, budget, here] = shownAsk.context.records;
    const edited = {
      text: `Now ${shownAsk.text}`,
      context: { version: 1, records: [here!, budget!, box!] },
    };
    const [askedBox, askedBudget, askedHere] = asked.context.records;
    expect(withMentionIds(edited, stored)).toEqual({
      text: `Now ${asked.text}`,
      context: { version: 1, records: [askedHere, askedBudget, askedBox] },
    });
    expect(withMentionIds(outsideMessage(other, own), stored)).toEqual(other);
    // A mention of another thread's message has nothing to come back from.
    expect(withMentionIds(shownAsk, [other])).toEqual({
      ...shownAsk,
      context: { version: 1, records: [askedHere] },
    });
    expect(withMentionIds(asked, stored)).toBe(asked);
  });

  it("stay on what the owner's sessions read", () => {
    expect(filterThreadProjectionForSubject("owner", own)(projection)).toBe(projection);
    const result = { item: items[2] } as never;
    expect(filterTurnItemForSubject("owner", own)(result)).toBe(result);
    const timeline = { items: rows(items) as never };
    expect(filterTimelineForSubject("owner", own)(timeline)).toBe(timeline);
  });
});

describe("a provider thread's own folder", () => {
  it.effect("is not in the live event an embed reads", () =>
    Effect.gen(function* () {
      const payload = { id: "p", nativeMetadata: { title: "T", cursorStoreCwd: "/home/me" } };
      const event = { type: "provider-thread.updated", payload };
      const item = {
        kind: "event",
        sequence: 1,
        event,
      } as unknown as OrchestrationV2ThreadStreamItem;
      const embed = session(formatEmbedSubject(rocketwright, rocketProject));
      const [read] = yield* filterThreadStream(
        embed,
        own,
      )(Stream.make(item)).pipe(Stream.runCollect);
      expect(read?.kind === "event" && read.event.payload).toEqual({
        id: "p",
        nativeMetadata: { title: "T" },
      });
    }),
  );
});

describe("threads outside the app's project", () => {
  const response = {
    version: 1,
    kind: "response",
    contextId: "response_reply",
    label: "Done",
    itemId: "item",
    citation: { environmentId: own, threadId: "t", messageId: "reply", text: "Done" },
  };
  const subagents = [{ threadId: "thread-2", title: "Private", environmentId: "vps" }];
  const linkedSender = { environmentId: "vps", threadId: "thread-3", title: "Private" };
  const records = [{ ...response, subagents }];
  // The reply's own id, hashed: it marks the record as cut.
  const cut = { ...response, contextId: "withheld-fe559793cca4537c9a93f7478a234985" };
  const link = (record: { readonly contextId: string }) =>
    `[Done](t3-context://v1/response/${record.contextId})`;
  const sent = {
    id: "sent",
    type: "user_message",
    text: link(response),
    linkedSender,
    context: { version: 1, records },
  };
  const shared = {
    id: "sent",
    type: "user_message",
    text: link(cut),
    context: { version: 1, records: [cut] },
  };
  const row = { position: 0, visibility: "local", item: sent };
  const projection = {
    thread: thread("t", rocketProject),
    messages: [sent],
    runs: [],
    providerSessions: [],
    checkpointScopes: [],
    subagents: [],
    providerThreads: [{ id: "p", nativeMetadata: { title: "T", cursorStoreCwd: "/home/me" } }],
    turnItems: [sent],
    visibleTurnItems: [row],
  } as unknown as OrchestrationV2ThreadProjection;
  const event = (type: string) =>
    ({ kind: "event", sequence: 2, event: { type, payload: sent } }) as unknown as Extract<
      OrchestrationV2ThreadStreamItem,
      { readonly kind: "event" }
    >;
  const streamItems: ReadonlyArray<OrchestrationV2ThreadStreamItem> = [
    { kind: "snapshot", snapshotSequence: 1, projection },
    event("message.updated"),
    event("turn-item.updated"),
  ];
  const outsiders = [
    formatAppSubject(rocketwright),
    formatEmbedSubject(rocketwright, rocketProject),
  ];

  it.effect("are not named by a message, wherever an app or embed session reads it", () =>
    Effect.gen(function* () {
      for (const subject of outsiders) {
        const whole = filterThreadProjectionForSubject(subject, own)(projection);
        const streamed = yield* filterThreadStream(
          session(subject),
          own,
        )(Stream.fromIterable(streamItems)).pipe(Stream.runCollect);
        const [first, ...events] = streamed;
        for (const read of [whole, first?.kind === "snapshot" ? first.projection : undefined]) {
          expect(read?.messages).toEqual([shared]);
          expect(read?.providerThreads).toEqual([{ id: "p", nativeMetadata: { title: "T" } }]);
          expect(read?.turnItems).toEqual([shared]);
          expect(read?.visibleTurnItems).toEqual([{ ...row, item: shared }]);
        }
        expect(events.map((item) => item.kind === "event" && item.event.payload)).toEqual([
          shared,
          shared,
        ]);
        expect(filterTurnItemForSubject(subject, own)({ item: sent } as never)).toEqual({
          item: shared,
        });
        expect(
          filterTimelineForSubject(subject, own)({ title: "T", items: [row as never] }),
        ).toEqual({
          title: "T",
          items: [{ ...row, item: shared }],
        });
      }
    }),
  );

  it("come back on a reply an embed sends back, and hide a reply to another machine", () => {
    const remote = {
      ...response,
      contextId: "response_vps-reply",
      itemId: "vps-item",
      citation: { ...response.citation, environmentId: "vps", threadId: "vps-thread" },
    };
    const text = `${link(remote)} ${link(response)}`;
    const stored = { ...sent, text, context: { version: 1, records: [remote, ...records] } };
    const read = outsideMessage(stored, own);
    expect(JSON.stringify(read)).not.toMatch(/vps|Private/);
    expect(read.context.records[0]?.citation.text).toBe("Done");
    const { linkedSender: _linkedSender, ...withoutSender } = stored;
    expect(withMentionIds(read, [stored])).toEqual(withoutSender);
    // A reply this thread has not stored stays as the embed wrote it.
    expect(withMentionIds(shared, [])).toEqual(shared);
    expect(outsideMessage(shared, own)).toBe(shared);
    // One without subagents is sent whole, so nothing has to be looked up when it comes back.
    const whole = { ...shared, text: link(response), context: { version: 1, records: [response] } };
    expect(outsideMessage(whole, own)).toBe(whole);
    expect(hasWithheldMention(whole)).toBe(false);
  });

  it("stay on the messages the owner's sessions read", () => {
    const source = Stream.fromIterable(streamItems);
    expect(filterThreadStream(session("owner"), own)(source)).toBe(source);
    expect(filterThreadProjectionForSubject("owner", own)(projection)).toBe(projection);
    const result = { item: sent } as never;
    expect(filterTurnItemForSubject("owner", own)(result)).toBe(result);
    const timeline = { items: [row as never] };
    expect(filterTimelineForSubject("owner", own)(timeline)).toBe(timeline);
  });
});

describe("app server settings filter", () => {
  const settingsFor = (subject: string, settings: ServerSettings) => {
    const event = { version: 1, type: "settingsUpdated", payload: { settings } } as const;
    const shown = filterServerConfigEventForSubject(subject)(event);
    if (shown.type !== "settingsUpdated") throw new Error("expected settings");
    return shown.payload.settings;
  };
  const script = (id: string) => ({
    id,
    name: id,
    command: `./${id}.sh`,
    icon: "play",
    runOnWorktreeCreate: false,
  });
  const hostSettings = decodeSettings({
    defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus-4-6" },
    projectSettingsOverrides: {
      [rocketProject]: { defaultAutoPull: true, defaultProjectScripts: [script("simulate")] },
      [normalProject]: { defaultAutoPull: false, defaultProjectScripts: [script("deploy")] },
    },
    projectScriptOverrides: {
      [rocketProject]: [script("simulate")],
      [normalProject]: [script("deploy")],
    },
    projectAutoPullOverrides: { [rocketProject]: true, [normalProject]: false },
    projectAgentBrowserAccessOverrides: { [normalProject]: true },
    deviceHosts: [{ id: "lab", label: "Lab Mac", target: "me@lab.example" }],
    textGenerators: { router: { kind: "openaiCompatible", baseUrl: "http://10.0.0.8:8000/v1" } },
    worktreesDirectory: "/work/worktrees",
    previousWorktreesDirectories: ["/work/old-worktrees"],
    addProjectBaseDirectory: "/work/projects",
    simlockDeviceHosts: [
      { kind: "simlock", id: "farm", label: "Farm", gatewayUrl: "https://farm.host.example" },
    ],
    observability: { otlpTracesUrl: "https://traces.host.example" },
    stave: { enabled: true, binaryPath: "/work/bin/stave", configPath: "/work/stave.yaml" },
    defaultProjectScripts: [{ ...script("everywhere"), command: "ssh host.example" }],
    sourceControlHosts: {
      github: { tokens: { "git.host.example": "" }, email: "me@host.example" },
    },
    branchNamePrefix: "me@host.example",
    speechProjectCustomWords: [{ term: "host.example", aliases: [] }],
    threadTitleInstructions: "Name host.example",
    providerInstances: {
      codex_work: {
        driver: "codex",
        displayName: "Work",
        environment: [{ name: "PROXY", value: "http://proxy.host.example", sensitive: false }],
        config: {
          enabled: true,
          binaryPath: "/work/bin/codex",
          homePath: "/work/.codex",
          customModels: ["gpt-house"],
        },
      },
    },
  });

  it("shows an embed only its own project's settings and no saved SSH hosts", () => {
    const forEmbed = settingsFor(formatEmbedSubject(rocketwright, rocketProject), hostSettings);
    expect(Object.keys(forEmbed.projectSettingsOverrides)).toEqual([rocketProject]);
    expect(Object.keys(forEmbed.projectScriptOverrides)).toEqual([rocketProject]);
    expect(Object.keys(forEmbed.projectAutoPullOverrides)).toEqual([rocketProject]);
    expect(forEmbed.projectAgentBrowserAccessOverrides).toEqual({});
    expect(forEmbed.deviceHosts).toEqual([]);
    expect(forEmbed.textGenerators).toEqual({});
    expect(JSON.stringify(forEmbed)).not.toMatch(/\/work\/|host\.example/);
    // What the page draws a provider from, and whether Stave is on.
    expect(forEmbed.providerInstances).toEqual({
      codex_work: {
        driver: "codex",
        displayName: "Work",
        config: { enabled: true, customModels: ["gpt-house"] },
      },
    });
    expect(forEmbed.stave).toMatchObject({ enabled: true, binaryPath: "", configPath: "" });
    // The embed's chat view resolves its project exactly as before.
    expect(resolveProjectSettings(forEmbed, rocketProject).overrides).toEqual(
      resolveProjectSettings(hostSettings, rocketProject).overrides,
    );
    expect(forEmbed.defaultModelSelection).toEqual(hostSettings.defaultModelSelection);
    // Clients decode the narrowed settings as they decode the full ones.
    expect(decodeSettings(encodeSettings(forEmbed))).toEqual(forEmbed);

    const forApp = settingsFor(formatAppSubject(rocketwright), hostSettings);
    expect(forApp.projectSettingsOverrides).toEqual({});
    expect(forApp.deviceHosts).toEqual([]);
    expect(forApp.textGenerators).toEqual({});
    expect(settingsFor("owner", hostSettings)).toBe(hostSettings);
  });

  // A new setting, config field or event fails here until someone decides who may read it.
  it("has a decision for every setting, config field and event", () => {
    const every = (schema: { readonly fields: object }, value: (key: string) => unknown) =>
      Object.fromEntries(Object.keys(schema.fields).map((key) => [key, value(key)]));
    const embed = formatEmbedSubject(rocketwright, rocketProject);
    const marked = {
      ...hostSettings,
      ...every(ServerSettings, (key) =>
        ["projectSettingsOverrides", "providerInstances", "stave"].includes(key) ||
        /^project.*Overrides$/.test(key)
          ? hostSettings[key as keyof ServerSettings]
          : `host:${key}`,
      ),
    } as unknown as ServerSettings;
    const settings = settingsFor(embed, marked);
    const shownKeys = (of: object) =>
      Object.entries(of).flatMap(([key, value]) => (value === `host:${key}` ? [key] : []));
    expect(shownKeys(settings).toSorted()).toEqual(SHOWN_SETTINGS);
    expect(
      Object.keys(ServerSettings.fields)
        .filter((key) => !SHOWN_SETTINGS.includes(key))
        .toSorted(),
    ).toEqual([...NARROWED_SETTINGS, ...WITHHELD_SETTINGS].toSorted());

    const config = {
      ...every(ServerConfig, (key) => `host:${key}`),
      providers: [],
      environmentThemes: [],
      settings: hostSettings,
      environment: { capabilities: {} },
      observability: { logsDirectoryPath: "/work/logs", otlpTracesUrl: "https://host.example" },
    } as unknown as ServerConfig;
    const snapshotEvent = filterServerConfigEventForSubject(embed)({
      version: 1,
      type: "snapshot",
      config,
    });
    if (snapshotEvent.type !== "snapshot") throw new Error("expected a snapshot");
    expect(shownKeys(snapshotEvent.config).toSorted()).toEqual(SHOWN_CONFIG);
    expect(
      Object.keys(ServerConfig.fields)
        .filter((key) => !SHOWN_CONFIG.includes(key))
        .toSorted(),
    ).toEqual([...NARROWED_CONFIG, ...WITHHELD_CONFIG].toSorted());
    for (const key of WITHHELD_CONFIG) expect(snapshotEvent.config).not.toHaveProperty(key);

    expect(
      ServerConfigStreamEventSchema.members.map((member) => member.fields.type.literal).toSorted(),
    ).toEqual([
      "environmentThemesUpdated",
      "keybindingsUpdated",
      "providerStatusDeltas",
      "providerStatuses",
      "settingsUpdated",
      "snapshot",
      "usageLimitSourcesUpdated",
    ]);
  });
});

it("sends an embed a theme's palette without its CSS", () => {
  const embed = formatEmbedSubject(rocketwright, rocketProject);
  const palette = {
    id: "agent-look",
    name: "Agent Look",
    appearance: "dark",
    canvas: "#101010",
    accent: "#7aa2f7",
  };
  const themed = [{ ...palette, css: "[data-chat-header] { display: none; }" }];
  const config = {
    providers: [],
    settings: DEFAULT_SERVER_SETTINGS,
    environment: { capabilities: {} },
    observability: {},
    environmentThemes: themed,
  } as unknown as ServerConfig;
  const filter = filterServerConfigEventForSubject(embed);
  const snapshot = { version: 1, type: "snapshot", config } as const;
  const update = {
    version: 1,
    type: "environmentThemesUpdated",
    payload: { themes: themed },
  } as unknown as ServerConfigStreamEvent;
  expect(filter(snapshot)).toMatchObject({ config: { environmentThemes: [palette] } });
  expect(JSON.stringify([filter(snapshot), filter(update)])).not.toContain("data-chat-header");
  expect(filter(update)).toMatchObject({ payload: { themes: [palette] } });
  expect(filterServerConfigEventForSubject("owner")(update)).toBe(update);
});

/** Plain preferences: switches, numbers, model choices and names of the owner's own making. */
const SHOWN_SETTINGS: ReadonlyArray<string> = [
  "autoResumeLimitedThreads",
  "automaticGitFetchInterval",
  "backgroundActivity",
  "backgroundActivityProfile",
  "branchNamingMode",
  "compactIdleThreads",
  "continueThreadsAfterServerUpdate",
  "defaultAppearance",
  "defaultAppearanceSetAt",
  "defaultAutoPull",
  "defaultModelSelection",
  "defaultRuntimeMode",
  "defaultTheme",
  "defaultThemeSetAt",
  "defaultThreadEnvMode",
  "deviceOnboardingCompleted",
  "enableAgentBrowserAccess",
  "enableAgentDeviceAccess",
  "enableDeviceSupport",
  "enableProviderUpdateChecks",
  "environmentIcon",
  "fallbackModelSelection",
  "fastWorktreeCheckout",
  "favorites",
  "ghqCloneLayout",
  "guestSharingEnabled",
  "hiddenThreadTags",
  "hideTaggedThreads",
  "idleCompaction",
  "linkedEnvironmentsEnabled",
  "newWorktreesStartFromOrigin",
  "projectSettingsFolded",
  "promptSuggestionsEnabled",
  "providerHealthRefreshInterval",
  "providerModelPreferences",
  "pullRequestMergeMethod",
  "removeAgentCreditsOnMerge",
  "responseStreamingMode",
  "reviewGuideModelSelection",
  "reviewGuidesEnabled",
  "sidebarAutoSettleAfterDays",
  "sidebarAutoSettleKeepPullRequests",
  "sidebarAutoSettleOnMerge",
  "simlockDeviceHostsEnabled",
  "snoozeLimitedThreads",
  "snoozePresets",
  "sourceControlWriterModelSelection",
  "speechAcceleration",
  "speechModelId",
  "speechModelUnloadTimeout",
  "speechPostProcessingModelSelection",
  "squire",
  "storageCleanup",
  "textGenerationModelSelection",
  "worktreeCleanup",
  "worktreeSubmodules",
];
/** Cut down to the embed's own project, or to the parts the page reads. */
const NARROWED_SETTINGS = [
  "projectAgentBrowserAccessOverrides",
  "projectAutoPullOverrides",
  "projectScriptOverrides",
  "projectSettingsOverrides",
  "providerInstances",
  "stave",
];
const WITHHELD_SETTINGS = [
  "addProjectBaseDirectory",
  "branchNameInstructions",
  "branchNamePrefix",
  "cloudSpeechCredentials",
  "defaultProjectScripts",
  "deviceHosts",
  "easDeviceHosts",
  "keepAwakeWhileAgentsWork",
  "observability",
  "offeredSourceControlProviders",
  "previousWorktreesDirectories",
  "requireConnectDeviceApproval",
  "reviewGuideInstructions",
  "secretProviders",
  "simlockDeviceHosts",
  "sourceControlHosts",
  "sourceControlWritingStyle",
  "speechProjectCustomWords",
  "textGenerators",
  "threadTitleInstructions",
  "usageLimitSources",
  "usageModelAliases",
  "usageModelFilter",
  "usagePriceOverrides",
  "worktreesDirectory",
];
const SHOWN_CONFIG: ReadonlyArray<string> = [
  "auth",
  "availableEditors",
  "keybindings",
  "lastEventLoopStall",
  "secretProviderSettings",
  "secretReferences",
  "secretRequestReferences",
  "serverTime",
  "shellOlderSettled",
  "shellResumeCompletionMarker",
  "shellRevealInFileManager",
  "shellRevealInFileManagerKind",
  "shellThreadFamilies",
  "threadFind",
  "threadFindProgressive",
  "threadLinkMetadata",
  "threadResumeCompletionMarker",
  "threadSnapshotPagination",
];
const NARROWED_CONFIG = [
  "cwd",
  "environment",
  "environmentThemes",
  "issues",
  "keybindingsConfigPath",
  "observability",
  "providers",
  "settings",
];
const WITHHELD_CONFIG = [
  "directEndpoints",
  "managedPolicy",
  "newProjectsRoot",
  "remoteOpenTargets",
  "scratchWorkspaceRoot",
  "usageLimitSources",
];

/** The continuation group is made opaque; auth, usage and the update state are listed apart. */
const SHOWN_PROVIDER: ReadonlyArray<string> = [
  "accentColor",
  "availability",
  "badgeLabel",
  "catalogDigest",
  "checkedAt",
  "compatibilityAdvisory",
  "configurableProviders",
  "continuation",
  "conversationFork",
  "conversationForkRequiresAnchor",
  "discovery",
  "displayName",
  "driver",
  "enabled",
  "externalSessions",
  "iconUrl",
  "installed",
  "installedVersion",
  "instanceId",
  "loadedCatalogDigest",
  "message",
  "models",
  "nativeSessions",
  "reportsContextWindow",
  "setup",
  "showInteractionModeToggle",
  "skills",
  "slashCommands",
  "status",
  "supportedRuntimeModes",
  "supportsConversationRollback",
  "supportsTextGeneration",
  "updateRequiredModels",
  "version",
  "workspaceSnapshots",
];
const SHOWN_PROVIDER_AUTH: ReadonlyArray<string> = [
  "canLogout",
  "label",
  "status",
  "subscriptionSharing",
  "type",
];
const SHOWN_PROVIDER_USAGE: ReadonlyArray<string> = [
  "checkedAt",
  "externalUsage",
  "resetCredits",
  "unavailable",
  "windows",
  "zeroSpendCap",
];

describe("providers and usage in an embed", () => {
  const embed = formatEmbedSubject(rocketwright, rocketProject);
  const checkedAt = "2026-12-26T00:00:00.000Z";
  const windows = [{ id: "five_hour", kind: "session", label: "5 hours", usedPercent: 40 }];
  const provider = (instanceId: string, groupKey: string, fields: object = {}) =>
    ({
      instanceId,
      driver: "codex",
      enabled: true,
      auth: { status: "authenticated", email: "me@host.example" },
      continuation: { groupKey },
      skills: [],
      ...fields,
    }) as unknown as ServerProvider;
  const signedIn = provider("codex", "codex:home:/work/.codex", {
    usageLimits: { checkedAt, windows },
  });

  it("compares continuation groups without their folder", () => {
    const providers = [
      signedIn,
      provider("codex_work", "codex:home:/work/.codex"),
      provider("codex_other", "codex:home:/work/.other"),
      { ...signedIn, continuation: undefined },
    ];
    const shown = filterProvidersForSubject(embed)(providers);
    const [first, second, third, fourth] = shown.map((entry) => entry.continuation?.groupKey);
    expect(JSON.stringify(shown)).not.toContain("/work/");
    expect(first).toBe(second);
    expect(third).not.toBe(first);
    expect(fourth).toBeUndefined();
    expect(filterProvidersForSubject("owner")(providers)).toBe(providers);
  });

  it("shows how a provider is signed in, not whose account it is", () => {
    const usageLimits = { checkedAt, windows };
    const as = (instanceId: string, driver: string, auth: object, fields: object = {}) =>
      provider(instanceId, instanceId, {
        driver,
        auth: { status: "authenticated", email: "me@host.example", ...auth },
        ...fields,
      });
    const plan = "ChatGPT Plus Subscription";
    const providers = [
      as("codex", "codex", { label: plan, workspaceId: "ws-1" }, { usageLimits }),
      as(
        "codex_work",
        "codex",
        { label: plan, workspaceId: "ws-2" },
        { displayName: "ChatGPT - Work", usageLimits },
      ),
      as("githubCopilot", "githubCopilot", { type: "github", label: "GitHub @me-of-host" }),
      as("cursor", "cursor", { type: "api-key", label: "Cursor API key (me of host)" }),
      as("later", "later", { label: "me of host" }),
    ];
    const filter = filterServerConfigEventForSubject(embed);
    const statuses = (type: string) =>
      filter({
        version: 1,
        type,
        payload: { providers },
      } as unknown as ServerConfigStreamEvent);
    const shown = filterProvidersForSubject(embed)(providers);
    expect(statuses("providerStatuses")).toMatchObject({ payload: { providers: shown } });
    expect(statuses("providerStatusDeltas")).toMatchObject({ payload: { providers: shown } });
    expect(JSON.stringify(shown)).not.toMatch(/me@host|me-of-host|me of host/);
    expect(shown.map(({ displayName, auth }) => [displayName, auth])).toEqual([
      [undefined, { status: "authenticated", label: plan }],
      ["ChatGPT - Work", { status: "authenticated", label: plan }],
      [undefined, { status: "authenticated", type: "github" }],
      [undefined, { status: "authenticated", type: "api-key" }],
      [undefined, { status: "authenticated" }],
    ]);
    const installed = shown.map((entry) => ({ ...entry, installed: true }));
    const usage = collectProviderUsageLimits(shown[1]!.instanceId, installed, [], 0);
    expect(usage?.accounts.map(({ instanceId }) => instanceId)).toEqual(["codex", "codex_work"]);
  });

  // A new field fails here until someone decides who may read it.
  it("has a decision for every field of a provider", () => {
    const every = (schema: { readonly fields: object }) =>
      Object.fromEntries(Object.keys(schema.fields).map((key) => [key, `host:${key}`]));
    const [shown] = filterProvidersForSubject(embed)([
      {
        ...every(ServerProvider),
        driver: "codex",
        skills: [],
        workspaceSnapshots: [],
        auth: { ...every(ServerProviderAuth), action: { url: "https://sign-in.example" } },
        usageLimits: every(ServerProviderUsageLimits),
        continuation: { groupKey: "codex:home:/work/.codex" },
        updateState: { status: "failed", message: "Update failed", output: "/work/bin/codex" },
      } as unknown as ServerProvider,
    ]);
    const { auth, usageLimits, updateState, ...rest } = shown!;
    const missing = (schema: { readonly fields: object }, of: object) =>
      Object.keys(schema.fields).filter((key) => !(key in of));
    expect(Object.keys(rest).toSorted()).toEqual(SHOWN_PROVIDER);
    expect(missing(ServerProvider, shown!).toSorted()).toEqual([
      "runtimePaths",
      "unavailableReason",
      "versionAdvisory",
    ]);
    expect(Object.keys(auth).toSorted()).toEqual(SHOWN_PROVIDER_AUTH);
    expect(missing(ServerProviderAuth, auth).toSorted()).toEqual([
      "action",
      "email",
      "endpoint",
      "profileId",
      "workspaceId",
    ]);
    expect(Object.keys(usageLimits!).toSorted()).toEqual(SHOWN_PROVIDER_USAGE);
    expect(missing(ServerProviderUsageLimits, usageLimits!)).toEqual(["credentialFingerprint"]);
    expect(updateState).toEqual({ status: "failed", message: null, output: null });
    expect(JSON.stringify(shown)).not.toContain("/work/");
  });

  it("says what to do about a provider without quoting the host", () => {
    const states = [
      { status: "error", installed: false },
      { status: "error", installed: true, auth: { status: "unauthenticated" } },
      { status: "error", installed: true },
      { status: "warning", installed: true },
      { status: "ready", installed: true },
    ].map((state) => provider("codex", "codex", { ...state, message: "/work/bin/codex failed" }));
    const messages = filterProvidersForSubject(embed)(states).map(({ message }) => message);
    expect(messages).toEqual([
      undefined,
      "Sign in on this environment's computer, then check again.",
      "This provider is unavailable. Check it on this environment's computer.",
      "This provider has limited availability.",
      undefined,
    ]);
    // Without one of the host's own, the page words it itself.
    const [silent] = filterProvidersForSubject(embed)([{ ...states[0]!, message: undefined }]);
    expect(silent).not.toHaveProperty("message");
  });

  it("names a skill's kind of folder, not the folder", () => {
    const paths = [
      "/home/me/.codex/plugins/cache/review/SKILL.md",
      "C:\\Users\\me\\.agents\\plugins\\review\\SKILL.md",
      "/home/me/.claude/skills/review/SKILL.md",
      "/home/me/.claude/skills/deploy/SKILL.md",
    ];
    const skills = paths.map((path) => ({ name: "review", scope: "user", enabled: true, path }));
    const read = () => {
      const [shown] = filterProvidersForSubject(embed)([
        provider("codex", "codex", {
          skills,
          workspaceSnapshots: [{ cwd: "/project", checkedAt, slashCommands: [], skills }],
        }),
      ]);
      return shown!;
    };
    const shown = read();
    expect(JSON.stringify(shown)).not.toMatch(/home|Users|cache|SKILL/);
    expect(shown.skills.map(({ path: _path, ...skill }) => skill)).toEqual(
      skills.map(({ path: _path, ...skill }) => skill),
    );
    // What clients read from the path: whether a plugin brought the skill.
    expect(shown.skills.map(({ path }) => /\/\.(codex|agents)\/plugins\//.exec(path)?.[1])).toEqual(
      ["codex", "agents", undefined, undefined],
    );
    expect(new Set(shown.skills.map(({ path }) => path)).size).toBe(paths.length);
    expect(shown.workspaceSnapshots![0]!.skills).toEqual(shown.skills);
    expect(read()).toEqual(shown);
  });

  it("counts a provider's banked resets without their ids", () => {
    const [shown] = filterProvidersForSubject(embed)([
      provider("codex", "codex", {
        usageLimits: {
          checkedAt,
          windows,
          resetCredits: { availableCount: 2, nextExpiresAt: checkedAt, nextCreditId: "credit-1" },
        },
      }),
    ]);
    expect(shown!.usageLimits).toEqual({
      checkedAt,
      windows,
      resetCredits: { availableCount: 2, nextExpiresAt: checkedAt },
    });
  });

  it("leaves where the server is installed and its own update out of the ready event", () => {
    const capabilities = { threadStop: true };
    const serverInstallation = { kind: "npm-global", prefix: "/work/npm" };
    const ready = {
      version: 1,
      sequence: 2,
      type: "ready",
      payload: {
        at: checkedAt,
        environment: { capabilities: { ...capabilities, serverInstallation } },
        updateOutcome: { reason: "/work/bin failed" },
      },
    } as unknown as ServerLifecycleStreamEvent;
    expect(filterLifecycleEventForSubject(embed)(ready)).toEqual({
      ...ready,
      payload: { at: checkedAt, environment: { capabilities } },
    });
    expect(filterLifecycleEventForSubject("owner")(ready)).toBe(ready);
  });

  it("leaves the host's name and folders out of what a thread asks for", () => {
    const status = {
      permittedSources: [{ id: "slack:1", label: "Team notes", hostName: "me-mac.local" }],
      hostName: "me-mac.local",
      preparation: null,
    } as unknown as ContextualStatusResult;
    expect(filterContextualStatusForSubject(embed)(status)).toEqual({
      permittedSources: [{ id: "slack:1", label: "Team notes", hostName: "this host" }],
      hostName: "this host",
      preparation: null,
    });
    expect(filterContextualStatusForSubject("owner")(status)).toBe(status);

    const install = {
      phase: "succeeded",
      version: "1.0.0",
      executablePath: "/work/bin/codex",
      message: "Installed in /work/bin",
    } as unknown as ProviderInstallState;
    expect(filterProviderInstallForSubject(embed)(install)).toEqual({
      phase: "succeeded",
      version: "1.0.0",
      message: null,
    });
    expect(filterProviderInstallForSubject("owner")(install)).toBe(install);
  });

  it("shows a hub's numbers without whose they are", () => {
    const account = (id: string, email: string, fields: object = {}) => ({
      id,
      driver: "codex",
      email,
      plan: "Pro",
      workspaceId: "ws-host.example",
      usageLimits: {
        checkedAt,
        windows,
        credentialFingerprint: "print-host.example",
        resetCredits: { availableCount: 2, nextExpiresAt: checkedAt, nextCreditId: "credit-1" },
      },
      ...fields,
    });
    const usage = {
      version: 1,
      type: "usageLimitSourcesUpdated",
      payload: {
        sources: [
          {
            id: "hub-of-host.example",
            kind: "cliproxy",
            label: "host.example",
            checkedAt,
            accounts: [
              account("codex-me@host.example.json", "me@host.example", { workspaceId: undefined }),
              account("codex-team@host.example.json", "team@host.example"),
              account("codex-old@host.example.json", "old@host.example", {
                usageLimits: {
                  checkedAt,
                  windows: [],
                  unavailable: { reason: "probeFailed", message: "host.example refused" },
                },
              }),
            ],
          },
          {
            id: "down",
            kind: "cliproxy",
            label: "Down",
            checkedAt,
            accounts: [],
            error: "Could not reach http://10.0.0.9:8317",
          },
        ],
      },
    } as unknown as ServerConfigStreamEvent;
    const read = () => {
      const filter = filterServerConfigEventForSubject(embed);
      filter({ version: 1, type: "providerStatuses", payload: { providers: [signedIn] } });
      const event = filter(usage);
      if (event.type !== "usageLimitSourcesUpdated") throw new Error("expected usage");
      return event.payload.sources;
    };
    const [hub, down] = read();
    expect(JSON.stringify([hub, down])).not.toMatch(/host\.example|10\.0\.0|credit-1/);
    // The signed-in account is on its provider already; the panel can no longer tell.
    expect(hub).toMatchObject({ id: "hub-1", label: "Usage hub 1" });
    expect(hub?.accounts).toEqual([
      {
        id: expect.stringMatching(/^Account [0-9a-f]{6}$/),
        driver: "codex",
        plan: "Pro",
        usageLimits: {
          checkedAt,
          windows,
          resetCredits: { availableCount: 2, nextExpiresAt: checkedAt },
        },
      },
      expect.objectContaining({
        usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed" } },
      }),
    ]);
    expect(down).toMatchObject({ accounts: [], error: "Usage could not be read." });
    expect(read()).toEqual([hub, down]);
    expect(filterServerConfigEventForSubject("owner")(usage)).toBe(usage);
    expect(decodeEvent(encodeEvent(filterServerConfigEventForSubject(embed)(usage)))).toBeDefined();
  });

  it.effect("matches a hub's accounts again when a provider's own usage changes", () =>
    Effect.gen(function* () {
      const limits = { checkedAt, windows };
      const hub = { id: "hub", kind: "cliproxy", label: "Hub", checkedAt };
      const accounts = [
        { id: "a", driver: "codex", email: "me@host.example", usageLimits: limits },
        { id: "b", driver: "codex", email: "team@host.example", usageLimits: limits },
      ];
      const usage = {
        version: 1,
        type: "usageLimitSourcesUpdated",
        payload: { sources: [{ ...hub, accounts }] },
      };
      const statuses = (of: ServerProvider) => ({
        version: 1,
        type: "providerStatuses",
        payload: { providers: [of] },
      });
      const probing = provider("codex", "codex");
      const events = [
        statuses(probing),
        usage,
        statuses(probing),
        statuses(signedIn),
        statuses(signedIn),
        statuses(probing),
      ] as unknown as ReadonlyArray<ServerConfigStreamEvent>;
      const read = (subject: string) =>
        Stream.fromIterable(events).pipe(
          filterServerConfigStreamForSubject(subject),
          Stream.runCollect,
        );
      const shown = (yield* read(embed)).map((event) =>
        event.type === "usageLimitSourcesUpdated"
          ? event.payload.sources[0]!.accounts.length
          : event.type,
      );
      const status = "providerStatuses";
      expect(shown).toEqual([status, 2, status, status, 1, status, status, 2]);
      expect(yield* read("owner")).toEqual(events);
    }),
  );
});
