import Migration0069 from "./Migrations/069_ProjectionThreadsAutoSettleDisabledAtCompatibility.ts";
import Migration0068 from "./Migrations/068_PullRequestFilesViewedCompatibility.ts";
import Migration0067 from "./Migrations/067_MessageContextTitleStateCompatibility.ts";
import Migration0066 from "./Migrations/066_ProjectionThreadPullRequestsCompatibility.ts";
import Migration0065 from "./Migrations/065_ProjectionThreadsActiveOrderCompatibility.ts";
import Migration0064 from "./Migrations/064_ProjectionThreadMigrationCompatibility.ts";
import Migration0063 from "./Migrations/063_ContextualDisplaySummaries.ts";
import Migration0062 from "./Migrations/062_ContextualInvalidations.ts";
import Migration0061 from "./Migrations/061_ContextualObservations.ts";
import Migration0060 from "./Migrations/060_DecisionRelations.ts";
import Migration0055 from "./Migrations/055_ThreadDecisions.ts";
import Migration0056 from "./Migrations/056_DecisionScanBacklog.ts";
import Migration0057 from "./Migrations/057_DecisionScanPreparation.ts";
import Migration0058 from "./Migrations/058_DecisionEvaluationReuse.ts";
import Migration0059 from "./Migrations/059_Contextual.ts";
import Migration0054 from "./Migrations/054_ThreadNotes.ts";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@lecturn/shared/databaseMigrationLog";
import { reconcileV2PreviewMigration } from "./reconcileV2PreviewMigration.ts";

import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProjectionThreadsArchivedAt.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAtIndex.ts";
import Migration0019 from "./Migrations/019_ProjectionSnapshotLookupIndexes.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0034 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
import Migration0035 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
import Migration0036 from "./Migrations/036_ProjectionThreadsPinned.ts";
import Migration0037 from "./Migrations/037_ProjectionTurnsKeysetIndex.ts";
import Migration0038 from "./Migrations/038_ProjectionThreadsPinOrderKey.ts";
import Migration0039 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
import Migration0040 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
import Migration0041 from "./Migrations/041_AuthSessionClientConnection.ts";
import Migration0042 from "./Migrations/042_ProjectionThreadLinkedPullRequest.ts";
import Migration0043 from "./Migrations/043_ProjectionThreadsUnsettledAt.ts";
import Migration0044 from "./Migrations/044_ClearAutomaticProjectModelDefaults.ts";
import Migration0045 from "./Migrations/045_ProjectionProjectsAutoPull.ts";
import Migration0046 from "./Migrations/046_RepairAutomaticSettlementTimestamps.ts";
import Migration0047 from "./Migrations/047_ProjectionProjectIcon.ts";
import Migration0048 from "./Migrations/048_ProjectionThreadForkLineage.ts";
import Migration0049 from "./Migrations/049_StaveProjectLifecycle.ts";
import Migration0050 from "./Migrations/050_StaveLifecycleRecovery.ts";
import Migration0051 from "./Migrations/051_SagaWorkbench.ts";
import Migration0052 from "./Migrations/052_PullRequestWatches.ts";
import Migration0053 from "./Migrations/053_ProjectionThreadImportOrigin.ts";
// Upstream published these as 55 and 56; Lecturn's ledger already used those ids
// (ThreadDecisions, DecisionScanBacklog), so they run here as 70 and 71.
import Migration0070 from "./Migrations/055_OrchestrationV2.ts";
import Migration0071 from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
// Upstream published these as 57 and 58, which Lecturn's ledger already used
// (DecisionScanPreparation, DecisionEvaluationReuse), so they run here as 72 and 73.
import Migration0072 from "./Migrations/057_ScheduledTaskWebhooks.ts";
import Migration0073 from "./Migrations/058_WebhookRelayDeliveries.ts";
// Upstream published these as 59 and 60, which Lecturn's ledger already used
// (Contextual, DecisionRelations), so they run here as 74 and 75.
import Migration0074 from "./Migrations/059_McpAppModelContext.ts";
import Migration0075 from "./Migrations/060_ThreadSnapshotWindowIndexes.ts";
// Upstream published this as 61, which Lecturn's ledger already used
// (ContextualObservations), so it runs here as 76.
import Migration0076 from "./Migrations/061_PullRequestReviewGuides.ts";
// Upstream published this as 62, which Lecturn's ledger already used
// (ContextualInvalidations), so it runs here as 77.
import Migration0077 from "./Migrations/062_ThreadFailureLookupIndex.ts";
// Upstream published this as 63, which Lecturn's ledger already used
// (ContextualDisplaySummaries), so it runs here as 78.
import Migration0078 from "./Migrations/063_DropUnusedV1Projections.ts";
import Migration0079 from "./Migrations/079_AppRegistrations.ts";
import Migration0080 from "./Migrations/080_ProjectionProjectsAppBinding.ts";
// Upstream published this as 64, which Lecturn's ledger already used
// (ProjectionThreadMigrationCompatibility), so it runs here as 81, after
// Lecturn's own 79 and 80.
import Migration0081 from "./Migrations/064_CanonicalizeThreadPullRequestLinks.ts";
import Migration0082 from "./Migrations/082_Squire.ts";
// Upstream published these as 65 and 66, which Lecturn's ledger already used
// (ProjectionThreadsActiveOrderCompatibility, ProjectionThreadPullRequestsCompatibility),
// so they run here as 83 and 84, after Squire.
import Migration0083 from "./Migrations/065_CodexUsageNativeTurnIndex.ts";
import Migration0084 from "./Migrations/066_RepairClientSettlementTimestamps.ts";
// Upstream published this as 67, which Lecturn's ledger already used
// (MessageContextTitleStateCompatibility), so it runs here as 85.
import Migration0085 from "./Migrations/067_WebhookDedupe.ts";
// Upstream published these as 68 and 69, which Lecturn's ledger already used
// (PullRequestFilesViewedCompatibility, ProjectionThreadsAutoSettleDisabledAtCompatibility),
// so they run here as 86 and 87.
import Migration0086 from "./Migrations/068_ShellStopRequestIndex.ts";
import Migration0087 from "./Migrations/069_ThreadMessageSearch.ts";
// Upstream published these as 70 to 72, which Lecturn's ledger already used
// (OrchestrationV2 through ScheduledTaskWebhooks), so they run here as 88 to 90.
import Migration0088 from "./Migrations/070_PeerLinks.ts";
import Migration0089 from "./Migrations/071_PeerLinkFence.ts";
import Migration0090 from "./Migrations/072_WaitingLinkRequestIndex.ts";
import Migration0091 from "./Migrations/091_SquireChatFirst.ts";
// Upstream published this as 73, which Lecturn's ledger already used
// (WebhookRelayDeliveries), so it runs here as 92.
import Migration0092 from "./Migrations/073_ActiveTurnItemIndexes.ts";
// Upstream published these as 74 and 75, which Lecturn's ledger already used
// (McpAppModelContext, ThreadSnapshotWindowIndexes), so they run here as 93 and 94.
import Migration0093 from "./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts";
import Migration0094 from "./Migrations/075_SubagentDeliveryState.ts";
// Upstream published this as 76, which Lecturn's ledger already used
// (PullRequestReviewGuides), so it runs here as 95.
import Migration0095 from "./Migrations/076_ProjectionProjectsPinArchive.ts";
// Upstream published this as 77, which Lecturn's ledger already used
// (ThreadFailureLookupIndex), so it runs here as 96.
import Migration0096 from "./Migrations/077_RepairBooleanSettledOverride.ts";
// Upstream published these as 78 and 79, which Lecturn's ledger already used
// (DropUnusedV1Projections, AppRegistrations), so they run here as 97 and 98.
import Migration0097 from "./Migrations/078_DropOrchestrationEventCorrelationIndex.ts";
import Migration0098 from "./Migrations/079_DelegatedRecoveryIndexes.ts";
// Upstream published this as 80, which Lecturn's ledger already used
// (ProjectionProjectsAppBinding), so it runs here as 99.
import Migration0099 from "./Migrations/080_ScheduledTaskThreadMode.ts";
// Upstream published these as 81 to 85, which Lecturn's ledger already used
// (CanonicalizeThreadPullRequestLinks through WebhookDedupe), so they run here as 100 to 104.
import Migration0100 from "./Migrations/081_ProjectionMessageSearchText.ts";
import Migration0101 from "./Migrations/082_TurnItemConversationIndex.ts";
import Migration0102 from "./Migrations/083_CommandReadIndexes.ts";
import Migration0103 from "./Migrations/084_LastExecutedRunIndex.ts";
import Migration0104 from "./Migrations/085_TurnItemCounts.ts";
// Upstream published these as 86 to 91, which Lecturn's ledger already used
// (ShellStopRequestIndex through SquireChatFirst), so they run here as 105 to 110.
import Migration0105 from "./Migrations/086_QueuedTurnInputIndex.ts";
import Migration0106 from "./Migrations/087_ProjectionProjectsCustomTitle.ts";
import Migration0107 from "./Migrations/088_TurnItemTypeStatusIndex.ts";
import Migration0108 from "./Migrations/089_ShellThreadReadIndexes.ts";
import Migration0109 from "./Migrations/090_AuthConnectDevices.ts";
import Migration0110 from "./Migrations/091_AuthConnectDeniedRequests.ts";
// Upstream published these as 92 to 98, which Lecturn's ledger already used
// (ActiveTurnItemIndexes through DelegatedRecoveryIndexes), so they run here as 111 to 117.
import Migration0111 from "./Migrations/092_QueuedTurnInputIndexJsonValid.ts";
import Migration0112 from "./Migrations/093_ProviderTurnAttemptIndex.ts";
import Migration0113 from "./Migrations/094_TurnItemMessageOrdinalIndex.ts";
import Migration0114 from "./Migrations/095_TurnItemInlineWorkOutput.ts";
import Migration0115 from "./Migrations/096_RepairStaleTitleRegeneration.ts";
import Migration0116 from "./Migrations/097_IssueTrackerBindings.ts";
import Migration0117 from "./Migrations/098_ActiveShellIndexIndexes.ts";
// Upstream published these as 99 to 118; Lecturn's ledger already used ids up to 117,
// so they run here as 118 to 137.
import Migration0118 from "./Migrations/099_BackgroundRecoveryIndexes.ts";
import Migration0119 from "./Migrations/100_TurnStartReadIndexes.ts";
import Migration0120 from "./Migrations/101_DelegatedTaskReadIndexes.ts";
import Migration0121 from "./Migrations/102_ThreadItemCounts.ts";
import Migration0122 from "./Migrations/103_IssueTrackerAdditionalScopes.ts";
import Migration0123 from "./Migrations/104_ProjectionProjectsTrackedFolders.ts";
import Migration0124 from "./Migrations/105_TaskFolders.ts";
import Migration0125 from "./Migrations/106_WorktreePathKeyIndex.ts";
import Migration0126 from "./Migrations/107_DeferredSlashCommandIndex.ts";
import Migration0127 from "./Migrations/108_AgentFeedback.ts";
import Migration0128 from "./Migrations/109_IssueTrackerAccounts.ts";
import Migration0129 from "./Migrations/110_Workflows.ts";
import Migration0130 from "./Migrations/111_SupersededRunAttemptIndex.ts";
import Migration0131 from "./Migrations/112_LayoutCommandApprovals.ts";
import Migration0132 from "./Migrations/113_WorkflowSkippedRuns.ts";
import Migration0133 from "./Migrations/114_WorkflowRunIndexes.ts";
import Migration0134 from "./Migrations/115_WorkflowRunTags.ts";
import Migration0135 from "./Migrations/116_ForkHistoryMembership.ts";
import Migration0136 from "./Migrations/117_WorkflowMailSender.ts";
import Migration0137 from "./Migrations/118_WorkflowPools.ts";

// Upstream published a different migration 49. Its ledger skips Lecturn's
// lifecycle schema, which must exist before pending migration 50 can run.
// Keep both published ledger identities and create only the missing schema.
const StaveLifecycleRecoveryCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables =
    yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'stave_project_lifecycle'`;
  if (tables.length === 0) yield* Migration0049;
  yield* Migration0050;
});

// Upstream 57 adds columns without IF NOT EXISTS. A database that already ran
// it under upstream's id keeps that schema, so only add what is missing.
const ScheduledTaskWebhooksCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(scheduled_tasks)`;
  if (columns.some((column) => column.name === "webhook_token")) return;
  yield* Migration0072;
});

// Upstream 62 creates its index without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps that index, so only create it when missing.
const ThreadFailureLookupIndexCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_failed_error_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0077;
});

// Upstream 65 creates its index without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps that index, so only create it when missing.
const CodexUsageNativeTurnIndexCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_provider_turns_codex_native_id_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0083;
});

// Upstream 67 adds a column and tables without IF NOT EXISTS. A database that
// already ran it under upstream's id keeps that schema, so only add it when
// missing. Migrations run in a transaction, so the schema is all or nothing.
const WebhookDedupeCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'scheduled_task_webhook_replay_keys'
  `;
  if (tables.length > 0) return;
  yield* Migration0085;
});

// Upstream 68 creates its index without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps that index, so only create it when missing.
const ShellStopRequestIndexCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_stop_request_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0086;
});

// Upstream 69 reads "table already exists" as an SQLite without FTS5 trigrams
// and warns that search will scan. A database that already ran it under
// upstream's id keeps a working index, so only build the index when missing.
const ThreadMessageSearchCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'orchestration_v2_message_search'
  `;
  if (tables.length > 0) return;
  yield* Migration0087;
});

// Upstream 73 creates its indexes without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps them, so only create them when missing.
const ActiveTurnItemIndexesCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_active_ordinal_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0092;
});

// Upstream 75 adds a column and an index without IF NOT EXISTS. A database that
// already ran it under upstream's id keeps that schema, so only add it when missing.
const SubagentDeliveryStateCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(orchestration_v2_projection_subagents)`;
  if (columns.some((column) => column.name === "completion_delivery_state")) return;
  yield* Migration0094;
});

// Upstream 76 adds columns without IF NOT EXISTS. A database that already ran
// it under upstream's id keeps them, so only add them when missing.
const ProjectionProjectsPinArchiveCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
  if (columns.some((column) => column.name === "pinned_at")) return;
  yield* Migration0095;
});

// Upstream 79 creates its indexes without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps them, so only create them when missing.
const DelegatedRecoveryIndexesCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_threads_subagent_result_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0098;
});

// Upstream 80 adds a column without IF NOT EXISTS. A database that already ran
// it under upstream's id keeps that column and its backfill, so only run it when missing.
const ScheduledTaskThreadModeCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(scheduled_tasks)`;
  if (columns.some((column) => column.name === "thread_mode")) return;
  yield* Migration0099;
});

// Upstream 81 adds a column without IF NOT EXISTS. A database that already ran
// it under upstream's id keeps that column and its backfill, so only run it when missing.
const ProjectionMessageSearchTextCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(orchestration_v2_projection_messages)`;
  if (columns.some((column) => column.name === "search_text")) return;
  yield* Migration0100;
});

// Upstream 85 creates its table and triggers without IF NOT EXISTS. A database that
// already ran it under upstream's id has exact counts, so only run it when missing.
const TurnItemCountsCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'orchestration_v2_projection_turn_item_counts'
  `;
  if (tables.length > 0) return;
  yield* Migration0104;
});

// Upstream 86 creates its index without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps that index, so only create it when missing.
const QueuedTurnInputIndexCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_queued_input_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0105;
});

// Upstream 92 replaces the index to skip malformed payloads. Builds that recorded 105 without
// that guard force the index by its old text and cannot list threads with the new one, so keep
// theirs for a downgrade. This build's queries are answered by either text.
const QueuedTurnInputIndexJsonValidCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_queued_input_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0111;
});

// Upstream 93 creates its index without IF NOT EXISTS. A database that already
// ran it under upstream's id keeps that index, so only create it when missing.
const ProviderTurnAttemptIndexCompatibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const indexes = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'orchestration_v2_projection_provider_turns_attempt_idx'
  `;
  if (indexes.length > 0) return;
  yield* Migration0112;
});

// The upstream migrations below create a table or add a column without checking for it. A
// database that already ran one under upstream's id keeps that schema, so run it only when
// the schema is missing. Each migration is one transaction, so its schema is all or nothing.
const unlessTable = Effect.fnUntraced(function* <E, R>(
  table: string,
  migration: Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}
  `;
  if (tables.length > 0) return;
  yield* migration;
});
const unlessColumn = Effect.fnUntraced(function* <E, R>(
  table: string,
  column: string,
  migration: Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql`
    SELECT name FROM pragma_table_info(${table}) WHERE name = ${column}
  `;
  if (columns.length > 0) return;
  yield* migration;
});

/**
 * Lecturn-only migrations at ids that a later upstream remap may also take.
 * The migrator skips an id once any migration is recorded there, so when a
 * ledger holds another name at one of these ids, the migration runs again on
 * its own. Their SQL is idempotent for that reason.
 */
const appMigrations = [
  [79, "AppRegistrations", Migration0079],
  [80, "ProjectionProjectsAppBinding", Migration0080],
] as const;
// Listed apart from the app migrations so `migrationEntries` stays in id order
// around 81.
const squireMigration = [82, "Squire", Migration0082] as const;
const selfRepairingMigrations = [...appMigrations, squireMigration] as const;
const selfRepairingMigrationIds: ReadonlySet<number> = new Set(
  selfRepairingMigrations.map(([id]) => id),
);

const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [37, "ProjectionTurnsKeysetIndex", Migration0037],
  [38, "ProjectionThreadsPinOrderKey", Migration0038],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "AuthSessionClientConnection", Migration0041],
  [42, "ProjectionThreadLinkedPullRequest", Migration0042],
  [43, "ProjectionThreadsUnsettledAt", Migration0043],
  [44, "ClearAutomaticProjectModelDefaults", Migration0044],
  [45, "ProjectionProjectsAutoPull", Migration0045],
  [46, "RepairAutomaticSettlementTimestamps", Migration0046],
  [47, "ProjectionProjectIcon", Migration0047],
  [48, "ProjectionThreadForkLineage", Migration0048],
  [49, "StaveProjectLifecycle", Migration0049],
  [50, "StaveLifecycleRecovery", StaveLifecycleRecoveryCompatibility],
  [51, "SagaWorkbench", Migration0051],
  [52, "PullRequestWatches", Migration0052],
  [53, "ProjectionThreadImportOrigin", Migration0053],
  [54, "ThreadNotes", Migration0054],
  [55, "ThreadDecisions", Migration0055],
  [56, "DecisionScanBacklog", Migration0056],
  [57, "DecisionScanPreparation", Migration0057],
  [58, "DecisionEvaluationReuse", Migration0058],
  [59, "Contextual", Migration0059],
  [60, "DecisionRelations", Migration0060],
  [61, "ContextualObservations", Migration0061],
  [62, "ContextualInvalidations", Migration0062],
  [63, "ContextualDisplaySummaries", Migration0063],
  [64, "ProjectionThreadMigrationCompatibility", Migration0064],
  [65, "ProjectionThreadsActiveOrderCompatibility", Migration0065],
  [66, "ProjectionThreadPullRequestsCompatibility", Migration0066],
  [67, "MessageContextTitleStateCompatibility", Migration0067],
  [68, "PullRequestFilesViewedCompatibility", Migration0068],
  [69, "ProjectionThreadsAutoSettleDisabledAtCompatibility", Migration0069],
  // Upstream 55 and 56. Preserve this migration's schema; future V2 schema
  // changes need new migrations, remapped above Lecturn's latest id.
  [70, "OrchestrationV2", Migration0070],
  [71, "RemoveRedundantProjectionIndexes", Migration0071],
  // Upstream 57 and 58.
  [72, "ScheduledTaskWebhooks", ScheduledTaskWebhooksCompatibility],
  [73, "WebhookRelayDeliveries", Migration0073],
  // Upstream 59 and 60. Both are idempotent, so a database that already ran
  // them under upstream's ids is safe to run again here.
  [74, "McpAppModelContext", Migration0074],
  [75, "ThreadSnapshotWindowIndexes", Migration0075],
  // Upstream 61. Idempotent, so a database that already ran it under
  // upstream's id is safe to run again here.
  [76, "PullRequestReviewGuides", Migration0076],
  // Upstream 62.
  [77, "ThreadFailureLookupIndex", ThreadFailureLookupIndexCompatibility],
  // Upstream 63. Idempotent, so a database that already ran it under
  // upstream's id is safe to run again here.
  [78, "DropUnusedV1Projections", Migration0078],
  ...appMigrations,
  // Upstream 64. It only rewrites rows still missing pullRequests, so a
  // database that already ran it under upstream's id is safe to run again here.
  [81, "CanonicalizeThreadPullRequestLinks", Migration0081],
  squireMigration,
  // Upstream 65.
  [83, "CodexUsageNativeTurnIndex", CodexUsageNativeTurnIndexCompatibility],
  // Upstream 66. It only rewrites settlements still at their sweep time, so a
  // database that already ran it under upstream's id is safe to run again here.
  [84, "RepairClientSettlementTimestamps", Migration0084],
  // Upstream 67.
  [85, "WebhookDedupe", WebhookDedupeCompatibility],
  // Upstream 68.
  [86, "ShellStopRequestIndex", ShellStopRequestIndexCompatibility],
  // Upstream 69.
  [87, "ThreadMessageSearch", ThreadMessageSearchCompatibility],
  // Upstream 70 to 72. Each adds only what is missing, so a database that
  // already ran them under upstream's ids is safe to run again here.
  [88, "PeerLinks", Migration0088],
  [89, "PeerLinkFence", Migration0089],
  [90, "WaitingLinkRequestIndex", Migration0090],
  [91, "SquireChatFirst", Migration0091],
  // Upstream 73.
  [92, "ActiveTurnItemIndexes", ActiveTurnItemIndexesCompatibility],
  // Upstream 74 and 75.
  [93, "ExcludeAttachmentPlaceholdersFromSearch", Migration0093],
  [94, "SubagentDeliveryState", SubagentDeliveryStateCompatibility],
  // Upstream 76.
  [95, "ProjectionProjectsPinArchive", ProjectionProjectsPinArchiveCompatibility],
  // Upstream 77. It only rewrites boolean overrides, so a database that already
  // ran it under upstream's id is safe to run again here.
  [96, "RepairBooleanSettledOverride", Migration0096],
  // Upstream 78 and 79. DropOrchestrationEventCorrelationIndex drops only if the
  // index exists, so a database that already ran it under upstream's id is safe.
  [97, "DropOrchestrationEventCorrelationIndex", Migration0097],
  [98, "DelegatedRecoveryIndexes", DelegatedRecoveryIndexesCompatibility],
  // Upstream 80.
  [99, "ScheduledTaskThreadMode", ScheduledTaskThreadModeCompatibility],
  // Upstream 81 to 85. 82 to 84 only add missing indexes, so a database that
  // already ran them under upstream's ids is safe to run again here.
  [100, "ProjectionMessageSearchText", ProjectionMessageSearchTextCompatibility],
  [101, "TurnItemConversationIndex", Migration0101],
  [102, "CommandReadIndexes", Migration0102],
  [103, "LastExecutedRunIndex", Migration0103],
  [104, "TurnItemCounts", TurnItemCountsCompatibility],
  // Upstream 86 to 91. 87 to 91 only add what is missing, and the title backfill in 87
  // only sets a flag, so a database that already ran them is safe to run again here.
  [105, "QueuedTurnInputIndex", QueuedTurnInputIndexCompatibility],
  [106, "ProjectionProjectsCustomTitle", Migration0106],
  [107, "TurnItemTypeStatusIndex", Migration0107],
  [108, "ShellThreadReadIndexes", Migration0108],
  [109, "AuthConnectDevices", Migration0109],
  [110, "AuthConnectDeniedRequests", Migration0110],
  // Upstream 92. An index that is already there stays as it is.
  [111, "QueuedTurnInputIndexJsonValid", QueuedTurnInputIndexJsonValidCompatibility],
  // Upstream 93 to 98. 95 adds its column only when missing and flags rows again; the others
  // only add what is missing or clear stale markers, so all are safe to run again here.
  [112, "ProviderTurnAttemptIndex", ProviderTurnAttemptIndexCompatibility],
  [113, "TurnItemMessageOrdinalIndex", Migration0113],
  [114, "TurnItemInlineWorkOutput", Migration0114],
  [115, "RepairStaleTitleRegeneration", Migration0115],
  [116, "IssueTrackerBindings", Migration0116],
  [117, "ActiveShellIndexIndexes", Migration0117],
  // Upstream 99 to 101. They only add missing indexes, so all are safe to run again here.
  [118, "BackgroundRecoveryIndexes", Migration0118],
  [119, "TurnStartReadIndexes", Migration0119],
  [120, "DelegatedTaskReadIndexes", Migration0120],
  // Upstream 102 and 103.
  [
    121,
    "ThreadItemCounts",
    unlessTable("orchestration_v2_projection_thread_item_counts", Migration0121),
  ],
  [
    122,
    "IssueTrackerAdditionalScopes",
    unlessColumn("issue_tracker_bindings", "additional_scopes", Migration0122),
  ],
  // Upstream 104 to 107. They add what is missing, or rebuild one index.
  [123, "ProjectionProjectsTrackedFolders", Migration0123],
  [124, "TaskFolders", Migration0124],
  [125, "WorktreePathKeyIndex", Migration0125],
  [126, "DeferredSlashCommandIndex", Migration0126],
  // Upstream 108 to 110.
  [127, "AgentFeedback", unlessTable("agent_feedback", Migration0127)],
  [
    128,
    "IssueTrackerAccounts",
    unlessColumn("issue_tracker_bindings", "account_id", Migration0128),
  ],
  [129, "Workflows", unlessTable("workflow_runs", Migration0129)],
  // Upstream 111 to 114. They add what is missing, or clear input nothing reads.
  [130, "SupersededRunAttemptIndex", Migration0130],
  [131, "LayoutCommandApprovals", Migration0131],
  [132, "WorkflowSkippedRuns", Migration0132],
  [133, "WorkflowRunIndexes", Migration0133],
  // Upstream 115 to 118.
  [134, "WorkflowRunTags", unlessColumn("workflow_runs", "tags_json", Migration0134)],
  [
    135,
    "ForkHistoryMembership",
    unlessColumn("orchestration_v2_projection_threads", "fork_run_ids_json", Migration0135),
  ],
  [136, "WorkflowMailSender", unlessColumn("workflow_mail", "sender_json", Migration0136)],
  [137, "WorkflowPools", unlessTable("workflow_pool_places", Migration0137)],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

// V2's schema migrations start at 70 in Lecturn's ledger (upstream publishes
// them from 55, which Lecturn's ledger already used for its own migrations).
const FIRST_V2_MIGRATION_ID = 70;

export function skippedV2Migrations(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  throughId?: number,
): string[] {
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.id));
  const recordedNames = new Map(recorded.map((row) => [row.id, row.name]));
  return migrationManifest.flatMap(([id, name]) => {
    if (
      id < FIRST_V2_MIGRATION_ID ||
      id > latestRecordedId ||
      selfRepairingMigrationIds.has(id) ||
      (throughId !== undefined && id > throughId)
    )
      return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
}

// Migrators skip ids up to the highest recorded; reject collisions that would skip V2 schema.
const assertV2MigrationsCanRun = Effect.fn("assertV2MigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const skipped = skippedV2Migrations(
    recorded.map((row) => ({ id: row.migration_id, name: row.name })),
    throughId,
  );
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

const latestMigrationId = Math.max(...migrationEntries.map(([id]) => id));

// Mirrors the Migrator, which runs only ids above the highest recorded, plus the V2-preview reconciliation.
export const hasPendingMigrations = Effect.fn("hasPendingMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return true;
  const rows = yield* sql<{ readonly latestId: number | null; readonly previewRows: number }>`
    SELECT
      MAX(migration_id) AS latestId,
      SUM(name = 'OrchestrationV2' AND migration_id IN (53, 54)) AS previewRows
    FROM effect_sql_migrations
  `;
  const row = rows[0];
  return (row?.latestId ?? 0) < latestMigrationId || (row?.previewRows ?? 0) > 0;
});

const run = Migrator.make({});

/**
 * Upstream names Lecturn databases may have recorded at ids that the fork
 * ledger also published. Compatibility migrations 64-69 reconcile their
 * schema, so these rows are expected history rather than a skipped migration.
 */
const knownForkDivergentNames: ReadonlyMap<number, string> = new Map([
  [48, "ProjectionThreadBranchPullRequest"],
  [49, "ProjectionThreadsActiveOrderKey"],
  [50, "ProjectionThreadPullRequests"],
  [51, "ProjectionThreadMessageContext"],
  [52, "ProjectionThreadTitleState"],
  [53, "PullRequestFilesViewed"],
  [54, "ProjectionThreadsAutoSettleDisabledAt"],
]);

const isKnownForkDivergence = (migrationId: number, name: string) =>
  knownForkDivergentNames.get(migrationId) === name;

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  // The desktop waits past its readiness budget until the finished line follows this one.
  const hasPending = yield* hasPendingMigrations();
  if (hasPending) yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const includesV2 =
    toMigrationInclusive === undefined || toMigrationInclusive >= FIRST_V2_MIGRATION_ID;
  // The reconcile takes the write lock; CLI startup must not contend with the server for a no-op.
  const previewMigrations = includesV2 && hasPending ? yield* reconcileV2PreviewMigration() : [];
  if (includesV2) {
    yield* assertV2MigrationsCanRun(toMigrationInclusive);
  }
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  const [latest] =
    ledger.length === 0
      ? []
      : yield* sql<{
          readonly id: number | null;
        }>`SELECT MAX(migration_id) AS id FROM effect_sql_migrations`;
  const latestRecordedId = latest?.id ?? 0;
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [...previewMigrations];
  yield* Effect.gen(function* () {
    for (const [index, [id, name]] of pending.entries()) {
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, { current: index + 1, total: pending.length });
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(
          `${DATABASE_MIGRATION_PROGRESS_MESSAGE} (${index + 1} of ${pending.length})`,
        ).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );

  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const recordedNames = new Map(recorded.map((row) => [row.migration_id, row.name]));
  for (const [id, name, migration] of selfRepairingMigrations) {
    if (toMigrationInclusive !== undefined && id > toMigrationInclusive) continue;
    if (recordedNames.get(id) === name) continue;
    yield* migration;
    executedMigrations.push([id, name]);
  }

  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));
  const manifestNames = new Map<number, string>(migrationEntries.map(([id, name]) => [id, name]));
  const divergent = recorded.flatMap((row) => {
    const expected = manifestNames.get(row.migration_id);
    if (expected === undefined) {
      return [`${row.migration_id}:${row.name} (unknown to this build)`];
    }
    return expected === row.name || isKnownForkDivergence(row.migration_id, row.name)
      ? []
      : [`${row.migration_id}:${row.name} (this build: ${expected})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return executedMigrations;
});
