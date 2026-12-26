import {
  AppId,
  AuthOrchestrationReadScope,
  AuthSessionId,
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
  ServerSettings,
} from "@lecturn/contracts";
import { derive } from "@lecturn/provider-core/server/IdAllocator";
import { resolveProjectSettings } from "@lecturn/shared/projectSettings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import {
  filterProjectSnapshotForSubject,
  filterServerConfigEventForSubject,
  filterShellItem,
  filterShellSnapshotForSubject,
  filterThreadProjectionForSubject,
  filterThreadStream,
  filterTimelineForSubject,
  filterTurnItemForSubject,
  filterShellStream,
} from "./appStreamFilter.ts";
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
    subagents: [],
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
  const linked = {
    ...thread("t", rocketProject),
    lineage: { rootThreadId: "t", parentThreadId: null, relationshipToParent: null },
    delegatedFrom: { environmentId: "vps", threadId: "vps-parent", title: "Private" },
    linkOrigin: { sessionId: "session", label: "VPS" },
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
  const shownAsk = mention("withheld-0", "withheld-1", "withheld", "withheld");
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
  const runHandles = { transcriptDir: "/home/me/.claude/x", scriptPath: "/home/me/x.js" };
  const projection = {
    thread: linked,
    messages: [asked, ...answers.map((answer) => answer.message)],
    subagents: [{ ...task, remoteChild, workflow: { ...workflow, runHandles } }],
    turnItems: items,
    visibleTurnItems: rows(items),
  } as unknown as OrchestrationV2ThreadProjection;
  const shown = {
    thread: thread("t", rocketProject),
    messages: [shownAsk, ...shownAnswers.map((answer) => answer.message)],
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
          ...shownItems,
        ]);
        const read = (item: object) =>
          filterTurnItemForSubject(subject, own)({ item } as never).item;
        expect(items.map(read)).toEqual([...shownItems.slice(0, 2), null, ...shownItems.slice(2)]);
        const timeline = filterTimelineForSubject(subject, own)({ items: rows(items) as never });
        expect(timeline.items).toEqual(rows(shownItems));
        const wire = JSON.stringify([first, events, timeline]);
        for (const kept of ["vps", "VPS", "/home/me", "Private"]) expect(wire).not.toContain(kept);
      }
      const update = yield* filterShellItem(
        embedSubject,
        { kind: "thread.updated", sequence: 9, location: "active", thread: linked },
        ownedByRocketwright,
      );
      expect(JSON.stringify(update)).not.toMatch(/vps|VPS|Private/);
      const shell = filterShellSnapshotForSubject(outsiders[1]!)({
        ...snapshot,
        threads: [linked],
      });
      expect(shell.threads).toHaveLength(1);
      expect(JSON.stringify(shell)).not.toMatch(/vps|VPS|Private/);
    }),
  );

  it("stay on what the owner's sessions read", () => {
    expect(filterThreadProjectionForSubject("owner", own)(projection)).toBe(projection);
    const result = { item: items[2] } as never;
    expect(filterTurnItemForSubject("owner", own)(result)).toBe(result);
    const timeline = { items: rows(items) as never };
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
});
