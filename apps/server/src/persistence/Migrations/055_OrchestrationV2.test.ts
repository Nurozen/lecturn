import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest as migrationEntries, runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("055_OrchestrationV2", (it) => {
  it.effect("keeps released migrations contiguous", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        migrationEntries.map(([id]) => id),
        Array.from({ length: 137 }, (_, index) => index + 1),
      );
    }),
  );

  // Upstream released V2 as 55 and 56; Lecturn's ledger runs them as 70 and 71.
  it.effect("upgrades released Lecturn schema 69 through the latest migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 69 });

      const executed = yield* runMigrations();
      assert.deepStrictEqual(executed, [
        [70, "OrchestrationV2"],
        [71, "RemoveRedundantProjectionIndexes"],
        [72, "ScheduledTaskWebhooks"],
        [73, "WebhookRelayDeliveries"],
        [74, "McpAppModelContext"],
        [75, "ThreadSnapshotWindowIndexes"],
        [76, "PullRequestReviewGuides"],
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
      assert.deepStrictEqual(yield* runMigrations(), []);

      const migrations = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`
        SELECT migration_id, name
        FROM effect_sql_migrations
        WHERE migration_id >= 68
        ORDER BY migration_id
      `;
      assert.deepStrictEqual(migrations, [
        { migration_id: 68, name: "PullRequestFilesViewedCompatibility" },
        { migration_id: 69, name: "ProjectionThreadsAutoSettleDisabledAtCompatibility" },
        { migration_id: 70, name: "OrchestrationV2" },
        { migration_id: 71, name: "RemoveRedundantProjectionIndexes" },
        { migration_id: 72, name: "ScheduledTaskWebhooks" },
        { migration_id: 73, name: "WebhookRelayDeliveries" },
        { migration_id: 74, name: "McpAppModelContext" },
        { migration_id: 75, name: "ThreadSnapshotWindowIndexes" },
        { migration_id: 76, name: "PullRequestReviewGuides" },
        { migration_id: 77, name: "ThreadFailureLookupIndex" },
        { migration_id: 78, name: "DropUnusedV1Projections" },
        { migration_id: 79, name: "AppRegistrations" },
        { migration_id: 80, name: "ProjectionProjectsAppBinding" },
        { migration_id: 81, name: "CanonicalizeThreadPullRequestLinks" },
        { migration_id: 82, name: "Squire" },
        { migration_id: 83, name: "CodexUsageNativeTurnIndex" },
        { migration_id: 84, name: "RepairClientSettlementTimestamps" },
        { migration_id: 85, name: "WebhookDedupe" },
        { migration_id: 86, name: "ShellStopRequestIndex" },
        { migration_id: 87, name: "ThreadMessageSearch" },
        { migration_id: 88, name: "PeerLinks" },
        { migration_id: 89, name: "PeerLinkFence" },
        { migration_id: 90, name: "WaitingLinkRequestIndex" },
        { migration_id: 91, name: "SquireChatFirst" },
        { migration_id: 92, name: "ActiveTurnItemIndexes" },
        { migration_id: 93, name: "ExcludeAttachmentPlaceholdersFromSearch" },
        { migration_id: 94, name: "SubagentDeliveryState" },
        { migration_id: 95, name: "ProjectionProjectsPinArchive" },
        { migration_id: 96, name: "RepairBooleanSettledOverride" },
        { migration_id: 97, name: "DropOrchestrationEventCorrelationIndex" },
        { migration_id: 98, name: "DelegatedRecoveryIndexes" },
        { migration_id: 99, name: "ScheduledTaskThreadMode" },
        { migration_id: 100, name: "ProjectionMessageSearchText" },
        { migration_id: 101, name: "TurnItemConversationIndex" },
        { migration_id: 102, name: "CommandReadIndexes" },
        { migration_id: 103, name: "LastExecutedRunIndex" },
        { migration_id: 104, name: "TurnItemCounts" },
        { migration_id: 105, name: "QueuedTurnInputIndex" },
        { migration_id: 106, name: "ProjectionProjectsCustomTitle" },
        { migration_id: 107, name: "TurnItemTypeStatusIndex" },
        { migration_id: 108, name: "ShellThreadReadIndexes" },
        { migration_id: 109, name: "AuthConnectDevices" },
        { migration_id: 110, name: "AuthConnectDeniedRequests" },
        { migration_id: 111, name: "QueuedTurnInputIndexJsonValid" },
        { migration_id: 112, name: "ProviderTurnAttemptIndex" },
        { migration_id: 113, name: "TurnItemMessageOrdinalIndex" },
        { migration_id: 114, name: "TurnItemInlineWorkOutput" },
        { migration_id: 115, name: "RepairStaleTitleRegeneration" },
        { migration_id: 116, name: "IssueTrackerBindings" },
        { migration_id: 117, name: "ActiveShellIndexIndexes" },
        { migration_id: 118, name: "BackgroundRecoveryIndexes" },
        { migration_id: 119, name: "TurnStartReadIndexes" },
        { migration_id: 120, name: "DelegatedTaskReadIndexes" },
        { migration_id: 121, name: "ThreadItemCounts" },
        { migration_id: 122, name: "IssueTrackerAdditionalScopes" },
        { migration_id: 123, name: "ProjectionProjectsTrackedFolders" },
        { migration_id: 124, name: "TaskFolders" },
        { migration_id: 125, name: "WorktreePathKeyIndex" },
        { migration_id: 126, name: "DeferredSlashCommandIndex" },
        { migration_id: 127, name: "AgentFeedback" },
        { migration_id: 128, name: "IssueTrackerAccounts" },
        { migration_id: 129, name: "Workflows" },
        { migration_id: 130, name: "SupersededRunAttemptIndex" },
        { migration_id: 131, name: "LayoutCommandApprovals" },
        { migration_id: 132, name: "WorkflowSkippedRuns" },
        { migration_id: 133, name: "WorkflowRunIndexes" },
        { migration_id: 134, name: "WorkflowRunTags" },
        { migration_id: 135, name: "ForkHistoryMembership" },
        { migration_id: 136, name: "WorkflowMailSender" },
        { migration_id: 137, name: "WorkflowPools" },
      ]);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            'orchestration_v2_projection_threads',
            'orchestration_v2_projection_subagents',
            'orchestration_v2_effect_outbox',
            'orchestration_v2_turn_item_positions',
            'orchestration_v2_projection_metadata',
            'orchestration_v2_projection_provider_session_bindings',
            'orchestration_v2_thread_launch_workflows',
            'orchestration_v2_legacy_imports',
            'scheduled_tasks'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        tables.map(({ name }) => name),
        [
          "orchestration_v2_effect_outbox",
          "orchestration_v2_legacy_imports",
          "orchestration_v2_projection_metadata",
          "orchestration_v2_projection_provider_session_bindings",
          "orchestration_v2_projection_subagents",
          "orchestration_v2_projection_threads",
          "orchestration_v2_thread_launch_workflows",
          "orchestration_v2_turn_item_positions",
          "scheduled_tasks",
        ],
      );

      const eventColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_events)
      `;
      const receiptColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_command_receipts)
      `;
      const threadColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_threads)
      `;
      const subagentColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_subagents)
      `;
      assert.ok(eventColumns.some(({ name }) => name === "application_event_version"));
      assert.ok(receiptColumns.some(({ name }) => name === "command_type"));
      assert.ok(threadColumns.some(({ name }) => name === "provider_instance_id"));
      assert.ok(subagentColumns.some(({ name }) => name === "driver"));
      assert.ok(subagentColumns.some(({ name }) => name === "provider_instance_id"));

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'idx_orchestration_events_application_high_water',
            'orchestration_events_v2_created_threads_idx',
            'orchestration_v2_projection_turn_items_shell_pending_idx'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        indexes.map(({ name }) => name),
        [
          "idx_orchestration_events_application_high_water",
          "orchestration_events_v2_created_threads_idx",
          "orchestration_v2_projection_turn_items_shell_pending_idx",
        ],
      );
    }),
  );
});
