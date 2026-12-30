import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@lecturn/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@lecturn/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import UpstreamWebhookDedupe from "./Migrations/067_WebhookDedupe.ts";
import UpstreamShellStopRequestIndex from "./Migrations/068_ShellStopRequestIndex.ts";
import UpstreamThreadMessageSearch from "./Migrations/069_ThreadMessageSearch.ts";
import UpstreamPeerLinks from "./Migrations/070_PeerLinks.ts";
import UpstreamPeerLinkFence from "./Migrations/071_PeerLinkFence.ts";
import UpstreamWaitingLinkRequestIndex from "./Migrations/072_WaitingLinkRequestIndex.ts";
import UpstreamExcludeAttachmentPlaceholdersFromSearch from "./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts";
import UpstreamSubagentDeliveryState from "./Migrations/075_SubagentDeliveryState.ts";
import UpstreamProjectionProjectsPinArchive from "./Migrations/076_ProjectionProjectsPinArchive.ts";
import UpstreamRepairBooleanSettledOverride from "./Migrations/077_RepairBooleanSettledOverride.ts";
import UpstreamDropOrchestrationEventCorrelationIndex from "./Migrations/078_DropOrchestrationEventCorrelationIndex.ts";
import UpstreamDelegatedRecoveryIndexes from "./Migrations/079_DelegatedRecoveryIndexes.ts";
import UpstreamScheduledTaskThreadMode from "./Migrations/080_ScheduledTaskThreadMode.ts";
import UpstreamProjectionMessageSearchText from "./Migrations/081_ProjectionMessageSearchText.ts";
import UpstreamTurnItemConversationIndex from "./Migrations/082_TurnItemConversationIndex.ts";
import UpstreamCommandReadIndexes from "./Migrations/083_CommandReadIndexes.ts";
import UpstreamLastExecutedRunIndex from "./Migrations/084_LastExecutedRunIndex.ts";
import UpstreamTurnItemCounts from "./Migrations/085_TurnItemCounts.ts";
import UpstreamQueuedTurnInputIndex from "./Migrations/086_QueuedTurnInputIndex.ts";
import UpstreamProjectionProjectsCustomTitle from "./Migrations/087_ProjectionProjectsCustomTitle.ts";
import UpstreamTurnItemTypeStatusIndex from "./Migrations/088_TurnItemTypeStatusIndex.ts";
import UpstreamShellThreadReadIndexes from "./Migrations/089_ShellThreadReadIndexes.ts";
import UpstreamAuthConnectDevices from "./Migrations/090_AuthConnectDevices.ts";
import UpstreamAuthConnectDeniedRequests from "./Migrations/091_AuthConnectDeniedRequests.ts";
import UpstreamQueuedTurnInputIndexJsonValid from "./Migrations/092_QueuedTurnInputIndexJsonValid.ts";
import UpstreamProviderTurnAttemptIndex from "./Migrations/093_ProviderTurnAttemptIndex.ts";
import UpstreamTurnItemMessageOrdinalIndex from "./Migrations/094_TurnItemMessageOrdinalIndex.ts";
import UpstreamTurnItemInlineWorkOutput from "./Migrations/095_TurnItemInlineWorkOutput.ts";
import UpstreamRepairStaleTitleRegeneration from "./Migrations/096_RepairStaleTitleRegeneration.ts";
import UpstreamIssueTrackerBindings from "./Migrations/097_IssueTrackerBindings.ts";
import UpstreamActiveShellIndexIndexes from "./Migrations/098_ActiveShellIndexIndexes.ts";
import UpstreamBackgroundRecoveryIndexes from "./Migrations/099_BackgroundRecoveryIndexes.ts";
import UpstreamTurnStartReadIndexes from "./Migrations/100_TurnStartReadIndexes.ts";
import UpstreamDelegatedTaskReadIndexes from "./Migrations/101_DelegatedTaskReadIndexes.ts";
import UpstreamThreadItemCounts from "./Migrations/102_ThreadItemCounts.ts";
import UpstreamIssueTrackerAdditionalScopes from "./Migrations/103_IssueTrackerAdditionalScopes.ts";
import UpstreamProjectionProjectsTrackedFolders from "./Migrations/104_ProjectionProjectsTrackedFolders.ts";
import UpstreamTaskFolders from "./Migrations/105_TaskFolders.ts";
import UpstreamWorktreePathKeyIndex from "./Migrations/106_WorktreePathKeyIndex.ts";
import UpstreamDeferredSlashCommandIndex from "./Migrations/107_DeferredSlashCommandIndex.ts";
import UpstreamAgentFeedback from "./Migrations/108_AgentFeedback.ts";
import UpstreamIssueTrackerAccounts from "./Migrations/109_IssueTrackerAccounts.ts";
import UpstreamWorkflows from "./Migrations/110_Workflows.ts";
import UpstreamSupersededRunAttemptIndex from "./Migrations/111_SupersededRunAttemptIndex.ts";
import UpstreamLayoutCommandApprovals from "./Migrations/112_LayoutCommandApprovals.ts";
import UpstreamWorkflowSkippedRuns from "./Migrations/113_WorkflowSkippedRuns.ts";
import UpstreamWorkflowRunIndexes from "./Migrations/114_WorkflowRunIndexes.ts";
import UpstreamWorkflowRunTags from "./Migrations/115_WorkflowRunTags.ts";
import UpstreamForkHistoryMembership from "./Migrations/116_ForkHistoryMembership.ts";
import UpstreamWorkflowMailSender from "./Migrations/117_WorkflowMailSender.ts";
import UpstreamWorkflowPools from "./Migrations/118_WorkflowPools.ts";
import Squire from "./Migrations/082_Squire.ts";

// Lecturn's ledger runs upstream's V2 migrations (published from 55) from 70.
const FIRST_V2_ID = 70;
const LAST_PRE_V2_ID = FIRST_V2_ID - 1;
const v2Migrations = migrationManifest.filter(([id]) => id >= FIRST_V2_ID);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const squireTableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'squire%'
  `;
  return rows.length;
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

const insertSearchMessage = (messageId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      )
      VALUES (
        ${messageId}, 'thread-1', NULL, NULL, 'user', 0,
        '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z',
        ${JSON.stringify({ text: "needle", createdBy: "user" })}
      )
    `;
  });

const insertScheduledTask = (taskId: string, threadId: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
      project_id, thread_id, workspace_strategy_json, model_selection_json, runtime_mode,
      interaction_mode, created_by, creation_source, created_at, updated_at, last_run_status,
      run_count)
      VALUES (${taskId}, 'Task', 'Prompt', 1, '{}', 'project-1', ${threadId}, '{}', '{}',
      'full-access', 'default', 'user', 'user', 'now', 'now', 'idle', 0)`;
  });

const searchedMessageIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly messageId: string }>`
    SELECT messages.message_id AS "messageId"
    FROM orchestration_v2_message_search AS search
    INNER JOIN orchestration_v2_projection_messages AS messages
      ON messages.rowid = search.rowid
    WHERE orchestration_v2_message_search MATCH '"needle"'
    ORDER BY messages.message_id
  `;
  return rows.map((row) => row.messageId);
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: LAST_PRE_V2_ID });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${FIRST_V2_ID}, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: LAST_PRE_V2_ID }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        `${FIRST_V2_ID}_OrchestrationV2 (recorded: FutureMainMigration)`,
      );
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: LAST_PRE_V2_ID });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      // 79 and 80 run on their own instead (Migrations.divergentLedger.test.ts).
      for (const [id, name] of v2Migrations.filter(([id]) => id < 79)) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "upgrades a database at exactly the last pre-V2 id, then rechecks it without a write lock",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: LAST_PRE_V2_ID });
        const current = yield* Ref.make<Progress | null>(null);
        const steps: Array<Progress | null> = [];
        const loggedSteps: Array<Progress | null> = [];
        let output = "";
        const pretty = Logger.consolePretty({ mode: "tty", colors: false });
        const logger = Logger.make((options) => {
          pretty.log(options);
          if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
            steps.push(Ref.getUnsafe(current));
            loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
          }
        });
        assert.deepStrictEqual(
          yield* runMigrations().pipe(
            Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
            Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
            Effect.provideService(Console.Console, {
              ...globalThis.console,
              log: (...args) => {
                output += `${NodeUtil.format(...args)}\n`;
              },
            }),
          ),
          v2Migrations,
        );
        assert.deepStrictEqual(
          steps,
          v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
        );
        assert.deepStrictEqual(loggedSteps, steps);
        assert.isNull(yield* Ref.get(current));
        assert.deepStrictEqual(
          yield* runMigrations().pipe(
            Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          ),
          [],
        );
        assert.isNull(yield* Ref.get(current));
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.isAbove(yield* v2TableCount, 0);

        // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(yield* history, migrationManifest);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: LAST_PRE_V2_ID });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, LAST_PRE_V2_ID])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: LAST_PRE_V2_ID });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), v2Migrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: FIRST_V2_ID });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${FIRST_V2_ID + 1}, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: FIRST_V2_ID }), []);
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: FIRST_V2_ID + 1 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        `${FIRST_V2_ID + 1}_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)`,
      );
      assert.notInclude(String(exit), `${FIRST_V2_ID + 2}_ScheduledTaskWebhooks`);
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 100 });
      yield* sql`CREATE INDEX auth_connect_devices ON auth_sessions(session_id)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 108),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Upstream's 70 to 72.
      yield* runMigrations({ toMigrationInclusive: 90 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 88 AND 90`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 88),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the failure lookup index a database created under upstream's id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 76 });
      // Upstream published this index as migration 62.
      yield* sql`
        CREATE INDEX orchestration_v2_projection_turn_items_failed_error_idx
        ON orchestration_v2_projection_turn_items(
          thread_id, run_id, node_id, updated_at DESC, ordinal DESC, turn_item_id DESC
        )
        WHERE type = 'error' AND status = 'failed'
      `;

      assert.deepStrictEqual(yield* runMigrations(), [
        [77, "ThreadFailureLookupIndex"],
        [78, "DropUnusedV1Projections"],
        [79, "AppRegistrations"],
        [80, "ProjectionProjectsAppBinding"],
        [81, "CanonicalizeThreadPullRequestLinks"],
        [82, "Squire"],
        [83, "CodexUsageNativeTurnIndex"],
        [84, "RepairClientSettlementTimestamps"],
        [85, "WebhookDedupe"],
        [86, "ShellStopRequestIndex"],
        [87, "ThreadMessageSearch"],
        [88, "PeerLinks"],
        [89, "PeerLinkFence"],
        [90, "WaitingLinkRequestIndex"],
        [91, "SquireChatFirst"],
        [92, "ActiveTurnItemIndexes"],
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the webhook dedupe schema a database created under upstream's id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 84 });
      // Upstream published this schema as migration 67.
      yield* UpstreamWebhookDedupe;
      yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
        project_id, workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count)
        VALUES ('task-1', 'Task', 'Prompt', 1, '{}', 'project-1', '{}', '{}', 'full-access',
        'default', 'user', 'user', 'now', 'now', 'idle', 0)`;
      yield* sql`INSERT INTO scheduled_task_webhook_pending
        (delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json)
        VALUES ('delivery-1', 'task-1', 'key', 1, '{}', '{}', '[]')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [85, "WebhookDedupe"],
        [86, "ShellStopRequestIndex"],
        [87, "ThreadMessageSearch"],
        [88, "PeerLinks"],
        [89, "PeerLinkFence"],
        [90, "WaitingLinkRequestIndex"],
        [91, "SquireChatFirst"],
        [92, "ActiveTurnItemIndexes"],
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT delivery_id FROM scheduled_task_webhook_pending`, [
        { delivery_id: "delivery-1" },
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("builds message search from the history of a released database at 85", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 85 });
      yield* insertSearchMessage("before-upgrade");

      assert.deepStrictEqual(yield* runMigrations(), [
        [86, "ShellStopRequestIndex"],
        [87, "ThreadMessageSearch"],
        [88, "PeerLinks"],
        [89, "PeerLinkFence"],
        [90, "WaitingLinkRequestIndex"],
        [91, "SquireChatFirst"],
        [92, "ActiveTurnItemIndexes"],
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      yield* insertSearchMessage("after-upgrade");

      assert.deepStrictEqual(yield* searchedMessageIds, ["after-upgrade", "before-upgrade"]);
      assert.deepStrictEqual(
        yield* sql`
          SELECT name FROM sqlite_master
          WHERE name = 'orchestration_v2_projection_turn_items_stop_request_idx'
        `,
        [{ name: "orchestration_v2_projection_turn_items_stop_request_idx" }],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the stop index and message search a database built under upstream's ids", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 85 });
      // Upstream published these as migrations 68 and 69.
      yield* UpstreamShellStopRequestIndex;
      yield* UpstreamThreadMessageSearch;
      yield* insertSearchMessage("under-upstream-id");

      assert.deepStrictEqual(yield* runMigrations(), [
        [86, "ShellStopRequestIndex"],
        [87, "ThreadMessageSearch"],
        [88, "PeerLinks"],
        [89, "PeerLinkFence"],
        [90, "WaitingLinkRequestIndex"],
        [91, "SquireChatFirst"],
        [92, "ActiveTurnItemIndexes"],
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);

      assert.deepStrictEqual(yield* searchedMessageIds, ["under-upstream-id"]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the peer link schema a database built under upstream's ids", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 87 });
      // Upstream published these as migrations 70 to 72.
      yield* UpstreamPeerLinks;
      yield* UpstreamPeerLinkFence;
      yield* UpstreamWaitingLinkRequestIndex;

      assert.deepStrictEqual(yield* runMigrations(), [
        [88, "PeerLinks"],
        [89, "PeerLinkFence"],
        [90, "WaitingLinkRequestIndex"],
        [91, "SquireChatFirst"],
        [92, "ActiveTurnItemIndexes"],
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the subagent delivery schema a database built under upstream's ids", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 92 });
      // Upstream published these as migrations 74 and 75.
      yield* UpstreamExcludeAttachmentPlaceholdersFromSearch;
      yield* UpstreamSubagentDeliveryState;

      assert.deepStrictEqual(yield* runMigrations(), [
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the project pin and archive columns a database built under upstream's id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 94 });
      // Upstream published this as migration 76.
      yield* UpstreamProjectionProjectsPinArchive;

      assert.deepStrictEqual(yield* runMigrations(), [
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
      assert.deepStrictEqual(
        columns.map((column) => column.name).filter((name) => /^(pinned|archived)_at$/.test(name)),
        ["pinned_at", "archived_at"],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("runs the settled override repair again on a database built under upstream's id", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 95 });
      // Upstream published this as migration 77.
      yield* UpstreamRepairBooleanSettledOverride;

      assert.deepStrictEqual(yield* runMigrations(), [
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("runs upstream 78 and 79 on a released database at 96", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 96 });
      const indexNames = sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (
          'idx_orch_events_correlation_id',
          'orchestration_v2_projection_threads_subagent_result_idx',
          'orchestration_v2_projection_runs_delegated_delivery_idx'
        ) ORDER BY name
      `;
      assert.deepStrictEqual(
        (yield* indexNames).map((row) => row.name),
        ["idx_orch_events_correlation_id"],
      );

      assert.deepStrictEqual(yield* runMigrations(), [
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(
        (yield* indexNames).map((row) => row.name),
        [
          "orchestration_v2_projection_runs_delegated_delivery_idx",
          "orchestration_v2_projection_threads_subagent_result_idx",
        ],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the delegated recovery indexes a database built under upstream's ids", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 96 });
      // Upstream published these as migrations 78 and 79.
      yield* UpstreamDropOrchestrationEventCorrelationIndex;
      yield* UpstreamDelegatedRecoveryIndexes;

      assert.deepStrictEqual(yield* runMigrations(), [
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("runs upstream 80 on a released database at 98 and backfills thread mode", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 98 });
      yield* insertScheduledTask("task-new", null);
      yield* insertScheduledTask("task-continue", "thread-1");

      assert.deepStrictEqual(yield* runMigrations(), [
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT task_id, thread_mode FROM scheduled_tasks ORDER BY task_id`,
        [
          { task_id: "task-continue", thread_mode: "continue" },
          { task_id: "task-new", thread_mode: "new_thread" },
        ],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the thread mode column a database built under upstream's id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 98 });
      // Upstream published this as migration 80.
      yield* UpstreamScheduledTaskThreadMode;
      yield* insertScheduledTask("task-1", "thread-1");
      yield* sql`UPDATE scheduled_tasks SET thread_mode = 'fresh_session'`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT thread_mode FROM scheduled_tasks`, [
        { thread_mode: "fresh_session" },
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "keeps the readable search text and item counts a database built under upstream's ids",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 99 });
        yield* insertSearchMessage("under-upstream-id");
        // Upstream published these as migrations 81 to 85.
        yield* UpstreamProjectionMessageSearchText;
        yield* UpstreamTurnItemConversationIndex;
        yield* UpstreamCommandReadIndexes;
        yield* UpstreamLastExecutedRunIndex;
        yield* UpstreamTurnItemCounts;
        yield* sql`UPDATE orchestration_v2_projection_messages SET search_text = 'readable needle'`;
        yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES ('item-1', 'thread-1', 'run-1', 1, 'assistant_message', 'completed', 'now', '{}')
      `;

        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id >= 100),
        );
        assert.deepStrictEqual(
          yield* sql`SELECT search_text FROM orchestration_v2_projection_messages`,
          [{ search_text: "readable needle" }],
        );
        assert.deepStrictEqual(yield* searchedMessageIds, ["under-upstream-id"]);
        assert.deepStrictEqual(
          yield* sql`SELECT run_key, item_count FROM orchestration_v2_projection_turn_item_counts`,
          [{ run_key: "run-1", item_count: 1 }],
        );
        assert.deepStrictEqual(yield* history, migrationManifest);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the schema and renamed projects a database built under upstream's ids", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 104 });
      // Upstream published these as migrations 86 to 91.
      yield* UpstreamQueuedTurnInputIndex;
      yield* UpstreamProjectionProjectsCustomTitle;
      yield* UpstreamTurnItemTypeStatusIndex;
      yield* UpstreamShellThreadReadIndexes;
      yield* UpstreamAuthConnectDevices;
      yield* UpstreamAuthConnectDeniedRequests;
      yield* sql`
        INSERT INTO projection_projects
          (project_id, title, has_custom_title, workspace_root, scripts_json, created_at, updated_at)
        VALUES ('project-1', 'Renamed', 1, '/tmp/project-1', '[]', 'now', 'now')
      `;
      yield* sql`
        INSERT INTO auth_connect_devices (proof_key_thumbprint, approved_at) VALUES ('key-1', 'now')
      `;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 105),
      );
      assert.deepStrictEqual(yield* sql`SELECT title, has_custom_title FROM projection_projects`, [
        { title: "Renamed", has_custom_title: 1 },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT proof_key_thumbprint FROM auth_connect_devices`, [
        { proof_key_thumbprint: "key-1" },
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps issue bindings a database built under upstream's ids, and flags old cards", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 110 });
      // Upstream published these as migrations 92 to 98.
      yield* UpstreamQueuedTurnInputIndexJsonValid;
      yield* UpstreamProviderTurnAttemptIndex;
      yield* UpstreamTurnItemMessageOrdinalIndex;
      yield* UpstreamTurnItemInlineWorkOutput;
      yield* UpstreamRepairStaleTitleRegeneration;
      yield* UpstreamIssueTrackerBindings;
      yield* UpstreamActiveShellIndexIndexes;
      yield* sql`INSERT INTO issue_tracker_bindings VALUES ('project-1', 'linear', 'ENG', 'now')`;
      // Upstream's own column defaults to 0 for a card saved under Lecturn's key.
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES ('card-1', 'thread-1', 'run-1', 1, 'dynamic_tool', 'completed', 'now',
          ${JSON.stringify({ output: { lecturnMcpApp: {} } })})
      `;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 111),
      );
      assert.deepStrictEqual(yield* sql`SELECT project_id, scope FROM issue_tracker_bindings`, [
        { project_id: "project-1", scope: "ENG" },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT inline_work_output FROM orchestration_v2_projection_turn_items`,
        [{ inline_work_output: 1 }],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the counts, workflows and forks a database built under upstream's ids", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 117 });
      // Upstream published these as migrations 99 to 118.
      yield* UpstreamBackgroundRecoveryIndexes;
      yield* UpstreamTurnStartReadIndexes;
      yield* UpstreamDelegatedTaskReadIndexes;
      yield* UpstreamThreadItemCounts;
      yield* UpstreamIssueTrackerAdditionalScopes;
      yield* UpstreamProjectionProjectsTrackedFolders;
      yield* UpstreamTaskFolders;
      yield* UpstreamWorktreePathKeyIndex;
      yield* UpstreamDeferredSlashCommandIndex;
      yield* UpstreamAgentFeedback;
      yield* UpstreamIssueTrackerAccounts;
      yield* UpstreamWorkflows;
      yield* UpstreamSupersededRunAttemptIndex;
      yield* UpstreamLayoutCommandApprovals;
      yield* UpstreamWorkflowSkippedRuns;
      yield* UpstreamWorkflowRunIndexes;
      yield* UpstreamWorkflowRunTags;
      yield* UpstreamForkHistoryMembership;
      yield* UpstreamWorkflowMailSender;
      yield* UpstreamWorkflowPools;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES ('item-1', 'thread-1', NULL, 1, 'user_message', 'completed', 'now', '{}')
      `;
      yield* sql`
        INSERT INTO issue_tracker_bindings
          (project_id, tracker, scope, updated_at, additional_scopes, account_id)
        VALUES ('project-1', 'linear', 'ENG', 'now', '["OPS"]', 'account-1')
      `;
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at,
          updated_at, tags_json
        )
        VALUES ('run-1', 'nightly', 1, 'tag', 'key', 'Nightly', 'running', 'now', 'now', '["a"]')
      `;
      yield* sql`
        INSERT INTO workflow_mail (signal_id, address, value_json, expires_at, sender_json)
        VALUES ('signal-1', 'run:run-1:wait', '1', 'later', '{"kind":"user"}')
      `;
      yield* sql`
        INSERT INTO workflow_pool_places (pool, size, run_id, name, state)
        VALUES ('pool-1', 1, 'run-1', 'place', 'held')
      `;
      yield* sql`
        INSERT INTO agent_feedback
          (id, created_at, kind, subject, expected, actual, workaround, source)
        VALUES ('feedback-1', 'now', 'bug', 's', 'e', 'a', 'w', 'agent')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json, fork_run_ids_json
        )
        VALUES ('fork-1', 'project-1', 'Fork', 'codex', 'full-access', 'default', 'now', 'now',
          '{}', '["run-1"]')
      `;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 118),
      );
      assert.deepStrictEqual(
        yield* sql`SELECT thread_id, item_count FROM orchestration_v2_projection_thread_item_counts`,
        [{ thread_id: "thread-1", item_count: 1 }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT additional_scopes, account_id FROM issue_tracker_bindings`,
        [{ additional_scopes: '["OPS"]', account_id: "account-1" }],
      );
      assert.deepStrictEqual(yield* sql`SELECT tags_json FROM workflow_runs`, [
        { tags_json: '["a"]' },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT sender_json FROM workflow_mail`, [
        { sender_json: '{"kind":"user"}' },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT state FROM workflow_pool_places`, [
        { state: "held" },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT id FROM agent_feedback`, [{ id: "feedback-1" }]);
      assert.deepStrictEqual(
        yield* sql`SELECT fork_run_ids_json FROM orchestration_v2_projection_threads`,
        [{ fork_run_ids_json: '["run-1"]' }],
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("runs the Squire migration again without touching its rows", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`INSERT INTO squire_event (squire_id, kind, state_key, status, not_before, created_at)
        VALUES ('squire-1', 'message', 'key-1', 'pending', 'now', 'now')`;
      yield* sql`UPDATE squire_reactor_cursor SET sequence = 7, enabled = 1`;

      yield* Squire;

      assert.deepStrictEqual(yield* sql`SELECT state_key FROM squire_event`, [
        { state_key: "key-1" },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT id, sequence, enabled FROM squire_reactor_cursor`, [
        { id: 1, sequence: 7, enabled: 1 },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the Squire schema when another build recorded a different migration at 82", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (82, 'UpstreamNext')`;

      assert.deepStrictEqual(yield* runMigrations(), [
        [83, "CodexUsageNativeTurnIndex"],
        [84, "RepairClientSettlementTimestamps"],
        [85, "WebhookDedupe"],
        [86, "ShellStopRequestIndex"],
        [87, "ThreadMessageSearch"],
        [88, "PeerLinks"],
        [89, "PeerLinkFence"],
        [90, "WaitingLinkRequestIndex"],
        [91, "SquireChatFirst"],
        [92, "ActiveTurnItemIndexes"],
        [93, "ExcludeAttachmentPlaceholdersFromSearch"],
        [94, "SubagentDeliveryState"],
        [95, "ProjectionProjectsPinArchive"],
        [96, "RepairBooleanSettledOverride"],
        [97, "DropOrchestrationEventCorrelationIndex"],
        [98, "DelegatedRecoveryIndexes"],
        [99, "ScheduledTaskThreadMode"],
        [100, "ProjectionMessageSearchText"],
        [101, "TurnItemConversationIndex"],
        [102, "CommandReadIndexes"],
        [103, "LastExecutedRunIndex"],
        [104, "TurnItemCounts"],
        [105, "QueuedTurnInputIndex"],
        [106, "ProjectionProjectsCustomTitle"],
        [107, "TurnItemTypeStatusIndex"],
        [108, "ShellThreadReadIndexes"],
        [109, "AuthConnectDevices"],
        [110, "AuthConnectDeniedRequests"],
        [111, "QueuedTurnInputIndexJsonValid"],
        [112, "ProviderTurnAttemptIndex"],
        [113, "TurnItemMessageOrdinalIndex"],
        [114, "TurnItemInlineWorkOutput"],
        [115, "RepairStaleTitleRegeneration"],
        [116, "IssueTrackerBindings"],
        [117, "ActiveShellIndexIndexes"],
        [118, "BackgroundRecoveryIndexes"],
        [119, "TurnStartReadIndexes"],
        [120, "DelegatedTaskReadIndexes"],
        [121, "ThreadItemCounts"],
        [122, "IssueTrackerAdditionalScopes"],
        [123, "ProjectionProjectsTrackedFolders"],
        [124, "TaskFolders"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
        [82, "Squire"],
      ]);
      assert.equal(yield* squireTableCount, 13);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM effect_sql_migrations WHERE migration_id = 82`,
        [{ name: "UpstreamNext" }],
      );
      // Every later start repairs again, which the idempotent SQL makes a no-op.
      assert.deepStrictEqual(yield* runMigrations(), [[82, "Squire"]]);
      assert.equal(yield* squireTableCount, 13);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [match[2]!] : [];
    });
    // Lecturn remaps upstream ids, so files register by name. Upstream's 48 to 54 run
    // inside the compatibility migrations 64 to 69 and the V2 preview reconcile.
    const reachedThroughCompatibility = new Set([
      "ProjectionThreadBranchPullRequest",
      "ProjectionThreadsActiveOrderKey",
      "ProjectionThreadPullRequests",
      "ProjectionThreadMessageContext",
      "ProjectionThreadTitleState",
      "PullRequestFilesViewed",
      "ProjectionThreadsAutoSettleDisabledAt",
    ]);
    const registered = new Set<string>(migrationManifest.map(([, name]) => name));
    assert.deepStrictEqual(
      files.filter((name) => !registered.has(name) && !reachedThroughCompatibility.has(name)),
      [],
    );
    assert.deepStrictEqual(
      [...registered].filter((name) => !files.includes(name)),
      [],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
