// @effect-diagnostics nodeBuiltinImport:off
/**
 * The purge of deleted threads against the real schema: every table is either purged or signed for
 * with a reason. Lecturn's own kinds of content stay until `ErasedForkContent` names them, so the
 * tests run twice: as shipped, and with every kind switched on.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@lecturn/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import * as ServerConfig from "../../config.ts";
import * as DeviceService from "../../device/DeviceService.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { PENDING_ROUTING_JSON } from "../../squire/SquireRoomStore.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as DecisionIngestion from "../../threadDecisions/DecisionIngestion.ts";
import * as DecisionJobRepository from "../../threadDecisions/DecisionJobRepository.ts";
import * as DecisionSettingsRepository from "../../threadDecisions/DecisionSettingsRepository.ts";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as ProjectionMaintenance from "../ProjectionMaintenance.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ResourceCleanupService from "../ResourceCleanupService.ts";
import {
  ErasedForkContent,
  FORK_CONTENT_KINDS,
  forkContent,
  type ForkContentKind,
} from "./DeletedThreadForkContent.ts";

const IDS = "ids, hashes, states and times only";
const GLOBAL = "not about one thread";
const UPSTREAM = "upstream keeps it: storage cleanup and usage history read it";
const UNUSED = "made empty by migration 55, no code writes it";
const DECISION = "the user guide promises that decisions and their evidence stay";
const TASK = "belongs to a scheduled task, which outlives the threads it starts";
const UNCONFIRMED = "kept until the user confirms the erase of this kind";
const WORKFLOW = "belongs to a workflow run, which outlives the threads of its steps";

/** Signed list: tables a purge leaves alone, and why. A new table fails the test until it is here. */
const KEPT: Readonly<Record<string, string>> = {
  agent_feedback: UNCONFIRMED,
  app_pairing_requests: GLOBAL,
  app_registrations: GLOBAL,
  auth_connect_devices: GLOBAL,
  auth_pairing_links: GLOBAL,
  auth_sessions: GLOBAL,
  contextual_actions: "receipts of the user's own actions on groups and sources, ids only",
  contextual_candidate_observations: IDS,
  contextual_conflicts: UNCONFIRMED,
  contextual_context_boundaries: IDS,
  contextual_decision_groups: GLOBAL,
  contextual_display_summaries: UNCONFIRMED,
  contextual_evaluations: UNCONFIRMED,
  contextual_exclusions: IDS,
  contextual_group_members: GLOBAL,
  contextual_host_state: GLOBAL,
  contextual_inherited_disclosures: IDS,
  contextual_lineage: IDS,
  contextual_outbox: IDS,
  contextual_packets: UNCONFIRMED,
  contextual_preparations: UNCONFIRMED,
  contextual_project_settings: GLOBAL,
  contextual_purge_jobs: GLOBAL,
  contextual_receipts: UNCONFIRMED,
  contextual_supply: IDS,
  contextual_suppression: IDS,
  contextual_thread_settings: IDS,
  contextual_turn_queue: UNCONFIRMED,
  contextual_turn_watermarks: IDS,
  decision_coverage: IDS,
  decision_evaluations: UNCONFIRMED,
  decision_evidence: DECISION,
  decision_ingestion_cursor: GLOBAL,
  decision_jobs: UNCONFIRMED,
  decision_outbox: GLOBAL,
  decision_project_settings: GLOBAL,
  decision_relation_queue: DECISION,
  decision_relation_suggestions: DECISION,
  decision_relationships: DECISION,
  decision_scans: "the project's own tracking description and ids",
  decision_sources: IDS,
  decision_suppression: IDS,
  decision_thread_state: IDS,
  effect_sql_migrations: GLOBAL,
  issue_tracker_accounts: GLOBAL,
  issue_tracker_bindings: GLOBAL,
  layout_command_approvals: GLOBAL,
  orchestration_command_receipts: "ids and refusal reasons; repeated commands read them",
  orchestration_v2_command_receipts: UNUSED,
  orchestration_v2_events: UNUSED,
  orchestration_v2_projection_checkpoint_scopes: UPSTREAM,
  orchestration_v2_projection_checkpoints: UPSTREAM,
  orchestration_v2_projection_context_transfers: UPSTREAM,
  orchestration_v2_projection_metadata: GLOBAL,
  orchestration_v2_projection_provider_session_bindings: UPSTREAM,
  orchestration_v2_projection_provider_sessions: UPSTREAM,
  orchestration_v2_projection_provider_threads: UPSTREAM,
  orchestration_v2_projection_provider_turns: UPSTREAM,
  orchestration_v2_projection_run_attempts: UPSTREAM,
  orchestration_v2_projection_thread_item_counts: IDS,
  orchestration_v2_projection_turn_item_counts: IDS,
  orchestration_v2_thread_launch_workflows: UNUSED,
  peer_environment_links: GLOBAL,
  projection_projects: GLOBAL,
  projection_thread_pull_requests: "facts of the pull request, not of the thread",
  projection_thread_sessions: UPSTREAM,
  provider_session_runtime: UPSTREAM,
  pull_request_files_viewed: GLOBAL,
  pull_request_review_guides: GLOBAL,
  pull_request_watch_receipts: GLOBAL,
  pull_request_watch_settings: GLOBAL,
  pull_request_watches: GLOBAL,
  saga_workbench: GLOBAL,
  saga_workbench_activity: GLOBAL,
  saga_workbench_receipts: GLOBAL,
  scheduled_task_webhook_deliveries: TASK,
  scheduled_task_webhook_pending: TASK,
  scheduled_task_webhook_relay_deliveries: TASK,
  scheduled_task_webhook_replay_keys: TASK,
  scheduled_tasks: TASK,
  sqlite_sequence: GLOBAL,
  squire: GLOBAL,
  squire_action_log: UNCONFIRMED,
  squire_budget_usage: IDS,
  squire_card: UNCONFIRMED,
  squire_event: UNCONFIRMED,
  squire_grant: IDS,
  squire_reactor_cursor: GLOBAL,
  squire_room: "a room of its own with the topic its creator gave it",
  squire_room_member: IDS,
  squire_room_post: UNCONFIRMED,
  squire_rule: IDS,
  squire_summary: UNCONFIRMED,
  squire_trigger: GLOBAL,
  stave_lifecycle_cursor: GLOBAL,
  stave_lifecycle_policy: GLOBAL,
  stave_lifecycle_schedule_resets: GLOBAL,
  stave_project_lifecycle: GLOBAL,
  task_folders: "paths of folders on disk, which storage cleanup removes",
  thread_decisions: DECISION,
  thread_notes: "the user guide promises that a note stays when its thread is removed",
  workflow_hooks: WORKFLOW,
  workflow_mail: WORKFLOW,
  workflow_marks: WORKFLOW,
  workflow_pool_places: WORKFLOW,
  workflow_run_references: WORKFLOW,
  workflow_runs: WORKFLOW,
  workflow_signals: WORKFLOW,
  workflow_steps: WORKFLOW,
  workflow_store: WORKFLOW,
  workflow_triggers: WORKFLOW,
  workflow_waits: WORKFLOW,
};

/**
 * Signed for as `WORKFLOW` too. The workflow engine makes them when a workflow is first loaded, so
 * a fresh schema has none. Steps' results stay in them until the sweep prunes an ended run.
 */
const KEPT_BY_ENGINE = [
  "cluster_locks",
  "cluster_messages",
  "cluster_migrations",
  "cluster_replies",
  "cluster_runner_migrations",
  "cluster_runners",
];

/** Rows of these change in place; the message search index follows the messages by trigger. */
const TOMBSTONED = [
  "orchestration_events",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_legacy_imports",
  "orchestration_v2_projection_threads",
  "projection_threads",
  "orchestration_v2_message_search",
  "orchestration_v2_message_search_config",
  "orchestration_v2_message_search_data",
  "orchestration_v2_message_search_docsize",
  "orchestration_v2_message_search_idx",
];

const T0 = "2026-11-01T00:00:00.000Z";
const T1 = "2026-11-01T01:00:00.000Z";
const T2 = "2026-11-01T02:00:00.000Z";
const T3 = "2026-11-01T03:00:00.000Z";

const providerInstanceId = ProviderInstanceId.make("codex");

const testLayer = (options: {
  readonly pruneCoveredEvents: boolean;
  readonly eraseOld?: boolean;
  /** Ships off; on here unless a test is about the settings. */
  readonly eraseNew?: boolean;
  /** Lecturn's own kinds this purge erases; as shipped without it. */
  readonly erases?: ReadonlyArray<ForkContentKind>;
  /** The last event an active Squire has read; without it none reads, as the storage sweep sees. */
  readonly squireReadThrough?: () => number;
}) => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.mergeAll(
    EventStore.layer.pipe(Layer.provideMerge(database)),
    ProjectionStore.layer.pipe(Layer.provideMerge(database)),
  );
  const { squireReadThrough } = options;
  return Layer.mergeAll(
    stores,
    EventSink.layer.pipe(Layer.provide(stores)),
    ProjectionMaintenance.layer.pipe(
      Layer.provide(stores),
      Layer.provide(
        Layer.succeed(ProjectionMaintenance.PruneCoveredEvents, options.pruneCoveredEvents),
      ),
      Layer.provide(
        options.erases === undefined
          ? Layer.empty
          : Layer.succeed(ErasedForkContent, options.erases),
      ),
      Layer.provide(
        Layer.succeed(
          ProjectionMaintenance.CompactionFloor,
          ProjectionMaintenance.CompactionFloor.of({
            pullRequestLinkFloor: Effect.sync(() => Option.fromUndefinedOr(squireReadThrough?.())),
            eventFloor: Effect.succeedNone,
          }),
        ),
      ),
    ),
  ).pipe(
    Layer.provideMerge(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            ...(options.eraseOld === true && { LECTURN_ERASE_OLD_DELETED_THREADS: "1" }),
            ...(options.eraseNew !== false && { LECTURN_ERASE_NEW_DELETED_THREADS: "1" }),
          },
        }),
      ),
    ),
  );
};

/** When this database took the update that began to purge. */
const updatedAt = (at: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`UPDATE effect_sql_migrations SET created_at = ${at} WHERE migration_id = 111`,
  );

type Row = Readonly<Record<string, string | number | null>>;

/** Fills each text column the row does not name with `word`, as JSON or a time where it holds one. */
const insertRow = Effect.fn("insertRow")(function* (table: string, word: string, row: Row) {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{
    readonly name: string;
    readonly type: string;
    readonly pk: number;
  }>`SELECT name, type, pk FROM pragma_table_info(${table})`;
  const values: Record<string, string | number | null> = { ...row };
  for (const { name, type, pk } of columns) {
    if (name in values) continue;
    if (type === "INTEGER") {
      if (pk === 0) values[name] = 0;
    } else if (name.endsWith("_at")) {
      values[name] = T0;
    } else {
      values[name] = name.endsWith("_json") ? JSON.stringify({ text: word }) : word;
    }
  }
  yield* sql`INSERT INTO ${sql(table)} ${sql.insert(values)}`;
});

const thread = (id: string, word: string): OrchestrationV2AppThread => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make(`project:${id}`),
  title: `title ${word}`,
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  importedFrom: {
    providerInstanceId,
    driverKind: "codex" as never,
    sessionId: `session:${id}`,
    cwd: "/tmp/example",
    title: `imported ${word}`,
    importedAt: T0,
    historyTruncated: false,
  },
  createdBy: "user",
  creationSource: "web",
  createdAt: DateTime.makeUnsafe(T0),
  updatedAt: DateTime.makeUnsafe(T0),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  opens: { openedAt: 1, score: 1, picks: [{ query: word, at: 1 }] },
  tags: [word],
  appData: word,
  appSubtitle: word,
  rollbackFailure: { requestId: CommandId.make("rollback"), message: word },
  lastTitleRegeneration: {
    status: "failed" as never,
    message: word,
    requestId: CommandId.make("title"),
    completedAt: DateTime.makeUnsafe(T0),
  },
  deletedAt: null,
});

const writeEvent = (
  type: "thread.created" | "thread.deleted",
  payload: OrchestrationV2AppThread,
  at: string,
) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`event:${payload.id}:${type}`),
          type,
          threadId: payload.id,
          providerInstanceId,
          occurredAt: DateTime.makeUnsafe(at),
          payload,
        },
      ],
    }),
  );

const deleteThread = (value: OrchestrationV2AppThread, at: string) =>
  writeEvent(
    "thread.deleted",
    { ...value, deletedAt: DateTime.makeUnsafe(at), updatedAt: DateTime.makeUnsafe(at) },
    at,
  );

let turnSequence = 0;
const threadRef = (id: string) => JSON.stringify([{ kind: "thread", threadId: id }]);

const LOG_KEYS = {
  squire_id: "squire",
  room_id: null,
  trigger_id: null,
  task_id: null,
  run_id: null,
};

/** One thread with `word` in every place that can hold its text, in upstream's tables and ours. */
const writeEverywhere = Effect.fn("writeEverywhere")(function* (id: string, word: string) {
  const value = thread(id, word);
  const byThread = { thread_id: id, project_id: value.projectId };
  yield* writeEvent("thread.created", value, T0);
  for (const table of ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES) {
    yield* insertRow(table, word, {
      thread_id: id,
      ...(table === "orchestration_v2_projection_messages" ? { role: "user", node_id: null } : {}),
      ...(table === "orchestration_v2_projection_turn_items" ? { type: "reasoning" } : {}),
    });
  }
  yield* insertRow("orchestration_events", word, {
    event_id: `event:${id}:message`,
    aggregate_kind: "thread",
    stream_id: id,
    stream_version: 1000,
    event_type: "message.updated",
    occurred_at: T1,
    actor_kind: "user",
    application_event_version: 2,
    command_id: null,
    causation_event_id: null,
    correlation_id: null,
  });
  yield* insertRow("orchestration_v2_effect_outbox", word, {
    effect_id: `effect:${id}`,
    command_id: `command:${id}`,
    thread_id: id,
    effect_type: "provider-session.apply-thread-title",
    status: "succeeded",
    lease_expires_at: null,
  });

  yield* insertRow("thread_notes", word, {
    id: `note:${id}`,
    ...byThread,
    message_id: `message:${id}`,
    message_role: "user",
  });
  yield* insertRow("agent_feedback", word, { id: `feedback:${id}`, thread_id: id });

  yield* insertRow("contextual_preparations", word, {
    id: `prep:${id}`,
    ...byThread,
    submission_id: `submission:${id}`,
    message_id: `message:${id}`,
    state: "delivered",
    dispatch_id: `dispatch:${id}`,
    created_at: T1,
    updated_at: T3,
  });
  yield* insertRow("contextual_packets", word, {
    id: `packet:${id}`,
    preparation_id: `prep:${id}`,
    thread_id: id,
  });
  yield* insertRow("contextual_display_summaries", word, { packet_id: `packet:${id}` });
  yield* insertRow("contextual_receipts", word, {
    id: `receipt:${id}`,
    dispatch_id: `dispatch:${id}`,
    thread_id: id,
    packet_id: `packet:${id}`,
  });
  yield* insertRow("contextual_conflicts", word, {
    id: `conflict:${id}`,
    thread_id: id,
    preparation_id: `prep:${id}`,
  });
  yield* insertRow("contextual_turn_queue", word, {
    event_id: `turn:${id}`,
    sequence: ++turnSequence,
    thread_id: id,
    preparation_id: `prep:${id}`,
    dispatch_id: `dispatch:${id}`,
    state: "done",
  });
  yield* insertRow("contextual_evaluations", word, {
    fingerprint: `candidate:prep:${id}:one`,
    updated_at: T2,
  });

  yield* insertRow("decision_jobs", word, {
    id: `job:${id}`,
    ...byThread,
    consumer_id: "live",
    scan_id: null,
    state: "committed",
    source_message_id: `message:${id}`,
    description: "architecture",
    fingerprint: `fingerprint:${id}`,
    run_id: `run:${id}`,
    stage_json: JSON.stringify({
      evaluationRequestIds: { [`evaluation:${id}`]: "request" },
      writerOutput: word,
    }),
    provider_binding_json: null,
    lease_owner: null,
    lease_until: null,
    reason: null,
  });
  yield* insertRow("decision_evaluations", word, {
    fingerprint: `evaluation:${id}`,
    project_id: value.projectId,
  });
  yield* insertRow("thread_decisions", word, {
    id: `decision:${id}`,
    ...byThread,
    attribution: "user-directed",
    review_state: "unreviewed",
    lifecycle: "current",
    action_key: `action:${id}`,
  });
  yield* insertRow("decision_evidence", word, {
    id: `evidence:${id}`,
    decision_id: `decision:${id}`,
    thread_id: id,
    message_id: `message:${id}`,
    role: "user",
  });

  const event = (key: string, row: Row) =>
    insertRow("squire_event", word, { squire_id: "squire", state_key: `${key}:${id}`, ...row });
  yield* event("own", { thread_id: id, status: "pending" });
  yield* event("told", {
    thread_id: null,
    status: "delivered",
    payload_json: JSON.stringify({
      type: "message",
      body: word,
      refs: [{ kind: "thread", threadId: id }],
    }),
  });
  yield* event("raised", {
    thread_id: null,
    status: "pending",
    payload_json: JSON.stringify({ type: "item-raised", title: word, targetThreadId: id }),
  });
  yield* insertRow("squire_summary", word, { thread_id: id, run_id: "run", stage: "final" });
  const card = (key: string, row: Row) =>
    insertRow("squire_card", word, {
      id: `card:${key}:${id}`,
      squire_id: `squire:${key}`,
      kind: "steer",
      execution_key: null,
      dedupe_key: `${key}:${id}`,
      ...row,
    });
  yield* card("settled", { target_thread_id: id, status: "executed" });
  yield* card("open", { target_thread_id: id, status: "open" });
  yield* card("names", {
    target_thread_id: null,
    status: "dismissed",
    payload_json: JSON.stringify({ type: "overlap", text: word, threads: [{ threadId: id }] }),
  });
  yield* insertRow("squire_action_log", word, {
    ...LOG_KEYS,
    kind: "tool.called",
    thread_id: id,
    card_id: null,
    invocation_key: `call:${id}`,
    execution_key: null,
  });
  yield* insertRow("squire_action_log", word, {
    ...LOG_KEYS,
    kind: "card.created",
    thread_id: null,
    card_id: `card:names:${id}`,
    invocation_key: null,
    execution_key: null,
  });
  yield* insertRow("squire_room_post", word, {
    message_key: `post:${id}`,
    room_id: "room",
    refs_json: threadRef(id),
  });
  return value;
});

/** `table.column` of every value that holds `word`, once per row. */
const placesOf = Effect.fn("placesOf")(function* (word: string) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
      AND name NOT LIKE 'orchestration_v2_message_search%'
  `;
  const places: Array<string> = [];
  for (const { name: table } of tables) {
    const columns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${table})
    `;
    for (const { name: column } of columns) {
      const rows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM ${sql(table)} WHERE instr(CAST(${sql(column)} AS TEXT), ${word}) > 0
      `;
      for (let i = 0; i < (rows[0]?.count ?? 0); i++) places.push(`${table}.${column}`);
    }
  }
  const found = yield* sql`
    SELECT rowid FROM orchestration_v2_message_search
    WHERE orchestration_v2_message_search MATCH ${`"${word}"`}
  `;
  return [...places, ...found.map(() => "orchestration_v2_message_search")].sort();
});

const tablesOf = (places: ReadonlyArray<string>) =>
  [...new Set(places.map((place) => place.split(".")[0]!))].sort();

const forkTables = Effect.map(SqlClient.SqlClient, (sql) =>
  forkContent(sql, null).map(({ kind, table }) => ({ kind, table })),
);
/** Every table with text of a thread, whether its kind is switched on or not. */
const contentTables = Effect.map(forkTables, (tables) => [
  ...ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES,
  ...tables.map(({ table }) => table),
]);

const purge = (id: ThreadId) =>
  Effect.flatMap(ProjectionMaintenance.ProjectionMaintenanceV2, (maintenance) =>
    maintenance.purgeDeletedThread(id),
  );
const sweep = Effect.flatMap(ProjectionMaintenance.ProjectionMaintenanceV2, (maintenance) =>
  maintenance.pruneEventStore(),
).pipe(Effect.map((result) => result.purgedRowCount));

const isWrite = (statement: Statement.Statement<unknown>) =>
  /^\s*(DELETE|UPDATE)/.test(statement.compile()[0]);

/** Where the user guide promises that text outlives its thread. */
const PROMISED = ["decision_evidence", "thread_decisions", "thread_notes"];
const WAITING = Object.keys(KEPT).filter((table) => KEPT[table] === UNCONFIRMED);
/** The tables a purge leaves the word in; as shipped, tags and app data stay in the thread's row. */
const leftBy = (erases: ReadonlyArray<ForkContentKind> | undefined) =>
  erases === undefined
    ? [
        ...PROMISED,
        ...WAITING,
        "orchestration_events",
        "orchestration_v2_projection_threads",
      ].sort()
    : PROMISED;
/** The owner's two settings; the first row is how Lecturn ships. */
const SETTINGS = [
  { eraseOld: false, eraseNew: false, name: "neither setting" },
  { eraseOld: true, eraseNew: false, name: "only the old deletions" },
  { eraseOld: false, eraseNew: true, name: "only the new deletions" },
  { eraseOld: true, eraseNew: true, name: "both settings" },
];
const MODES = [
  { erases: undefined, mode: "as shipped" },
  { erases: FORK_CONTENT_KINDS, mode: "with every kind switched on" },
];

it.effect("every table of the schema is purged or signed for", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table'
    `;
    const erased = yield* ErasedForkContent;
    const forkPurged = (yield* forkTables).filter(({ kind }) => erased.includes(kind));
    const purged = [
      ...ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES,
      ...forkPurged.map(({ table }) => table),
      ...TOMBSTONED,
    ];
    assert.deepEqual(
      purged.filter((table) => table in KEPT),
      [],
    );
    assert.deepEqual([...purged, ...Object.keys(KEPT)].sort(), tables.map((t) => t.name).sort());
    // Everything that waits for the user can be switched on, and nothing else has a switch.
    assert.deepEqual(
      (yield* forkTables)
        .filter(({ kind }) => !erased.includes(kind))
        .map(({ table }) => table)
        .sort(),
      [...WAITING].sort(),
    );
    // One that a migration makes belongs in `KEPT`.
    assert.deepEqual(
      tables.filter((table) => KEPT_BY_ENGINE.includes(table.name)),
      [],
    );
  }).pipe(Effect.provide(testLayer({ pruneCoveredEvents: false }))),
);

it("as shipped, no kind of Lecturn's own content is erased", () => {
  assert.deepEqual(ErasedForkContent.defaultValue(), []);
});

describe.each(
  [false, true].flatMap((pruneCoveredEvents) =>
    MODES.map((mode) => ({ pruneCoveredEvents, ...mode })),
  ),
)("covered-event pruning $pruneCoveredEvents, $mode", ({ pruneCoveredEvents, erases }) => {
  const layer = testLayer({ pruneCoveredEvents, ...(erases && { erases }) });
  const left = leftBy(erases);
  const waiting = (places: ReadonlyArray<string>) =>
    places.filter((place) => WAITING.includes(place.split(".")[0]!));

  it.effect("a purged thread's word is left only where it is kept, and the purge is done", () =>
    Effect.gen(function* () {
      yield* updatedAt("2026-10-01 00:00:00");
      const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
      yield* writeEverywhere("thread:live", "marmalade");
      const before = yield* placesOf("zebrafish");
      // The word was in every purged table, or the search below proves nothing.
      assert.deepEqual(
        (yield* contentTables).filter((table) => !tablesOf(before).includes(table)),
        [],
      );
      const live = yield* placesOf("marmalade");

      yield* deleteThread(deleted, T3);
      assert.isAbove(yield* purge(deleted.id), 0);

      const after = yield* placesOf("zebrafish");
      assert.deepEqual(tablesOf(after), left);
      assert.deepEqual(waiting(after), erases === undefined ? waiting(before) : []);
      assert.deepEqual(yield* placesOf("marmalade"), live);
      assert.equal(yield* purge(deleted.id), 0);
      // What stays never brings the thread back: a later sweep writes nothing at all.
      for (let pass = 1; pass <= 3; pass++) {
        let writes = 0;
        const count: Statement.Transformer = (statement) => {
          if (isWrite(statement)) writes++;
          return Effect.succeed(statement);
        };
        const purged = yield* sweep.pipe(
          Effect.provideService(Statement.CurrentTransformer, count),
        );
        assert.deepEqual({ purged, writes }, { purged: 0, writes: 0 }, `sweep ${pass}`);
      }
      assert.deepEqual(yield* placesOf("zebrafish"), after);
      assert.deepEqual(yield* placesOf("marmalade"), live);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("the sweep finishes a purge that stopped at any statement", () =>
    Effect.gen(function* () {
      yield* updatedAt("2026-10-01 00:00:00");
      const statements = yield* Effect.gen(function* () {
        const counted = yield* writeEverywhere("thread:counted", "counted");
        yield* deleteThread(counted, T3);
        let writes = 0;
        const count: Statement.Transformer = (statement) => {
          if (isWrite(statement)) writes++;
          return Effect.succeed(statement);
        };
        yield* purge(counted.id).pipe(Effect.provideService(Statement.CurrentTransformer, count));
        return writes;
      });
      assert.isAbove(statements, erases === undefined ? 15 : 30);
      for (let stopAt = 1; stopAt <= statements; stopAt++) {
        const word = `stopped${stopAt}x`;
        const stopped = yield* writeEverywhere(`thread:stopped:${stopAt}`, word);
        yield* deleteThread(stopped, T3);
        let writes = 0;
        const stop: Statement.Transformer = (statement) =>
          isWrite(statement) && ++writes === stopAt
            ? Effect.die("stopped")
            : Effect.succeed(statement);
        const exit = yield* purge(stopped.id).pipe(
          Effect.provideService(Statement.CurrentTransformer, stop),
          Effect.exit,
        );
        assert.equal(exit._tag, "Failure");
        yield* sweep;
        assert.deepEqual(tablesOf(yield* placesOf(word)), left, `stopped at ${stopAt}`);
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a thread deleted before the update keeps its text", () =>
    Effect.gen(function* () {
      yield* updatedAt("2026-11-01 02:00:00");
      const old = yield* writeEverywhere("thread:old", "zebrafish");
      const later = yield* writeEverywhere("thread:later", "marmalade");
      yield* deleteThread(old, T1);
      yield* deleteThread(later, T3);
      const before = yield* placesOf("zebrafish");

      assert.equal(yield* purge(old.id), 0);
      assert.isAbove(yield* sweep, 0);

      const after = yield* placesOf("zebrafish");
      // Without covered-event pruning nothing of it goes; with it, only events may.
      assert.deepEqual(
        after.filter((place) => !place.startsWith("orchestration_events.")),
        before.filter((place) => !place.startsWith("orchestration_events.")),
      );
      assert.deepEqual(tablesOf(yield* placesOf("marmalade")), left);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("the owner's switch erases the old ones too", () =>
    Effect.gen(function* () {
      yield* updatedAt("2026-11-01 02:00:00");
      const old = yield* writeEverywhere("thread:old", "zebrafish");
      yield* deleteThread(old, T1);
      assert.isAbove(yield* sweep, 0);
      assert.deepEqual(tablesOf(yield* placesOf("zebrafish")), left);
      assert.equal(yield* sweep, 0);
    }).pipe(
      Effect.provide(testLayer({ pruneCoveredEvents, eraseOld: true, ...(erases && { erases }) })),
    ),
  );

  it.effect.each(SETTINGS)("without a record of the update, $name", ({ eraseOld, eraseNew }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 111`;
      const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
      yield* deleteThread(deleted, T3);
      const purged = yield* purge(deleted.id);
      if (eraseOld && eraseNew) {
        assert.isAbove(purged, 0);
        assert.deepEqual(tablesOf(yield* placesOf("zebrafish")), left);
        return;
      }
      // Old and new cannot be told apart, so one setting alone erases nothing.
      assert.equal(purged, 0);
      assert.equal(yield* sweep, 0);
      assert.includeMembers(tablesOf(yield* placesOf("zebrafish")), yield* contentTables);
    }).pipe(
      Effect.provide(
        testLayer({ pruneCoveredEvents, eraseOld, eraseNew, ...(erases && { erases }) }),
      ),
    ),
  );
});

/**
 * What the owner can ask about, by the tables or `table.column` that hold it, and what a purge does
 * with it. "waiting": kept as shipped, erased once the kind is switched on.
 */
const KINDS: ReadonlyArray<{
  readonly kind: string;
  readonly tables: ReadonlyArray<string>;
  readonly purge: "erased" | "kept" | "waiting";
}> = [
  {
    kind: "messages and the agent's work",
    tables: [
      ...ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES,
      "orchestration_v2_message_search",
    ],
    purge: "erased",
  },
  {
    kind: "titles",
    tables: ["orchestration_v2_projection_threads.title"],
    purge: "erased",
  },
  { kind: "answers to feedback requests", tables: ["agent_feedback"], purge: "waiting" },
  {
    kind: "Contextual text",
    tables: [
      "contextual_conflicts",
      "contextual_display_summaries",
      "contextual_packets",
      "contextual_preparations",
      "contextual_receipts",
      "contextual_turn_queue",
    ],
    purge: "waiting",
  },
  {
    kind: "Squire text",
    tables: ["squire_action_log", "squire_event", "squire_room_post", "squire_summary"],
    purge: "waiting",
  },
  { kind: "Squire cards", tables: ["squire_card"], purge: "waiting" },
  {
    kind: "evaluations",
    tables: ["contextual_evaluations", "decision_evaluations", "decision_jobs"],
    purge: "waiting",
  },
  {
    kind: "checkpoint records",
    tables: ["orchestration_v2_projection_checkpoints"],
    purge: "kept",
  },
  { kind: "notes", tables: ["thread_notes"], purge: "kept" },
  { kind: "decisions", tables: ["decision_evidence", "thread_decisions"], purge: "kept" },
];

it.effect("the kinds of data below cover every purged table", () =>
  Effect.gen(function* () {
    const listed = KINDS.filter(({ purge }) => purge !== "kept").flatMap(({ tables }) => tables);
    assert.deepEqual(
      (yield* contentTables).filter((table) => !listed.includes(table)),
      [],
    );
    assert.deepEqual(
      KINDS.filter(({ purge }) => purge === "waiting")
        .flatMap(({ tables }) => tables)
        .sort(),
      [...WAITING].sort(),
    );
  }).pipe(Effect.provide(testLayer({ pruneCoveredEvents: false }))),
);

describe.each(SETTINGS.flatMap((owner) => MODES.map((mode) => ({ ...owner, ...mode }))))(
  "deleted before and after the update, $name, $mode",
  ({ eraseOld, eraseNew, erases }) => {
    const layer = testLayer({
      pruneCoveredEvents: false,
      eraseOld,
      eraseNew,
      ...(erases && { erases }),
    });
    it.effect.each(KINDS)("$kind: $purge", ({ tables, purge: outcome }) =>
      Effect.gen(function* () {
        yield* updatedAt("2026-11-01 02:00:00");
        const old = yield* writeEverywhere("thread:old", "zebrafish");
        const later = yield* writeEverywhere("thread:later", "marmalade");
        for (const [{ id }, word] of [
          [old, "zebrafish"],
          [later, "marmalade"],
        ] as const) {
          yield* insertRow("orchestration_v2_projection_checkpoints", word, { thread_id: id });
        }
        yield* deleteThread(old, T1);
        yield* deleteThread(later, T3);
        const held = (word: string) =>
          Effect.map(placesOf(word), (places) =>
            places.filter((place) => tables.some((t) => place === t || place.startsWith(`${t}.`))),
          );
        const erased = outcome === "erased" || (outcome === "waiting" && erases !== undefined);
        const before = { old: yield* held("zebrafish"), later: yield* held("marmalade") };
        const holders = [...new Set(tables.map((table) => table.split(".")[0]!))].sort();
        assert.deepEqual(tablesOf(before.old), holders);
        assert.deepEqual(tablesOf(before.later), holders);

        // The deletion's purge and the sweep for interrupted ones, each on both threads.
        yield* purge(later.id);
        yield* purge(old.id);
        yield* sweep;
        yield* sweep;

        assert.deepEqual(yield* held("marmalade"), erased && eraseNew ? [] : before.later);
        assert.deepEqual(yield* held("zebrafish"), erased && eraseOld ? [] : before.old);
      }).pipe(Effect.provide(layer)),
    );

    it.effect("the thread's row and its two kept events: the title goes, the fields wait", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* updatedAt("2026-11-01 02:00:00");
        const later = yield* writeEverywhere("thread:later", "marmalade");
        yield* deleteThread(later, T3);
        const readPayloads = sql<{ readonly payload: string }>`
        SELECT payload_json AS payload FROM orchestration_v2_projection_threads
        UNION ALL
        SELECT payload_json FROM orchestration_events
        WHERE event_type IN ('thread.created', 'thread.deleted')
      `;
        const before = yield* readPayloads;
        yield* purge(later.id);
        yield* sweep;
        const payloads = yield* readPayloads;
        assert.lengthOf(payloads, 3);
        if (!eraseNew) {
          assert.deepEqual(payloads, before);
          return;
        }
        for (const { payload } of payloads) {
          const { title, tags, appData, appSubtitle, importedFrom } = JSON.parse(payload);
          assert.deepEqual(
            { title, tags, appData, appSubtitle, imported: importedFrom.title },
            erases === undefined
              ? {
                  title: "Deleted thread",
                  tags: ["marmalade"],
                  appData: "marmalade",
                  appSubtitle: "marmalade",
                  imported: "imported marmalade",
                }
              : {
                  title: "Deleted thread",
                  tags: undefined,
                  appData: undefined,
                  appSubtitle: undefined,
                  imported: "",
                },
          );
        }
      }).pipe(Effect.provide(layer)),
    );

    it.effect("attachments: gone with the deletion itself, never by a purge", () =>
      Effect.gen(function* () {
        const { attachmentsDir } = yield* ServerConfig.ServerConfig;
        const cleanup = yield* ResourceCleanupService.ResourceCleanupService;
        yield* updatedAt("2026-11-01 02:00:00");
        const file = (id: string) => NodePath.join(attachmentsDir, `${id}.png`);
        const threads = [
          { value: yield* writeEverywhere("thread:old", "zebrafish"), at: T1, id: "old-file" },
          { value: yield* writeEverywhere("thread:later", "marmalade"), at: T3, id: "later-file" },
        ];
        for (const { value, at, id } of threads) {
          NodeFS.writeFileSync(file(id), "png");
          yield* deleteThread(value, at);
          yield* purge(value.id);
        }
        yield* sweep;
        assert.deepEqual(
          threads.map(({ id }) => NodeFS.existsSync(file(id))),
          [true, true],
        );
        for (const { value, id } of threads) yield* cleanup.cleanupAttachments([id], value.id);
        assert.deepEqual(
          threads.map(({ id }) => NodeFS.existsSync(file(id))),
          [false, false],
        );
      }).pipe(
        Effect.provide(
          ResourceCleanupService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(TerminalManager.TerminalManager)({}),
                Layer.mock(PreviewManager.PreviewManager)({}),
                Layer.mock(DeviceService.DeviceService)({}),
                Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
              ),
            ),
            Layer.provideMerge(layer),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-purge-attachments-" }),
            ),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    );
  },
);

it.effect("the setting switched on later also erases what was deleted while it was off", () =>
  Effect.gen(function* () {
    yield* updatedAt("2026-11-01 02:00:00");
    const old = yield* writeEverywhere("thread:old", "zebrafish");
    const later = yield* writeEverywhere("thread:later", "marmalade");
    yield* deleteThread(old, T1);
    yield* deleteThread(later, T3);
    const before = yield* placesOf("zebrafish");
    const meanwhile = yield* placesOf("marmalade");
    assert.equal(yield* purge(later.id), 0);
    assert.equal(yield* sweep, 0);
    assert.deepEqual(yield* placesOf("marmalade"), meanwhile);

    const switchedOn = ConfigProvider.fromUnknown({ LECTURN_ERASE_NEW_DELETED_THREADS: "true" });
    assert.isAbove(
      yield* sweep.pipe(Effect.provideService(ConfigProvider.ConfigProvider, switchedOn)),
      0,
    );
    assert.deepEqual(tablesOf(yield* placesOf("marmalade")), leftBy(undefined));
    assert.deepEqual(yield* placesOf("zebrafish"), before);
  }).pipe(Effect.provide(testLayer({ pruneCoveredEvents: false, eraseNew: false }))),
);

it.effect("a kind switched on later is taken from threads that were purged before", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* updatedAt("2026-10-01 00:00:00");
    const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
    yield* writeEverywhere("thread:live", "marmalade");
    yield* deleteThread(deleted, T3);
    yield* purge(deleted.id);
    assert.equal(yield* sweep, 0);
    const live = yield* placesOf("marmalade");
    const forkOf = (kinds: ReadonlyArray<ForkContentKind>) =>
      Effect.map(forkTables, (tables) =>
        tables.filter(({ kind }) => !kinds.includes(kind)).map(({ table }) => table),
      );

    for (let on = 1; on <= FORK_CONTENT_KINDS.length; on++) {
      const erases = FORK_CONTENT_KINDS.slice(0, on);
      const laterSweep = sweep.pipe(
        Effect.provide(
          Layer.fresh(ProjectionMaintenance.layer).pipe(
            Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
            Layer.provide(Layer.succeed(ErasedForkContent, erases)),
            Layer.provide(
              Layer.succeed(
                ProjectionMaintenance.CompactionFloor,
                ProjectionMaintenance.CompactionFloor.of({
                  pullRequestLinkFloor: Effect.succeedNone,
                  eventFloor: Effect.succeedNone,
                }),
              ),
            ),
          ),
        ),
      );
      yield* laterSweep;
      const places = tablesOf(yield* placesOf("zebrafish"));
      assert.deepEqual(
        places,
        [
          ...PROMISED,
          ...(yield* forkOf(erases)),
          ...(erases.includes("thread-fields")
            ? []
            : ["orchestration_events", "orchestration_v2_projection_threads"]),
        ].sort(),
        erases.join(),
      );
      assert.equal(yield* laterSweep, 0);
    }
    assert.deepEqual(yield* placesOf("marmalade"), live);
  }).pipe(Effect.provide(testLayer({ pruneCoveredEvents: false }))),
);

// The rest covers kinds that are not switched on yet.
const everyKind = { pruneCoveredEvents: false, erases: FORK_CONTENT_KINDS };

it.effect("the deletion's own purge leaves open Squire work, which the sweep then takes", () => {
  const places = Effect.map(placesOf("zebrafish"), tablesOf);
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* updatedAt("2026-10-01 00:00:00");
    const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
    yield* deleteThread(deleted, T3);
    // The runtime's instance, which is not told how far a Squire has read.
    yield* purge(deleted.id).pipe(
      Effect.provide(
        Layer.fresh(ProjectionMaintenance.layer).pipe(
          Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
          Layer.provide(Layer.succeed(ErasedForkContent, FORK_CONTENT_KINDS)),
        ),
      ),
    );
    assert.deepEqual(yield* places, [...PROMISED, "squire_card", "squire_event"].sort());
    assert.deepEqual(yield* sql`SELECT id FROM squire_card`, [{ id: "card:open:thread:deleted" }]);
    assert.isAbove(yield* sweep, 0);
    assert.deepEqual(yield* places, PROMISED);
  }).pipe(Effect.provide(testLayer(everyKind)));
});

it.effect("an open Squire item waits for the reactor, then the sweep takes it", () => {
  let readThrough = 0;
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* updatedAt("2026-10-01 00:00:00");
    const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
    yield* deleteThread(deleted, T3);
    yield* purge(deleted.id);

    const cards = sql`SELECT id, status FROM squire_card`;
    assert.deepEqual(yield* cards, [{ id: "card:open:thread:deleted", status: "open" }]);
    const kept = yield* sql`SELECT thread_id FROM squire_event WHERE thread_id IS NOT NULL`;
    assert.deepEqual(kept, []);

    // What `onThreadDeleted` does with it once the reactor reaches the deletion.
    yield* sql`UPDATE squire_card SET status = 'outdated'`;
    yield* sql`UPDATE squire_event SET status = 'delivered'`;
    readThrough = Number.MAX_SAFE_INTEGER;
    yield* sweep;
    assert.deepEqual(yield* cards, []);
    assert.deepEqual(tablesOf(yield* placesOf("zebrafish")), PROMISED);
  }).pipe(Effect.provide(testLayer({ ...everyKind, squireReadThrough: () => readThrough })));
});

it.effect("work that is not settled stays: running jobs, routing posts, other threads' items", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* updatedAt("2026-10-01 00:00:00");
    const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
    yield* sql`UPDATE decision_jobs SET state = 'writing'`;
    yield* sql`UPDATE squire_room_post SET routing_json = ${PENDING_ROUTING_JSON}`;
    yield* sql`UPDATE squire_card SET status = 'open', target_thread_id = 'thread:other'
      WHERE id LIKE 'card:names:%'`;
    yield* insertRow("contextual_evaluations", "other", {
      fingerprint: "candidate:prep:thread:deleted2:one",
      updated_at: T2,
    });
    yield* insertRow("contextual_evaluations", "other", {
      fingerprint: "evaluation:outside",
      updated_at: "2026-11-01T05:00:00.000Z",
    });
    yield* insertRow("contextual_evaluations", "zebrafish", {
      fingerprint: "evaluation:inside",
      updated_at: T2,
    });
    yield* deleteThread(deleted, T3);
    yield* purge(deleted.id);

    assert.deepEqual(tablesOf(yield* placesOf("zebrafish")), [
      "decision_evaluations",
      "decision_evidence",
      "decision_jobs",
      "squire_action_log",
      "squire_card",
      "squire_room_post",
      "thread_decisions",
      "thread_notes",
    ]);
    assert.deepEqual(
      yield* sql`SELECT fingerprint FROM contextual_evaluations ORDER BY fingerprint`,
      [
        { fingerprint: "candidate:prep:thread:deleted2:one" },
        { fingerprint: "evaluation:outside" },
      ],
    );

    yield* sql`UPDATE decision_jobs SET state = 'canceled'`;
    yield* sql`UPDATE squire_room_post SET routing_json = '{}'`;
    yield* sql`UPDATE squire_card SET status = 'resolved'`;
    yield* sweep;
    assert.deepEqual(tablesOf(yield* placesOf("zebrafish")), PROMISED);
  }).pipe(Effect.provide(testLayer(everyKind))),
);

it.effect.each(MODES)("ingestion behind a purge still cancels the thread's jobs, $mode", (mode) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* updatedAt("2026-10-01 00:00:00");
    const deleted = yield* writeEverywhere("thread:deleted", "zebrafish");
    yield* sql`UPDATE decision_jobs SET state = 'waiting', reason = 'host-policy'`;
    yield* deleteThread(deleted, T3);
    yield* purge(deleted.id);
    const jobs = sql`SELECT state, reason, stage_json = '{}' AS cleared FROM decision_jobs`;
    assert.deepEqual(yield* jobs, [{ state: "waiting", reason: "host-policy", cleared: 0 }]);

    yield* Effect.flatMap(DecisionIngestion.DecisionIngestion, (ingestion) => ingestion.catchUp);
    assert.deepEqual(yield* jobs, [{ state: "canceled", reason: "source-changed", cleared: 0 }]);
    yield* sweep;
    const cleared = mode.erases === undefined ? 0 : 1;
    assert.deepEqual(yield* jobs, [{ state: "canceled", reason: "source-changed", cleared }]);
    assert.deepEqual(tablesOf(yield* placesOf("zebrafish")), leftBy(mode.erases));
  }).pipe(
    Effect.provide(
      DecisionIngestion.layer.pipe(
        Layer.provide(DecisionJobRepository.layer),
        Layer.provide(DecisionSettingsRepository.layer),
        Layer.provide(OrchestrationEventStore.layer),
        Layer.provideMerge(
          testLayer({ pruneCoveredEvents: true, ...(mode.erases && { erases: mode.erases }) }),
        ),
      ),
    ),
  ),
);
