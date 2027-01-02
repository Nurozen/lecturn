import * as Cause from "effect/Cause";
import {
  OrchestrationDispatchCommandError,
  extensionFundingFor,
  TaskFolderError,
} from "@lecturn/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest inside the pure provider mapping.
import * as NodeCrypto from "node:crypto";
import * as FeatureFlags from "@lecturn/shared/FeatureFlags";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Context from "effect/Context";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as PeerClientPairing from "./peer/PeerClientPairing.ts";
import * as PeerLinkRequests from "./peer/PeerLinkRequests.ts";
import * as PeerLinks from "./peer/PeerLinks.ts";
import * as PeerThreadRelay from "./peer/PeerThreadRelay.ts";

import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import { rpcInitialItems } from "./rpcInitialItems.ts";
import { subscribeChatGptHandoff } from "./provider/CodexChatGptHandoff.ts";
import {
  AcpRegistryOperationError,
  CommandId,
  authScopeResponse,
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthProvidersManageScope,
  type AuthEnvironmentScope,
  ProviderDriverKind,
  type ScheduledTaskListResult,
  WorkflowRequestError,
  AuthSessionId,
  ClientConnectionMethod,
  ClientDeviceType,
  ClientOs,
  ClientSurface,
  ClientWebDeployment,
  type DiscoveredLocalServerList,
  type EditorId,
  type FileManagerRevealKind,
  type OrchestrationV2Command,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  type MessageId,
  type AcpRegistryDeleteSessionInput,
  type AcpRegistryDisableProviderInput,
  type AcpRegistryListProvidersInput,
  type AcpRegistryListSessionsInput,
  type AcpRegistrySetProviderInput,
  OrchestrationGetFullThreadDiffError,
  OrchestrationSearchThreadsError,
  OrchestrationV2SearchThreadError,
  OrchestrationGetTurnDiffError,
  ORCHESTRATION_V2_WS_METHODS,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  ORCHESTRATION_PROTOCOL_VERSION,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2ThreadLaunchError,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadStreamItem,
  type ApplicationStoredEvent,
  type ProjectEntriesFailure,
  type ProjectFileFailure,
  type ProjectFileOperation,
  type ProjectMutation,
  type ExternalSessionImportFailure,
  GitCommandError,
  CONTEXTUAL_WS_METHODS,
  ContextualRpcs,
  APPS_WS_METHODS,
  AppsRpcs,
  SquireRpcs,
  ProjectListEntriesError,
  ProjectReadFileError,
  ProjectSearchContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  ProjectMutationError,
  ProviderUploadFeedbackError,
  ProviderSetupError,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  type ServerConfig as ClientServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  type ServerProvider,
  serverProviderDeltas,
  type FilesystemBrowseFailure,
  FilesystemBrowseError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  SOURCE_CONTROL_MEDIA_ASSET,
  ChatAttachmentId,
  PersistChatAttachmentsError,
  RpcClientId,
  EnvironmentAuthorizationError,
  ThreadId,
  type TerminalMetadataStreamEvent,
  type PullRequestRef,
  WS_METHODS,
  WsRpcGroup,
} from "@lecturn/contracts";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import { RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";

import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as NativeChildWorkQuery from "./orchestration-v2/NativeChildWorkQuery.ts";
import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as Keybindings from "./keybindings.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "./orchestration-v2/ThreadViewers.ts";
import * as CommandOutputHub from "./orchestration-v2/CommandOutputHub.ts";
import * as McpAppRequests from "./mcpApps/McpAppRequests.ts";
import * as McpSignIn from "./mcpApps/McpSignIn.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";
import * as ThreadMessageIntake from "./orchestration-v2/ThreadMessageIntake.ts";
import * as DocumentText from "./provider/DocumentText.ts";
import * as ScheduledTasks from "./scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "./workflows/Workflows.ts";
import * as WorkflowRuntime from "./workflows/WorkflowRuntime.ts";
import * as SecretRequests from "./secrets/SecretRequests.ts";
import * as FeedbackStore from "./feedback/FeedbackStore.ts";
import * as GuestShareService from "./guest/GuestShareService.ts";
import {
  bufferShellLiveStream,
  coalesceShellApplicationEvents,
  composeShellStreamWithEnrichment,
  dedupeShellEnrichment,
  loadOlderSettledThreadsPage,
  loadShellSnapshotParts,
  shellStreamItemFromEnrichmentRefresh,
  shellStreamItemFromThreadShell,
  shellStreamItemsFromInitialSnapshot,
  loadSubscriberShellSnapshot,
  canResumeShellFrom,
  resumeIdentityRoots,
  shellStreamItemsFromResumeSnapshot,
  shouldPublishShellApplicationEvent,
  skipUnchangedThreadShells,
  toShellApplicationEvent,
  type ShellApplicationEvent,
} from "./orchestration-v2/ShellStream.ts";
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "./orchestration-v2/ProjectionStore.ts";
import {
  coalesceLiveUpdatedEvents,
  coalesceThreadLiveStream,
} from "./orchestration-v2/ThreadLiveEventCoalescer.ts";
import {
  buildBoundedThreadStreamSnapshot,
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  threadReplayEncodedBytes,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
} from "./orchestration-v2/ThreadStream.ts";
import {
  buildBoundedThreadProjection,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "./orchestration-v2/threadHistoryPaging.ts";
import {
  makeLiveBodyDeduper,
  projectDomainEventForWire,
  projectThreadProjectionForWire,
  threadStreamEventItem,
} from "./orchestration-v2/WireProjection.ts";
import { dedupeSnapshotBodies } from "@lecturn/shared/orchestrationV2DedupedBodies";
import * as OutsideView from "./orchestration-v2/outsideView.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import { userFacingDispatchErrorMessage } from "./orchestration-v2/UserFacingErrors.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as SecretCheck from "./secrets/SecretCheck.ts";
import * as AcpRegistrySessions from "./provider/AcpRegistrySessions.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import * as AcpRegistrySupport from "@lecturn/provider-acp-registry/server/AcpRegistrySupport";
import * as AcpRegistryRuntimeCoordinator from "@lecturn/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ProviderAuthService from "./provider/ProviderAuthService.ts";
import * as ProviderInstallation from "./provider/providerInstallation.ts";
import * as ServerSelfUpdate from "./cloud/selfUpdate.ts";
import * as NpmRelease from "./cloud/npmRelease.ts";
import * as RelayTracing from "./cloud/relayTracing.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as SecretResolver from "@lecturn/secret-provider-core/server/SecretResolver";
import * as ManagedProviders from "./policy/managedProviders.ts";
import * as ServerSettings from "./serverSettings.ts";
import { invalidateSettingsSecrets } from "./sourceControl/sourceControlHostSecrets.ts";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { makePrepareTerminalLaunch } from "./workspace/restoreMissingWorktree.ts";
import { terminalOutputStream, withOutputWindow } from "./terminal/OutputProtocol.ts";
import { withSocketHeartbeat } from "./socketHeartbeat.ts";
import * as ServerBrowser from "./preview/ServerBrowser.ts";
import * as DeviceService from "./device/DeviceService.ts";
import { remoteSshDeviceHosts } from "./device/localSshDeviceHost.ts";
import * as PreviewManager from "./preview/Manager.ts";
import { issueAssetUrl } from "./assets/AssetAccess.ts";
import {
  attachmentRelativePath,
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
} from "./attachmentStore.ts";
import { parseBase64DataUrl } from "./imageMime.ts";
import { deletePendingAttachment, issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFolders from "./workspace/WorkspaceFolders.ts";
import * as LayoutCommandApprovalWrites from "./workspace/LayoutCommandApprovalWrites.ts";
import type { ProjectCommands } from "./workspace/ProjectCommands.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import * as KnownWorkspaces from "./workspace/KnownWorkspaces.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import { readWorkflowScript } from "./orchestration-v2/workflowScriptQuery.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import { assertCheckoutIdle } from "./git/sharedCheckoutGuard.ts";
import { refreshPushedPullRequests } from "./git/refreshPushedPullRequests.ts";
import { linkCreatedPullRequest } from "./git/linkCreatedPullRequest.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import { threadWorkspaceRoot } from "./project/threadWorkspaceRoot.ts";
import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import * as ScratchThreadPromotion from "./project/ScratchThreadPromotion.ts";
import { mutateProjectWithClone } from "./project/ProjectMutation.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as DirectEndpoints from "./environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import * as DefectReporter from "./observability/DefectReporter.ts";
import * as EventLoopMonitor from "./observability/EventLoopMonitor.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { requiredScopeForDeviceList, rpcAuthorizationError } from "./auth/RpcAuthorization.ts";
import { RpcInstrumentation, rpcInstrumentationLayer } from "./observability/RpcInstrumentation.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import { commandFeatureUsage, featureUsage } from "./telemetry/FeatureUsage.ts";
import type { TelemetryOwner } from "./telemetry/Identify.ts";
import * as UsageService from "./usage/UsageService.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as TriageService from "./triage/TriageService.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as IssueService from "./issue/IssueService.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerConnections from "./issue/IssueTrackerConnections.ts";
import * as PullRequestReviewGuideService from "./pullRequest/PullRequestReviewGuideService.ts";
import { listLinkedPullRequestThreads } from "./pullRequest/linkedThreads.ts";
import { pullRequestSyncKey } from "./pullRequest/pullRequestSyncKey.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as OtlpEndpointCheck from "./observability/OtlpEndpointCheck.ts";
import * as TextGenerators from "./textGeneration/TextGenerators.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "./sourceControl/SourceControlSignIn.ts";
import * as SourceControlBuiltInDrivers from "./sourceControl/builtInDrivers.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as PairingGrantStore from "./auth/PairingGrantStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "./auth/http.ts";
import * as SourceControlRateLimit from "@lecturn/source-control-core/server/SourceControlRateLimit";
import { isNetworkPath } from "@lecturn/shared/path";
import * as RelayClient from "@lecturn/shared/relayClient";
import {
  SOCKET_FRAME_PARTS_QUERY_PARAM,
  splitLargeSocketFrames,
} from "@lecturn/shared/socketFrameParts";
import { isTelemetryIdHash } from "@lecturn/shared/telemetryId";
import {
  sameUsageLimitCommandCoverage,
  withUsageLimitsCommands,
} from "@lecturn/shared/usageLimits";
import * as AgentSessionScanner from "./project/AgentSessionScanner.ts";
import * as AgentSessionImporter from "./project/AgentSessionImporter.ts";
import * as UsageLimitSources from "./usage/UsageLimitSources.ts";
import { ContextualSettings } from "./contextual/ContextualSettings.ts";
import { ContextualService } from "./contextual/ContextualService.ts";
import { createManualCloudLinkProof, applyManualCloudRelayConfig } from "./cloud/http.ts";
import { DecisionService } from "./threadDecisions/DecisionService.ts";
import { ThreadNoteService } from "./threadNotes/ThreadNoteService.ts";
import { LecturnPullRequestWatchService } from "./pullRequest/LecturnPullRequestWatchService.ts";
import { SagaWorkbenchService } from "./stave/SagaWorkbenchService.ts";
import { isPathUnder } from "./stave/StaveSpaceLock.ts";
import { makeStaveRpcHandlers, StaveRpcRuntime } from "./stave/staveRpcHandlers.ts";
import * as AppsRpcHandlers from "./apps/AppsRpcHandlers.ts";
import type { AppsServices } from "./apps/AppsLayer.ts";
import * as AppRpcAuthorization from "./apps/appRpcAuthorization.ts";
import * as AppStreamFilter from "./apps/appStreamFilter.ts";
import { parseAppSubject } from "./apps/subjects.ts";
import { StaveBinary } from "./stave/StaveBinary.ts";
import { StaveCli } from "./stave/StaveCli.ts";
import { StaveConfigReader } from "./stave/StaveConfigReader.ts";
import * as StaveAdmission from "./stave/StaveAdmission.ts";
import * as StaveOperations from "./stave/StaveOperations.ts";
import { StaveProjectShells } from "./stave/StaveProjectShells.ts";
import * as StaveProjectShellDecoration from "./orchestration-v2/fork/StaveProjectShellDecoration.ts";
import { listExternalSessions } from "./provider/externalSessions.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as CheckpointStore from "./checkpointing/CheckpointStore.ts";
import { previewCheckpointRevert } from "./orchestration-v2/fork/CheckpointRevertPreview.ts";
import {
  guardWorktreeRemoval,
  readWorktreeUse,
} from "./orchestration-v2/fork/WorktreeRemovalGuard.ts";
import * as SquireRpcHandlers from "./squire/SquireRpcHandlers.ts";
import * as SquireSwitch from "./squire/SquireSwitch.ts";
import { refuseSquireWorkspacePath } from "./squire/SquireWorkspace.ts";
import { requestUrl } from "./requestUrl.ts";

const CONFIG_DISCOVERY_TIMEOUT = Duration.seconds(5);

/**
 * Lecturn: the thread forking kill switch refuses `thread.fork` and also
 * `thread.import`, which natively forks the external session, before either
 * reaches the orchestrator (no side effects, no analytics).
 */
export function forkKillSwitchRejection(
  threadForkingEnabled: boolean,
  command: { readonly type: string; readonly commandId: CommandId },
): OrchestrationV2DispatchCommandError | undefined {
  if (threadForkingEnabled) return undefined;
  if (command.type === "thread.import") {
    return new OrchestrationV2DispatchCommandError({
      commandId: command.commandId,
      commandType: command.type,
      message: describeThreadImportFailure("forking-disabled"),
      threadImportFailure: "forking-disabled",
    });
  }
  if (command.type === "thread.fork") {
    return new OrchestrationV2DispatchCommandError({
      commandId: command.commandId,
      commandType: command.type,
      message: "Thread forking is disabled on this server.",
    });
  }
  return undefined;
}

const rejectWhenThreadForkingDisabled = (
  threadForkingEnabled: boolean,
  command: { readonly type: string; readonly commandId: CommandId },
): Effect.Effect<void, OrchestrationV2DispatchCommandError> => {
  const rejection = forkKillSwitchRejection(threadForkingEnabled, command);
  return rejection === undefined ? Effect.void : Effect.fail(rejection);
};

/** Client-facing message for each way an import request can fail to materialize. */
function describeThreadImportFailure(reason: ExternalSessionImportFailure): string {
  switch (reason) {
    case "forking-disabled":
      return "Thread forking is disabled on this server, and importing a session forks it.";
    case "provider-unsupported":
      return "This provider cannot import sessions created outside Lecturn.";
    case "provider-unavailable":
      return "The provider to import from is unavailable on this server.";
    case "session-not-found":
      return "The session to import no longer exists.";
    case "unreadable":
      return "The session to import could not be read.";
    case "empty-session":
      return "The session holds no messages to import.";
  }
}

/** The first error tagged `tag` anywhere in a failure's cause chain. */
function findTaggedCause(cause: unknown, tag: string): Record<string, unknown> | undefined {
  const seen = new Set<unknown>();
  const visit = (value: unknown): Record<string, unknown> | undefined => {
    if (typeof value !== "object" || value === null || seen.has(value)) return undefined;
    seen.add(value);
    if ("_tag" in value && value._tag === tag) return value as Record<string, unknown>;
    if (Cause.isCause(value)) {
      for (const reason of value.reasons) {
        const found = visit(
          Cause.isFailReason(reason)
            ? reason.error
            : Cause.isDieReason(reason)
              ? reason.defect
              : undefined,
        );
        if (found !== undefined) return found;
      }
      return undefined;
    }
    return "cause" in value ? visit(value.cause) : undefined;
  };
  return visit(cause);
}

/** The import failure reason anywhere in a dispatch failure's cause chain. */
export function findThreadImportFailure(cause: unknown): ExternalSessionImportFailure | undefined {
  const reason = findTaggedCause(cause, "ExternalSessionImportError")?.reason;
  return typeof reason === "string" ? (reason as ExternalSessionImportFailure) : undefined;
}

/** A Lecturn hook's user-facing refusal (Stave admission, policy) in a failure's cause. */
export function findHookRejectionReason(cause: unknown): string | undefined {
  const reason = findTaggedCause(cause, "LecturnHookRejectedError")?.reason;
  return typeof reason === "string" ? reason : undefined;
}
const isProviderUploadFeedbackError = Schema.is(ProviderUploadFeedbackError);

const resolveDiscoveryForConfig = <A, E, R>(
  discovery: Effect.Effect<A, E, R>,
  onTimeout: () => A,
) =>
  discovery.pipe(
    Effect.timeoutOption(CONFIG_DISCOVERY_TIMEOUT),
    Effect.map(Option.getOrElse(onTimeout)),
  );

const resolveAvailableEditorsForConfig = <A, E, R>(
  discovery: Effect.Effect<ReadonlyArray<A>, E, R>,
) => resolveDiscoveryForConfig(discovery, () => []);

const resolveFileManagerRevealKindForConfig = <E, R>(
  discovery: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) => resolveDiscoveryForConfig(discovery, () => undefined);

type EditorDiscovery = Pick<
  ExternalLauncher.ExternalLauncher["Service"],
  "resolveAvailableEditors" | "resolveFileManagerRevealKind"
>;

const resolveEditorConfig = Effect.fn("ws.resolveEditorConfig")(function* <E, R>(
  availableEditors: ReadonlyArray<EditorId>,
  revealKind: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) {
  const fileManagerRevealKind = availableEditors.includes("file-manager")
    ? yield* revealKind
    : undefined;
  return {
    availableEditors,
    ...(fileManagerRevealKind === undefined
      ? {}
      : {
          shellRevealInFileManager: true,
          shellRevealInFileManagerKind: fileManagerRevealKind,
        }),
  };
});

export const withLateConfigDiscovery = <E, R>(
  config: ClientServerConfig,
  liveUpdates: Stream.Stream<ServerConfigStreamEvent, E, R>,
  launcher: EditorDiscovery,
  remoteOpenTargets: RemoteOpenTargets.RemoteOpenTargets["Service"],
  directEndpoints: Pick<DirectEndpoints.DirectEndpoints["Service"], "resolve">,
  // Descriptors read on a capability change; one that differs re-sends the snapshot.
  environmentChanges: Stream.Stream<ClientServerConfig["environment"], E, R> = Stream.empty,
) => {
  const lateEditorConfig = Stream.fromEffect(launcher.resolveAvailableEditors()).pipe(
    Stream.filter(
      (editors) =>
        editors.join() !== config.availableEditors.join() ||
        (editors.includes("file-manager") && config.shellRevealInFileManagerKind === undefined),
    ),
    // Unbounded, unlike the snapshot: this exists to deliver a probe that
    // outlasts the snapshot's timeout.
    Stream.mapEffect((editors) =>
      resolveEditorConfig(editors, launcher.resolveFileManagerRevealKind()),
    ),
    Stream.filter(
      (editorConfig) =>
        editorConfig.availableEditors.join() !== config.availableEditors.join() ||
        editorConfig.shellRevealInFileManagerKind !== config.shellRevealInFileManagerKind,
    ),
    Stream.map((editorConfig) => ({ type: "editorsResolved" as const, editorConfig })),
  );

  const environmentResolved = environmentChanges.pipe(
    Stream.map((environment) => ({ type: "environmentResolved" as const, environment })),
  );
  const lateRemoteOpenTargets = Stream.fromEffect(remoteOpenTargets.resolveTargets()).pipe(
    Stream.filter(
      (targets) => JSON.stringify(targets) !== JSON.stringify(config.remoteOpenTargets ?? []),
    ),
    Stream.map((targets) => ({ type: "remoteOpenTargetsResolved" as const, targets })),
  );

  const lateDirectEndpoints = Stream.fromEffect(directEndpoints.resolve()).pipe(
    Stream.catchCause(() => Stream.empty),
    Stream.map((endpoints) => ({ type: "directEndpointsResolved" as const, endpoints })),
  );

  const lateConfig = Stream.merge(
    Stream.merge(lateEditorConfig, lateDirectEndpoints),
    Stream.merge(lateRemoteOpenTargets, environmentResolved),
  );
  return Stream.merge(liveUpdates, lateConfig).pipe(
    Stream.mapAccum(
      (): ClientServerConfig => config,
      (current, event): readonly [ClientServerConfig, ReadonlyArray<ServerConfigStreamEvent>] => {
        switch (event.type) {
          case "editorsResolved": {
            const {
              availableEditors: _editors,
              shellRevealInFileManager: _reveal,
              shellRevealInFileManagerKind: _revealKind,
              ...rest
            } = current;
            const next = { ...rest, ...event.editorConfig };
            return [next, [{ version: 1, type: "snapshot", config: next }]];
          }
          case "environmentResolved": {
            if (JSON.stringify(event.environment) === JSON.stringify(current.environment)) {
              return [current, []];
            }
            const next = { ...current, environment: event.environment };
            return [next, [{ version: 1, type: "snapshot", config: next }]];
          }
          case "remoteOpenTargetsResolved": {
            const next = { ...current, remoteOpenTargets: event.targets };
            return [next, [{ version: 1, type: "snapshot", config: next }]];
          }
          case "directEndpointsResolved": {
            if (JSON.stringify(current.directEndpoints ?? []) === JSON.stringify(event.endpoints)) {
              return [current, []];
            }
            const next = { ...current, directEndpoints: event.endpoints };
            return [next, [{ version: 1, type: "snapshot", config: next }]];
          }
          case "keybindingsUpdated":
            return [{ ...current, ...event.payload }, [event]];
          case "providerStatuses":
            return [{ ...current, providers: event.payload.providers }, [event]];
          case "settingsUpdated":
            return [{ ...current, settings: event.payload.settings }, [event]];
          // Themes and usage-limit sources survive snapshots because snapshots never include them.
          default:
            return [current, [event]];
        }
      },
    ),
  );
};

// Discoveries run side by side so the slowest one, not their sum, bounds the
// server config snapshot. Each degrades on timeout rather than failing it. The
// reveal probe starts with the editor probe (a client abandons a connect after
// 15 s) and its answer is dropped when the file manager is not available.
export const resolveOpenDiscoveryForConfig = <T, D, E1, R1, E2, R2, E3, R3, E4, R4>(discovery: {
  readonly editors: Effect.Effect<ReadonlyArray<EditorId>, E1, R1>;
  readonly fileManagerRevealKind: Effect.Effect<FileManagerRevealKind | undefined, E2, R2>;
  readonly remoteOpenTargets: Effect.Effect<ReadonlyArray<T>, E3, R3>;
  readonly directEndpoints: Effect.Effect<ReadonlyArray<D>, E4, R4>;
}) =>
  Effect.all(
    {
      availableEditors: resolveAvailableEditorsForConfig(discovery.editors),
      fileManagerRevealKind: resolveFileManagerRevealKindForConfig(discovery.fileManagerRevealKind),
      remoteOpenTargets: resolveAvailableEditorsForConfig(discovery.remoteOpenTargets),
      directEndpoints: resolveAvailableEditorsForConfig(discovery.directEndpoints),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap(({ availableEditors, fileManagerRevealKind, ...endpoints }) =>
      resolveEditorConfig(availableEditors, Effect.succeed(fileManagerRevealKind)).pipe(
        Effect.map((editorConfig) => ({ ...editorConfig, ...endpoints })),
      ),
    ),
  );
// A failed scan leaves no cwd snapshot, so a client without the machine catalog gets it
// as a pending snapshot, which it shows while it retries the scan.
function workspaceSnapshotOrCatalog(
  provider: ServerProvider,
  cwd: string,
  catalogOnDemand: boolean,
) {
  const snapshots = (provider.workspaceSnapshots ?? []).filter((snapshot) => snapshot.cwd === cwd);
  if (snapshots.length > 0 || !catalogOnDemand) return snapshots;
  return [
    {
      cwd,
      checkedAt: provider.checkedAt,
      slashCommands: provider.slashCommands,
      slashCommandsPending: true,
      skills: provider.skills,
    },
  ];
}

// What an on-demand catalog client keeps of the machine catalog: full entries come from the
// cwd snapshot it fetches, and skill names and labels keep skill links working without one.
function machineCatalogNames(provider: Pick<ServerProvider, "slashCommands" | "skills">) {
  return {
    slashCommands: provider.slashCommands.map(({ name }) => ({ name })),
    skills: provider.skills.map(({ description: _d, shortDescription: _s, ...skill }) => skill),
  };
}

// Stable across restarts, so a client's cached lists stay current until the catalog changes.
// It covers the full entries: a changed description or input hint must reach the client too.
const machineCatalogDigest = (provider: Pick<ServerProvider, "slashCommands" | "skills">) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([provider.slashCommands, provider.skills]))
    .digest("hex")
    .slice(0, 16);

// Names, or the digest that stands for them, still change the config when the machine catalog
// does, so the client refetches its cwd snapshot.
function withoutWorkspaceSnapshots(
  providers: ReadonlyArray<ServerProvider>,
  catalogsPerCwd: ReadonlySet<string> = new Set(),
  catalogDigests = false,
): ServerProvider[] {
  return providers.map(({ workspaceSnapshots: _workspaceSnapshots, ...provider }) => {
    if (!catalogsPerCwd.has(provider.instanceId)) return provider;
    return catalogDigests
      ? {
          ...provider,
          slashCommands: [],
          skills: [],
          catalogDigest: machineCatalogDigest(provider),
        }
      : { ...provider, ...machineCatalogNames(provider) };
  });
}

// Deltas are taken from the list this client last received: the stream opens with a snapshot, and
// a late one replaces it.
const withProviderStatusDeltas = Stream.mapAccum(
  (): ReadonlyArray<ServerProvider> => [],
  (
    previous,
    event: ServerConfigStreamEvent,
  ): readonly [ReadonlyArray<ServerProvider>, ReadonlyArray<ServerConfigStreamEvent>] => {
    if (event.type === "snapshot") return [event.config.providers, [event]];
    if (event.type !== "providerStatuses") return [previous, [event]];
    const { providers } = event.payload;
    return [
      providers,
      [
        {
          version: 1,
          type: "providerStatusDeltas",
          payload: { providers: serverProviderDeltas(previous, providers) },
        },
      ],
    ];
  },
);

function unexpectedCompatibilityError(error: never): never {
  throw new Error(`Unhandled compatibility error: ${String(error)}`);
}

const persistChatAttachments = Effect.fn("ws.assets.persistChatAttachments")(function* (input: {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachments: ReadonlyArray<{
    readonly type: "image";
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly dataUrl: string;
  }>;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.forEach(
    input.attachments.map((attachment, index) => ({ attachment, index })),
    Effect.fn("ws.assets.persistChatAttachment")(function* ({ attachment, index }) {
      const parsed = parseBase64DataUrl(attachment.dataUrl);
      if (parsed === null || parsed.mimeType !== attachment.mimeType.toLowerCase()) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} has an invalid image payload.`,
        });
      }
      const bytes = yield* Effect.fromResult(Base64.decode(parsed.base64)).pipe(
        Effect.mapError(
          (cause) =>
            new PersistChatAttachmentsError({
              message: `Attachment ${attachment.name} is not valid base64.`,
              cause,
            }),
        ),
      );
      if (bytes.byteLength !== attachment.sizeBytes) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} size does not match its payload.`,
        });
      }
      const rawId = createDeterministicAttachmentId(
        input.threadId,
        chatAttachmentStableKey(input.messageId, index, bytes),
      );
      if (rawId === null) {
        return yield* new PersistChatAttachmentsError({
          message: "Could not allocate an attachment identifier.",
        });
      }
      const persisted = {
        type: "image" as const,
        id: ChatAttachmentId.make(rawId),
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
      yield* fileSystem
        .writeFile(path.join(config.attachmentsDir, attachmentRelativePath(persisted)!), bytes)
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersistChatAttachmentsError({
                message: `Could not persist attachment ${attachment.name}.`,
                cause,
              }),
          ),
        );
      return persisted;
    }),
    { concurrency: 2 },
  );
});

function projectEntriesFailureContext(error: WorkspaceEntries.WorkspaceEntriesError): {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
} {
  switch (error._tag) {
    case "WorkspaceRootNotExistsError":
      return {
        failure: "workspace_root_not_found",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCreateFailedError":
      return {
        failure: "workspace_root_create_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootStatFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: error.phase,
      };
    case "WorkspaceRootNotDirectoryError":
      return {
        failure: "workspace_root_not_directory",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "directory_list_failed",
        ...(error.cwd !== undefined ? { normalizedCwd: error.cwd } : {}),
        detail: error.message,
      };
    case "WorkspaceSearchIndexCreateFailed":
      return {
        failure: "search_index_create_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    case "WorkspaceSearchIndexScanTimedOut":
      return {
        failure: "search_index_scan_timed_out",
        normalizedCwd: error.cwd,
        timeout: error.timeout,
      };
    case "WorkspaceSearchIndexSearchFailed":
      return {
        failure: "search_index_search_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function filesystemBrowseFailureContext(error: WorkspaceEntries.WorkspaceEntriesBrowseError): {
  readonly failure: FilesystemBrowseFailure;
  readonly parentPath?: string;
  readonly platform?: string;
  readonly pathMissing?: boolean;
} {
  switch (error._tag) {
    case "WorkspaceEntriesWindowsPathUnsupportedError":
      return { failure: "windows_path_unsupported", platform: error.platform };
    case "WorkspaceEntriesCurrentProjectRequiredError":
      return { failure: "current_project_required" };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "read_directory_failed",
        parentPath: error.parentPath,
        ...(error.pathMissing ? { pathMissing: true } : {}),
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function projectFileFailureContext(
  error:
    | WorkspaceFileSystem.WorkspaceFileSystemError
    | WorkspacePaths.WorkspacePathOutsideRootError
    | KnownWorkspaces.UnknownWorkspaceError,
): {
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
  readonly currentVersion?: string | undefined;
  readonly serverDiskUnwritable?: boolean | undefined;
} {
  switch (error._tag) {
    case "WorkspacePathOutsideRootError":
    case "UnknownWorkspaceError":
      return { failure: "workspace_path_outside_root" };
    case "WorkspaceFileSystemOperationError":
      return {
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
        serverDiskUnwritable: error.serverDiskUnwritable,
      };
    case "WorkspaceFilePathEscapeError":
      return {
        failure: "resolved_path_outside_root",
        resolvedPath: error.resolvedPath,
        resolvedWorkspaceRoot: error.resolvedWorkspaceRoot,
      };
    case "WorkspacePathNotFileError":
      return { failure: "path_not_file", resolvedPath: error.resolvedPath };
    case "WorkspaceBinaryFileError":
      return { failure: "binary_file", resolvedPath: error.resolvedPath };
    case "WorkspaceFileChangedError":
      return {
        failure: "file_changed",
        resolvedPath: error.resolvedPath,
        currentVersion: error.currentVersion,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

const PROVIDER_STATUS_DEBOUNCE_MS = 200;

// Middleware added later wraps middleware added earlier, so instrumentation wraps authorization.
const ServerWsRpcGroup = WsRpcGroup.middleware(RpcInstrumentation);
function toAuthAccessStreamEvent(
  change: Exclude<
    PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
    { readonly type: "connectDevicesChanged" }
  >,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: { ...change.pairingLink, ...authScopeResponse(change.pairingLink.scopes) },
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          ...authScopeResponse(change.clientSession.scopes),
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

const isClientSurface = Schema.is(ClientSurface);
const isClientConnectionMethod = Schema.is(ClientConnectionMethod);
const isClientDeviceType = Schema.is(ClientDeviceType);
const isClientOs = Schema.is(ClientOs);
const isClientWebDeployment = Schema.is(ClientWebDeployment);
const MAX_CLIENT_APP_VERSION_LENGTH = 64;
const MAX_CLIENT_BROWSER_LENGTH = 64;
const MAX_CLIENT_DEVICE_MODEL_LENGTH = 80;

function hasCompatibleOrchestrationProtocol(url: URL): boolean {
  return (
    url.searchParams.get(ORCHESTRATION_PROTOCOL_QUERY_PARAM) ===
    String(ORCHESTRATION_PROTOCOL_VERSION)
  );
}

function readSettingsClient(url: URL) {
  const capabilities = url.searchParams.get(CLIENT_CAPABILITIES_QUERY_PARAM)?.split(",") ?? [];
  return {
    secretReferences: capabilities.includes(SETTINGS_SECRET_REFERENCES_CAPABILITY),
    httpUsageLimitSources: capabilities.includes(HTTP_USAGE_LIMIT_SOURCES_CAPABILITY),
  };
}

function shouldUseBoundedThreadSnapshot(input: {
  readonly acceptBoundedSnapshot?: boolean;
  readonly acceptDeferredWork?: boolean;
}): boolean {
  return input.acceptBoundedSnapshot === true;
}

// Keep telemetry per socket; several client types can connect simultaneously.
function readClientAnalyticsProps(request: HttpServerRequest.HttpServerRequest) {
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return {};
  }

  const surface = url.value.searchParams.get("clientSurface");
  const appVersion = url.value.searchParams.get("clientAppVersion")?.trim() ?? "";
  const deviceType = url.value.searchParams.get("clientDeviceType");
  const os = url.value.searchParams.get("clientOs");
  const webDeployment = url.value.searchParams.get("clientWebDeployment");
  const browser = url.value.searchParams.get("clientBrowser")?.trim() ?? "";
  const connectionMethod = url.value.searchParams.get("connectionMethod");
  const rawOsMajorVersion = url.value.searchParams.get("clientOsMajorVersion") ?? "";
  const osMajorVersion = Number(rawOsMajorVersion);
  const deviceModel = url.value.searchParams.get("clientDeviceModel")?.trim() ?? "";
  const isMobile = surface === "mobile";
  const hasOsMajorVersion =
    isMobile && rawOsMajorVersion !== "" && Number.isInteger(osMajorVersion) && osMajorVersion > 0;
  const hasDeviceModel =
    isMobile && deviceModel !== "" && deviceModel.length <= MAX_CLIENT_DEVICE_MODEL_LENGTH;

  return {
    ...(isClientSurface(surface) ? { surface } : {}),
    ...(appVersion !== "" && appVersion.length <= MAX_CLIENT_APP_VERSION_LENGTH
      ? { appVersion, clientAppVersion: appVersion }
      : {}),
    ...(isClientOs(os)
      ? {
          clientOs: os,
          ...(isMobile && (os === "iOS" || os === "Android") ? { os } : {}),
        }
      : {}),
    ...(isClientDeviceType(deviceType) ? { clientDeviceType: deviceType } : {}),
    ...(surface === "web" && isClientWebDeployment(webDeployment) ? { webDeployment } : {}),
    ...(surface === "web" && browser !== "" && browser.length <= MAX_CLIENT_BROWSER_LENGTH
      ? { clientBrowser: browser }
      : {}),
    ...(hasOsMajorVersion ? { osMajorVersion, clientOsMajorVersion: osMajorVersion } : {}),
    ...(hasDeviceModel ? { deviceModel, clientDeviceModel: deviceModel } : {}),
    ...(isClientConnectionMethod(connectionMethod) ? { connectionMethod } : {}),
  };
}

/**
 * Owners a connecting client reports: its hashed Lecturn Connect account and its
 * hashed device id. Only hashes are accepted, so a raw id never reaches analytics.
 */
function readClientOwners(
  request: HttpServerRequest.HttpServerRequest,
): ReadonlyArray<TelemetryOwner> {
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return [];
  }
  const params = url.value.searchParams;
  return (
    [
      ["connect", params.get("clientOwner")],
      ["device", params.get("clientDevice")],
    ] as const
  ).flatMap(([source, ownerId]) =>
    ownerId !== null && isTelemetryIdHash(ownerId) ? [{ source, ownerId }] : [],
  );
}

const enrichProjectShells = Effect.fn("ws.orchestrationV2.enrichProjectShells")(
  (projects: ReadonlyArray<OrchestrationProjectShell>) =>
    Effect.flatMap(ProjectEnrichmentService.ProjectEnrichmentService, (projectEnrichment) =>
      // Lecturn: attach Stave space info and lifecycle notices (V1 carried
      // them on every projection shell).
      decorateStaveProjectShells(projects).pipe(
        Effect.flatMap((decorated) =>
          Effect.forEach(
            decorated,
            (project) =>
              projectEnrichment.getAvailable(project.workspaceRoot).pipe(
                Effect.map((enrichment) => ({
                  project: {
                    ...project,
                    repositoryIdentity: enrichment.repositoryIdentity,
                  },
                  repositoryIdentityResolved: enrichment.repositoryIdentityResolved,
                })),
              ),
            { concurrency: 16 },
          ).pipe(
            Effect.map((enriched) => ({
              projects: enriched.map((entry) => entry.project),
              resolvedRepositoryIdentityRoots: enriched
                .filter((entry) => entry.repositoryIdentityResolved)
                .map((entry) => entry.project.workspaceRoot),
            })),
          ),
        ),
      ),
    ),
);

/** Lecturn: Stave decoration when the Stave shell service is present; identity otherwise. */
const decorateStaveProjectShells = (projects: ReadonlyArray<OrchestrationProjectShell>) =>
  Effect.flatMap(StaveProjectShellDecoration.resolveProjectShellDecorator, (decorate) =>
    decorate(projects),
  );

export const subscribeOrchestrationV2Thread = Effect.fn("ws.orchestrationV2.subscribeThread")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly afterSequence?: number;
    readonly requestCompletionMarker?: boolean;
    readonly acceptBoundedSnapshot?: boolean;
    readonly acceptDeferredWork?: boolean;
    readonly acceptCompactTurnItems?: boolean;
    readonly acceptDedupedBodies?: boolean;
    readonly acceptCompactIds?: boolean;
  }) {
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const dedupeBodies = input.acceptDedupedBodies === true;
    // Replay, snapshot, and live tail share one deduper: it must see every delivered record.
    const withLiveDedupe = <E, R>(stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>) =>
      dedupeBodies ? Stream.suspend(() => Stream.map(stream, makeLiveBodyDeduper())) : stream;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;

    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
    });
    yield* threadManagement.ensureLegacyTranscript(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetThreadProjectionError({
            threadId: input.threadId,
            message: `Failed to hydrate migrated thread ${input.threadId}`,
            cause,
          }),
      ),
    );

    const eventStreamFrom = (afterSequence: number) =>
      threadManagement
        .streamStoredEventsFrom({
          threadId: input.threadId,
          afterSequence,
        })
        .pipe(
          Stream.map(threadStreamEventItem),
          coalesceThreadLiveStream,
          Stream.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed while streaming orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );

    const loadReplayThrough = (afterSequence: number, throughSequence: number) =>
      applicationEvents
        .readAgentEvents({
          threadId: input.threadId,
          afterSequence,
          throughSequence,
          limit: THREAD_RESUME_MAX_REPLAY_EVENTS + 1,
          // Downgrades can leave unknown rows; skip them and resume live from highWater so later events survive.
          skipUnknownEventTypes: true,
        })
        .pipe(
          Stream.map((stored) => ({
            kind: "event" as const,
            sequence: stored.sequence,
            event: projectDomainEventForWire(stored.event),
          })),
          Stream.runCollect,
          Effect.map((items) => Array.from(items)),
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed while replaying orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );

    const completionMarker =
      input.requestCompletionMarker === true
        ? Stream.make({ kind: "synchronized" as const })
        : Stream.empty;

    const snapshotThenLive = Effect.fn("ws.orchestrationV2.threadSnapshotThenLive")(function* () {
      const useBoundedSnapshot = shouldUseBoundedThreadSnapshot(input);
      const snapshot = yield* (
        useBoundedSnapshot
          ? threadManagement.getThreadSnapshotWindow(input.threadId, {
              rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
              deferWork: input.acceptDeferredWork === true,
              userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
            })
          : threadManagement.getThreadSnapshot(input.threadId)
      ).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to load orchestration V2 thread ${input.threadId}`,
              cause,
            }),
        ),
      );
      const { snapshotSequence } = snapshot;
      const snapshotItem = useBoundedSnapshot
        ? buildBoundedThreadStreamSnapshot({
            ...snapshot,
            compactTurnItems: input.acceptCompactTurnItems === true,
            dedupeBodies,
            compactIds: input.acceptCompactIds === true,
          })
        : (() => {
            const projection = projectThreadProjectionForWire(snapshot.projection);
            return {
              kind: "snapshot" as const,
              snapshotSequence,
              projection: dedupeBodies ? dedupeSnapshotBodies(projection) : projection,
            };
          })();
      return rpcInitialItems([snapshotItem]).pipe(
        Stream.concat(completionMarker),
        Stream.concat(eventStreamFrom(snapshotSequence)),
        withLiveDedupe,
      );
    });

    // Subscribe before reading persisted events to retain concurrent publishes; clients dedupe overlap by sequence.
    if (input.afterSequence !== undefined) {
      const highWater = yield* applicationEvents.latestAgentSequence(input.threadId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to prepare orchestration V2 thread ${input.threadId} replay`,
              cause,
            }),
        ),
      );
      const prunedThrough = yield* applicationEvents.prunedThroughSequence.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to prepare orchestration V2 thread ${input.threadId} replay`,
              cause,
            }),
        ),
      );
      // An idle thread's cursor sits at its own high-water: nothing was missed, so replay nothing.
      if (
        input.afterSequence > highWater ||
        (input.afterSequence < highWater && input.afterSequence < prunedThrough)
      ) {
        return yield* snapshotThenLive();
      }
      const stats = yield* applicationEvents
        .getAgentReplayStats({
          threadId: input.threadId,
          afterSequence: input.afterSequence,
          throughSequence: highWater,
          maxEvents: THREAD_RESUME_MAX_REPLAY_EVENTS,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed to measure orchestration V2 thread ${input.threadId} replay`,
                cause,
              }),
          ),
        );
      // Bound stored and projected payload bytes separately; neither bounds process memory.
      if (
        stats.eventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
        !isThreadReplayRawPayloadSafe(stats.rawPayloadBytes)
      ) {
        return yield* snapshotThenLive();
      }
      if (stats.hasCreateEvent) {
        const shell = yield* threadManagement.getThreadShell(input.threadId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed to locate recreated orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );
        // Retained creation events may describe deleted threads; replace replay only if a snapshot exists.
        if (shell !== null) return yield* snapshotThenLive();
      }
      const replayed = yield* loadReplayThrough(input.afterSequence, highWater);
      // Pruning publishes its boundary before deleting, so a pass during the read shows up here.
      if (
        input.afterSequence < highWater &&
        input.afterSequence <
          (yield* applicationEvents.prunedThroughSequence.pipe(
            Effect.mapError(
              (cause) =>
                new OrchestrationV2GetThreadProjectionError({
                  threadId: input.threadId,
                  message: `Failed to prepare orchestration V2 thread ${input.threadId} replay`,
                  cause,
                }),
            ),
          ))
      ) {
        return yield* snapshotThenLive();
      }
      // A deleted thread reads as gone: its replay starts at the deletion.
      const deletion = replayed.findLastIndex((item) => item.event.type === "thread.deleted");
      const replay = coalesceLiveUpdatedEvents(
        deletion === -1 ? replayed : replayed.slice(deletion),
      );
      const plan = decideThreadResume({
        afterSequence: input.afterSequence,
        highWater,
        replayEventCount: replay.length,
        replayEncodedBytes: threadReplayEncodedBytes(replay),
      });
      if (plan.mode === "snapshot") {
        return yield* snapshotThenLive();
      }
      return rpcInitialItems(replay).pipe(
        Stream.concat(completionMarker),
        Stream.concat(eventStreamFrom(highWater)),
        withLiveDedupe,
      );
    }

    return yield* snapshotThenLive();
  },
);

export const subscribeOrchestrationV2Shell = Effect.fn("ws.orchestrationV2.subscribeShell")(
  function* (input: {
    readonly afterSequence?: number;
    readonly httpSnapshotFallback?: true;
    readonly knownProjectIdentities?: string;
    readonly requestCompletionMarker?: boolean;
    readonly omitIdleSubagents?: boolean;
    readonly omitOlderSettled?: boolean;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const projectService = yield* ProjectService.ProjectService;
    const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
    let subagentThreadIds = new Set<string>();
    const filterSubagentTranscript = (stored: ApplicationStoredEvent) =>
      shouldPublishShellApplicationEvent(stored, subagentThreadIds);

    const enrichmentChanges = yield* projectEnrichment.subscribeChanges;
    const loadProjectMetadataSnapshot = Effect.fn("ws.orchestrationV2.loadProjectMetadataSnapshot")(
      function* (snapshotSequence: number) {
        const enriched = yield* enrichProjectShells(yield* projects.listShells());
        return {
          snapshot: {
            schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
            snapshotSequence,
            projects: enriched.projects,
            threads: [],
            archivedThreads: [],
          } as OrchestrationV2ShellSnapshot,
          resolvedRepositoryIdentityRoots: enriched.resolvedRepositoryIdentityRoots,
        };
      },
    );
    const loadSnapshot = Effect.fn("ws.orchestrationV2.loadShellSnapshot")(function* () {
      const forSubscriber = yield* loadSubscriberShellSnapshot({
        sql,
        listShellIndex: threadManagement.listActiveShellIndex(),
        readThreads: (threadIds) =>
          threadManagement.readShellSnapshot({
            location: "active",
            ...(threadIds === undefined ? {} : { threadIds }),
          }),
        listProjects: projects.listShells(),
        latestSequence: applicationEvents.latestApplicationSequence,
        options: {
          omitIdleSubagents: input.omitIdleSubagents === true,
          omitOlderSettled: input.omitOlderSettled === true,
        },
      });
      subagentThreadIds = forSubscriber.subagentThreadIds;
      const enriched = yield* enrichProjectShells(forSubscriber.snapshot.projects);
      return {
        snapshot: {
          ...forSubscriber.snapshot,
          projects: enriched.projects,
        } as OrchestrationV2ShellSnapshot,
        resolvedRepositoryIdentityRoots: enriched.resolvedRepositoryIdentityRoots,
      };
    });
    const projectItem = Effect.fn("ws.orchestrationV2.projectShellItem")(function* (
      stored: Extract<ShellApplicationEvent, { readonly aggregateKind: "project" }>,
    ) {
      if (stored.type === "project.deleted") {
        return {
          kind: "project.removed" as const,
          sequence: stored.sequence,
          projectId: stored.aggregateId,
        };
      }
      const project = yield* projectService.getShell(stored.aggregateId);
      return Option.match(project, {
        onNone: () => ({
          kind: "project.removed" as const,
          sequence: stored.sequence,
          projectId: stored.aggregateId,
        }),
        onSome: (value) => ({
          kind: "project.updated" as const,
          sequence: stored.sequence,
          project: value,
        }),
      });
    });

    const projectShellItems = Effect.fn("ws.orchestrationV2.projectShellItems")(function* (
      events: ReadonlyArray<ShellApplicationEvent>,
    ) {
      const coalesced = coalesceShellApplicationEvents(events);
      const threadIds = coalesced.flatMap((stored) =>
        "aggregateKind" in stored ? [] : [stored.event.threadId],
      );
      // A failed batch can't name its thread, so the scalar reads below report which one is bad.
      const batch =
        threadIds.length > 1
          ? yield* threadManagement
              .getShellSnapshot({ threadIds })
              .pipe(Effect.orElseSucceed(() => null))
          : null;
      const batchedShells =
        batch === null
          ? null
          : new Map(
              [...batch.threads, ...batch.archivedThreads].map(
                (shell) => [shell.id, shell] as const,
              ),
            );
      return yield* Effect.forEach(
        coalesced,
        (stored) =>
          Effect.gen(function* () {
            if ("aggregateKind" in stored) {
              return yield* projectItem(stored);
            }
            const threadId = stored.event.threadId;
            const shell =
              batchedShells === null
                ? yield* threadManagement.getThreadShell(threadId)
                : (batchedShells.get(threadId) ?? null);
            return shellStreamItemFromThreadShell({ stored, shell });
          }),
        { concurrency: 8 },
      );
    });

    const toShellStream = <E, R>(stream: Stream.Stream<ShellApplicationEvent, E, R>) =>
      stream.pipe(
        Stream.groupedWithin(512, Duration.millis(50)),
        Stream.mapEffect((events) => projectShellItems(Array.from(events))),
        Stream.flatMap(Stream.fromIterable),
        skipUnchangedThreadShells,
      );

    const liveFrom = (afterSequence: number) =>
      bufferShellLiveStream(
        toShellStream(
          applicationEvents.streamProjectedApplicationEvents({
            afterSequence,
            project: toShellApplicationEvent,
            filter: filterSubagentTranscript,
          }),
        ),
      );

    const enrichmentRefreshes = Stream.fromSubscription(enrichmentChanges).pipe(
      Stream.filter((change) => change.repositoryIdentityResolved),
      Stream.groupedWithin(64, Duration.millis(25)),
      Stream.mapEffect((changes) =>
        Effect.gen(function* () {
          const identities = new Map(
            Array.from(changes, (change) => [
              change.workspaceRoot,
              change.enrichment.repositoryIdentity,
            ]),
          );
          const snapshotSequence = yield* applicationEvents.latestApplicationSequence;
          const changedProjects = (yield* projects.listShells()).flatMap((project) =>
            identities.has(project.workspaceRoot)
              ? [{ ...project, repositoryIdentity: identities.get(project.workspaceRoot) ?? null }]
              : [],
          );
          return shellStreamItemFromEnrichmentRefresh({
            snapshot: {
              schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
              snapshotSequence,
              projects: changedProjects,
              threads: [],
              archivedThreads: [],
            } as OrchestrationV2ShellSnapshot,
            changes: Array.from(changes),
          });
        }),
      ),
    );

    // Subscribe before loading for racing enrichments; initial refresh covers pre-subscription completions and cold HTTP snapshots.
    const completionMarker =
      input.requestCompletionMarker === true
        ? Stream.make({ kind: "synchronized" as const })
        : Stream.empty;
    const initialSnapshotItems = (loaded: {
      readonly snapshot: OrchestrationV2ShellSnapshot;
      readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
    }) =>
      rpcInitialItems(
        shellStreamItemsFromInitialSnapshot({
          snapshot: loaded.snapshot,
          resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
        }),
      );
    const initialEnrichmentItems = (loaded: {
      readonly snapshot: OrchestrationV2ShellSnapshot;
      readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
    }) =>
      rpcInitialItems(
        shellStreamItemsFromResumeSnapshot({
          snapshot: loaded.snapshot,
          resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
        }),
      );
    // Drain initial frames before merging enrichment with live events so marked refreshes cannot precede the initial frame.
    const completionThenLive = (afterSequence: number) =>
      Stream.concat(completionMarker, liveFrom(afterSequence));

    const stream = yield* Effect.gen(function* () {
      if (input.afterSequence === undefined) {
        const loaded = yield* loadSnapshot();
        return composeShellStreamWithEnrichment({
          initial: initialSnapshotItems(loaded),
          tail: completionThenLive(loaded.snapshot.snapshotSequence),
          enrichment: enrichmentRefreshes,
        });
      }

      const snapshotRequired: Stream.Stream<OrchestrationV2ShellStreamItem> = Stream.make({
        kind: "snapshot-required",
      });
      const fromSnapshot =
        input.httpSnapshotFallback === true
          ? Effect.succeed(snapshotRequired)
          : Effect.gen(function* () {
              const loaded = yield* loadSnapshot();
              return composeShellStreamWithEnrichment({
                initial: initialSnapshotItems(loaded),
                tail: completionThenLive(loaded.snapshot.snapshotSequence),
                enrichment: enrichmentRefreshes,
              });
            });
      const highWater = yield* applicationEvents.latestApplicationSequence;
      if (!(yield* canResumeShellFrom(applicationEvents, input.afterSequence, highWater))) {
        return yield* fromSnapshot;
      }

      subagentThreadIds = new Set(yield* threadManagement.listActiveSubagentThreadIds());

      const loaded = yield* loadProjectMetadataSnapshot(highWater);
      // Read before replying: the range is budgeted above, and a prune pass during the read
      // publishes its boundary first, so the recheck below catches deleted rows.
      const replayed = yield* applicationEvents
        .readApplicationEvents({
          afterSequence: input.afterSequence,
          throughSequence: highWater,
          // A row a newer build wrote (e.g. after a downgrade) must not fail
          // every shell resubscribe. The live tail below resumes from
          // highWater, so a dropped row never hides later events.
          skipUnknownEventTypes: true,
        })
        .pipe(Stream.filter(filterSubagentTranscript), Stream.runCollect);
      if (
        input.afterSequence < highWater &&
        input.afterSequence < (yield* applicationEvents.prunedThroughSequence)
      ) {
        return yield* fromSnapshot;
      }
      const replay = toShellStream(Stream.fromIterable(replayed));
      return composeShellStreamWithEnrichment({
        initial: initialEnrichmentItems({
          snapshot: loaded.snapshot,
          resolvedRepositoryIdentityRoots: resumeIdentityRoots({
            projects: loaded.snapshot.projects,
            resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
            knownProjectIdentities: input.knownProjectIdentities,
          }),
        }),
        tail: Stream.concat(Stream.concat(replay, completionMarker), liveFrom(highWater)),
        enrichment: enrichmentRefreshes,
      });
    }).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed to prepare the application shell stream",
            cause,
          }),
      ),
    );

    return stream.pipe(
      dedupeShellEnrichment,
      Stream.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed while streaming the application shell",
            cause,
          }),
      ),
    );
  },
);

const makeWsRpcHandlers = Effect.fn("ws.makeWsRpcHandlers")(function* (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  clientAnalyticsProps: Readonly<Record<string, unknown>>,
  serverBrowser: ServerBrowser.ServerBrowser["Service"],
  reportProfiles: ServerBrowser.ProfileReporter,
  settingsClient: ServerSettings.SettingsClient,
) {
  const currentSessionId = currentSession.sessionId;
  const sql = yield* SqlClient.SqlClient;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const intakeContext = yield* Effect.context<
    | ThreadManagementService.ThreadManagementService
    | ThreadLaunchService.ThreadLaunchService
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
    | DocumentText.DocumentText
  >();
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projectService = yield* ProjectService.ProjectService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const scratchThreadPromotion = yield* ScratchThreadPromotion.ScratchThreadPromotion;
  const eventLoopMonitor = yield* EventLoopMonitor.EventLoopMonitor;
  const threadSearch = yield* ThreadSearch.ThreadSearch;
  const threadNotes = yield* ThreadNoteService;
  const threadDecisions = yield* DecisionService;
  const contextual = yield* ContextualService;
  const pullRequestWatches = yield* LecturnPullRequestWatchService;
  const sagaWorkbench = yield* SagaWorkbenchService;
  const staveAdmission = yield* StaveAdmission.StaveAdmission;
  const staveProjectShells = yield* Effect.serviceOption(StaveProjectShells);
  const forkReadContext = yield* Effect.context<
    | ProjectionStoreV2.ProjectionStoreV2
    | CheckpointStore.CheckpointStore
    | FileSystem.FileSystem
    | Path.Path
    | ProjectStore.ProjectStoreV2
  >();

  const providerSessionsV2 = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const mcpAppRequests = yield* McpAppRequests.McpAppRequests;
  const mcpSignIn = yield* McpSignIn.McpSignIn;
  const analytics = yield* AnalyticsService.AnalyticsService;
  const originProps = clientAnalyticsProps;
  const recordCommandFeatureUsage = (command: OrchestrationV2Command) => {
    const usage = commandFeatureUsage(command);
    return usage === undefined
      ? Effect.void
      : analytics
          .record("feature.used", {
            ...usage,
            ...(originProps.surface === undefined ? {} : { surface: originProps.surface }),
          })
          .pipe(Effect.ignore);
  };
  const recordClientCommandAnalytics = (command: OrchestrationV2Command) => {
    switch (command.type) {
      case "message.dispatch":
        return analytics
          .record("client.turn.requested", originProps)
          .pipe(Effect.ignore, Effect.andThen(recordCommandFeatureUsage(command)));
      case "thread.fork":
        return analytics
          .record("client.thread.forked", {
            ...originProps,
            workspace: command.workspace ?? "inherit",
            atMessage: command.sourceMessageId !== undefined,
          })
          .pipe(Effect.ignore, Effect.andThen(recordCommandFeatureUsage(command)));
      case "thread.import":
        return analytics
          .record("client.thread.imported", {
            ...originProps,
            provider: command.providerInstanceId,
          })
          .pipe(Effect.ignore, Effect.andThen(recordCommandFeatureUsage(command)));
      default:
        return recordCommandFeatureUsage(command);
    }
  };
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const commandOutputHub = yield* CommandOutputHub.CommandOutputHub;
  const threadViewers = yield* ThreadViewers.ThreadViewers;
  const providerSessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
  const workflows = yield* Workflows.Workflows;
  const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
  // The service's messages are built from its own attributes, so they are safe to send.
  const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
    new WorkflowRequestError({ message: error.message });
  const secretRequests = yield* SecretRequests.SecretRequests;
  const feedbackStore = yield* FeedbackStore.FeedbackStore;
  const guestShares = yield* GuestShareService.GuestShareService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const issues = yield* IssueService.IssueService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const issueTrackers = yield* IssueTrackerConnections.IssueTrackerConnections;
  const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
  const pullRequestSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
  const deviceService = yield* DeviceService.DeviceService;
  const deviceHostContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>>();
  const orchestrationEngine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  // RPC client ids are only unique within one socket; terminals share viewers across sockets.
  const terminalViewerPrefix = yield* random.uuidV4();
  const terminalViewerId = (metadata: { readonly client: { readonly id: number } }) =>
    `${terminalViewerPrefix}:${metadata.client.id}`;
  const serverCommandId = (tag: string) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((id) => CommandId.make(`server:${tag}:${id}`)),
    );
  const resolvePullRequestSyncKey = (reference: PullRequestRef) =>
    reference.host !== undefined && reference.repository.includes("/")
      ? Effect.succeed(pullRequestSyncKey(reference))
      : projectService.getShell(reference.projectId).pipe(
          Effect.map((project) =>
            pullRequestSyncKey(reference, Option.getOrUndefined(project)?.repositoryIdentity),
          ),
          Effect.orElseSucceed(() => null),
        );
  const usage = yield* UsageService.UsageService;
  const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
  const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const projectCloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
  const repositoryIdentityResolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
  const agentSessionScanner = yield* AgentSessionScanner.AgentSessionScanner;
  const agentSessionImporter = yield* AgentSessionImporter.AgentSessionImporter;
  const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
  const nativeChildWork = yield* NativeChildWorkQuery.NativeChildWorkQuery;
  const keybindings = yield* Keybindings.Keybindings;
  const featureFlags = yield* FeatureFlags.FeatureFlags;
  const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
  const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
  const remoteOpenTargets = yield* RemoteOpenTargets.RemoteOpenTargets;
  const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const review = yield* ReviewService.ReviewService;
  const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const terminalManager = yield* TerminalManager.TerminalManager;
  const prepareTerminalLaunch = yield* makePrepareTerminalLaunch(threadManagement.getThreadShell);
  const previewManager = yield* PreviewManager.PreviewManager;
  const portDiscovery = yield* PortScanner.PortDiscovery;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const acpRegistryCatalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const acpRegistryRuntimeCoordinator =
    yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
  const acpRegistrySessions = yield* AcpRegistrySessions.AcpRegistrySessions;
  const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
  const providerAuth = yield* ProviderAuthService.ProviderAuthService;
  const providerInstallation = yield* ProviderInstallation.ProviderInstallation;
  const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
  const npmRelease = yield* NpmRelease.NpmRelease;
  const config = yield* ServerConfig.ServerConfig;
  const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  const storageCleanup = yield* StorageCleanup.StorageCleanup;
  const databaseStorage = yield* DatabaseStorage.DatabaseStorage;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const hostEnvironment = yield* HostProcess.Environment;
  const secretResolver = yield* SecretResolver.SecretResolver;
  const peerLinks = yield* PeerLinks.PeerLinks;
  const peerLinkRequests = yield* PeerLinkRequests.PeerLinkRequests;
  const peerThreadRelay = yield* PeerThreadRelay.PeerThreadRelay;
  const peerClientPairing = yield* PeerClientPairing.PeerClientPairing;
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const layoutCommandApprovalWrites =
    yield* LayoutCommandApprovalWrites.LayoutCommandApprovalWrites;
  const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* serverEnvironment.getEnvironmentId;
  const squireSwitch = yield* SquireSwitch.SquireSwitch;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const rpcClientIds = yield* Ref.make(new Set<RpcClientId>());
  yield* Effect.addFinalizer(() =>
    Ref.get(rpcClientIds).pipe(
      Effect.flatMap((clientIds) =>
        Effect.forEach(
          clientIds,
          (clientId) => backgroundPolicy.removeRpcClient(currentSessionId, clientId),
          {
            discard: true,
          },
        ),
      ),
      Effect.ignore,
    ),
  );
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
  const secretCheck = yield* SecretCheck.SecretCheck;
  const otlpEndpointCheck = yield* OtlpEndpointCheck.OtlpEndpointCheck;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const sourceControlRepositories =
    yield* SourceControlRepositoryService.SourceControlRepositoryService;
  const sourceControlSignIn = yield* SourceControlSignIn.SourceControlSignIn;
  const withPullRequestViewer = pullRequests.withRoutingCredential;
  // The panel's reads for a pull request the user opened go out during a rate-limit pause.
  const openedPullRequestRead = Effect.provideService(SourceControlRateLimit.Interactive, true);
  const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
  const sessions = yield* SessionStore.SessionStore;
  const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
  const triage = yield* TriageService.TriageService;
  const hostResources = yield* HostResources.HostResources;
  const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
  const resourceTelemetry = yield* ResourceTelemetry.ResourceTelemetry;
  const relayClient = yield* RelayClient.RelayClient;
  // A webhook URL starts agent runs, so only sessions that may operate
  // see it; read-only sessions still see the task itself.
  const withVisibleWebhookUrls = (result: ScheduledTaskListResult): ScheduledTaskListResult =>
    currentSession.scopes.includes(AuthOrchestrationOperateScope)
      ? result
      : {
          ...result,
          tasks: result.tasks.map(({ webhook: _webhook, ...task }) => task),
        };
  // A project's layout command is its owner's code: only a session that may already run
  // commands on the host has it run from a worktree request.
  const projectCommands: ProjectCommands =
    currentSession.scopes.includes(AuthOrchestrationOperateScope) ||
    currentSession.scopes.includes(AuthTerminalOperateScope)
      ? "permitted"
      : "request-not-permitted";
  const authorizeEffect = <A, E, R>(
    requiredScope: AuthEnvironmentScope,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> =>
    currentSession.scopes.includes(requiredScope)
      ? effect
      : Effect.fail(rpcAuthorizationError(requiredScope));

  const listAcpRegistrySessions = Effect.fn("ws.acpRegistry.listSessions")(function* (
    input: AcpRegistryListSessionsInput,
  ) {
    const project = yield* acpRegistrySessions.project(input.projectId);
    const { instance, manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
    // Only a probed agent advertises listing, so a read never installs or first-starts one.
    const snapshot = yield* instance.snapshot.getSnapshot;
    if (snapshot.nativeSessions?.canList !== true) {
      return yield* new AcpRegistryOperationError({
        reason: "session_list_unsupported",
        message: "The ACP agent does not advertise session listing.",
      });
    }
    const listed = yield* manager.listSessions({
      cwd: project.workspaceRoot,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    });
    const sessions = yield* Effect.forEach(
      listed.sessions,
      (session) => {
        const idInput = {
          driver: instance.driverKind,
          instanceId: input.instanceId,
          sessionId: session.sessionId,
        };
        return acpRegistrySessions.findOwner(idInput).pipe(
          Effect.flatMap((owner) => {
            const threadId = owner ?? AcpRegistrySessions.importedThreadId(idInput);
            return threadManagement.getThreadShell(threadId).pipe(
              Effect.map((thread) => ({
                ...session,
                importedThreadId: thread === null ? null : threadId,
                ...(thread !== null &&
                AgentSessionImporter.isNativeHistoryPending({
                  historyOrigin: thread.historyOrigin,
                  hasRun: thread.latestRunId !== null,
                })
                  ? { nativeHistoryPending: true }
                  : {}),
              })),
              Effect.mapError(
                (cause) =>
                  new AcpRegistryOperationError({
                    reason: "session_import_failed",
                    message: "Could not inspect existing imported ACP sessions.",
                    cause,
                  }),
              ),
            );
          }),
        );
      },
      { concurrency: 16 },
    );
    return { ...listed, sessions };
  });

  const deleteAcpRegistrySession = Effect.fn("ws.acpRegistry.deleteSession")(function* (
    input: AcpRegistryDeleteSessionInput,
  ) {
    return yield* acpRegistryRuntimeCoordinator.withSessionMutation(
      Effect.gen(function* () {
        const project = yield* acpRegistrySessions.project(input.projectId);
        const { instance, manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
        const snapshot = yield* instance.snapshot.getSnapshot;
        if (snapshot.nativeSessions?.canDelete !== true) {
          return yield* new AcpRegistryOperationError({
            reason: "session_delete_unsupported",
            message: "The ACP agent does not advertise session deletion.",
          });
        }
        const idInput = {
          driver: instance.driverKind,
          instanceId: input.instanceId,
          sessionId: input.sessionId,
        };
        const threadId =
          (yield* acpRegistrySessions.findOwner(idInput)) ??
          AcpRegistrySessions.importedThreadId(idInput);
        const importedThread = yield* threadManagement.getThreadShell(threadId).pipe(
          Effect.mapError(
            (cause) =>
              new AcpRegistryOperationError({
                reason: "session_delete_failed",
                message: "Could not inspect the imported ACP session mapping.",
                cause,
              }),
          ),
        );
        if (importedThread !== null) {
          return yield* new AcpRegistryOperationError({
            reason: "session_delete_failed",
            message: "Delete the imported Lecturn thread before deleting its native ACP session.",
          });
        }
        yield* manager.deleteSession({
          cwd: project.workspaceRoot,
          sessionId: input.sessionId,
        });
        return { deleted: true } as const;
      }),
    );
  });

  const listAcpRegistryProviders = Effect.fn("ws.acpRegistry.listProviders")(function* (
    input: AcpRegistryListProvidersInput,
  ) {
    const project = yield* acpRegistrySessions.project(input.projectId);
    const { instance, manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
    const snapshot = yield* instance.snapshot.getSnapshot;
    if (snapshot.configurableProviders !== true) {
      return yield* new AcpRegistryOperationError({
        reason: "providers_unsupported",
        message: "The ACP agent does not advertise provider configuration.",
      });
    }
    return yield* manager.listProviders(project.workspaceRoot);
  });

  const setAcpRegistryProvider = Effect.fn("ws.acpRegistry.setProvider")(function* (
    input: AcpRegistrySetProviderInput,
  ) {
    const project = yield* acpRegistrySessions.project(input.projectId);
    const { manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
    if (input.headers !== undefined && Object.keys(input.headers).length > 32) {
      return yield* new AcpRegistryOperationError({
        reason: "provider_configuration_failed",
        message: "ACP provider configuration accepts at most 32 headers.",
      });
    }
    const listed = yield* manager.listProviders(project.workspaceRoot);
    const provider = listed.providers.find(
      (candidate) => candidate.providerId === input.providerId,
    );
    if (provider === undefined || !provider.supported.includes(input.apiType)) {
      return yield* new AcpRegistryOperationError({
        reason: "provider_configuration_failed",
        message: `Provider ${input.providerId} does not support ${input.apiType}.`,
      });
    }
    yield* providerSessionManager.closeInstance(input.instanceId).pipe(
      Effect.mapError(
        (cause) =>
          new AcpRegistryOperationError({
            reason: "provider_configuration_failed",
            message: "Could not stop live sessions before updating the ACP provider.",
            cause,
          }),
      ),
    );
    yield* manager.setProvider({
      cwd: project.workspaceRoot,
      providerId: input.providerId,
      apiType: input.apiType,
      baseUrl: input.baseUrl,
      ...(input.headers === undefined ? {} : { headers: input.headers }),
    });
    yield* providerRegistry.refreshInstance(input.instanceId);
    return { configured: true } as const;
  });

  const disableAcpRegistryProvider = Effect.fn("ws.acpRegistry.disableProvider")(function* (
    input: AcpRegistryDisableProviderInput,
  ) {
    const project = yield* acpRegistrySessions.project(input.projectId);
    const { manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
    const listed = yield* manager.listProviders(project.workspaceRoot);
    const provider = listed.providers.find(
      (candidate) => candidate.providerId === input.providerId,
    );
    if (provider === undefined || provider.required) {
      return yield* new AcpRegistryOperationError({
        reason: "provider_configuration_failed",
        message:
          provider === undefined
            ? `Provider ${input.providerId} was not advertised by the ACP agent.`
            : `Provider ${input.providerId} is required and cannot be disabled.`,
      });
    }
    yield* providerSessionManager.closeInstance(input.instanceId).pipe(
      Effect.mapError(
        (cause) =>
          new AcpRegistryOperationError({
            reason: "provider_configuration_failed",
            message: "Could not stop live sessions before disabling the ACP provider.",
            cause,
          }),
      ),
    );
    yield* manager.disableProvider({
      cwd: project.workspaceRoot,
      providerId: input.providerId,
    });
    yield* providerRegistry.refreshInstance(input.instanceId);
    return { disabled: true } as const;
  });
  const loadAuthAccessSnapshot = () =>
    Effect.all({
      pairingLinks: serverAuth.listPairingLinks(),
      clientSessions: serverAuth.listClientSessions(currentSessionId),
      connectDevices: serverAuth.listConnectDevices(),
    }).pipe(
      Effect.mapError(
        (error) =>
          new AuthAccessStreamError({
            message: error.message,
          }),
      ),
    );

  // Workspace snapshots name every folder a provider scanned, so these sessions get one only
  // for the folder they ask about, which app authorization has checked.
  const appSubject = parseAppSubject(currentSession.subject);
  const isAppSession = appSubject !== null;

  /** An embed sends a message back as it was shown it, so the thread's own copy fills the ids in. */
  const withStoredMentionIds = <Message extends object>(threadId: ThreadId, message: Message) =>
    isAppSession && OutsideView.hasWithheldMention(message)
      ? threadManagement
          .getThreadProjection(threadId)
          .pipe(
            Effect.map(({ messages, visibleTurnItems }) =>
              OutsideView.withMentionIds(message, [
                ...messages,
                ...visibleTurnItems.map((row) => row.item),
              ]),
            ),
          )
      : Effect.succeed(message);
  const dispatchWithMentionIds = (
    command: OrchestrationV2Command,
    sender: Parameters<typeof ThreadMessageIntake.dispatchCommand>[1],
  ) =>
    command.type === "message.dispatch" || command.type === "queued-run.edit"
      ? withStoredMentionIds(command.threadId, command).pipe(
          Effect.flatMap((restored) => ThreadMessageIntake.dispatchCommand(restored, sender)),
        )
      : ThreadMessageIntake.dispatchCommand(command, sender);
  const launchWithMentionIds = (input: ThreadLaunchService.ThreadLaunchInput) =>
    input.threadId === undefined || input.initialMessage === undefined
      ? ThreadMessageIntake.launchThread(input)
      : withStoredMentionIds(input.threadId, input.initialMessage).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2ThreadLaunchError({
                commandId: input.commandId,
                projectId: input.projectId,
                message: "Failed to read the thread",
                cause,
              }),
          ),
          Effect.flatMap((initialMessage) =>
            ThreadMessageIntake.launchThread({ ...input, initialMessage }),
          ),
        );

  const loadServerConfig = Effect.fn("ws.loadServerConfig")(function* (options: {
    readonly usageLimitsCommand: boolean;
    readonly workspaceSnapshotsOnDemand: boolean;
    readonly deferNetworkDiscovery: boolean;
    readonly catalogsPerCwd?: ReadonlySet<string>;
    readonly catalogDigests?: boolean;
  }) {
    const keybindingsConfig = yield* keybindings.loadConfigState;
    const currentProviders = yield* providerRegistry.getProviders;
    const commandProviders = options.usageLimitsCommand
      ? withUsageLimitsCommands(currentProviders, yield* usageLimitSources.current)
      : currentProviders;
    const providers =
      options.workspaceSnapshotsOnDemand || isAppSession
        ? withoutWorkspaceSnapshots(
            commandProviders,
            options.catalogsPerCwd,
            options.catalogDigests,
          )
        : commandProviders;
    const settings = ServerSettings.redactServerSettingsForClient(
      yield* serverSettings.getSettings,
      settingsClient,
    );
    const environment = yield* serverEnvironment.getDescriptor;
    const auth = yield* serverAuth.getDescriptor();
    const scratchWorkspaceRoot = yield* managedFolders.scratchRoot;
    const lastEventLoopStall = yield* eventLoopMonitor.latestNoticeableStall;
    const discovery = yield* resolveOpenDiscoveryForConfig({
      editors: externalLauncher.resolveAvailableEditors(),
      fileManagerRevealKind: externalLauncher.resolveFileManagerRevealKind(),
      remoteOpenTargets: options.deferNetworkDiscovery
        ? Effect.succeed([])
        : remoteOpenTargets.resolveTargets(),
      directEndpoints: options.deferNetworkDiscovery
        ? directEndpoints.resolveAvailable()
        : directEndpoints.resolve(),
    });

    return {
      environment,
      auth,
      cwd: config.cwd,
      hostname: yield* HostProcess.Hostname,
      keybindingsConfigPath: config.keybindingsConfigPath,
      keybindings: keybindingsConfig.keybindings,
      issues: keybindingsConfig.issues,
      providers,
      ...discovery,
      observability: {
        logsDirectoryPath: config.logsDir,
        localTracingEnabled: true,
        ...(config.otlpTracesUrl !== undefined
          ? {
              otlpTracesUrl: config.otlpTracesUrl,
              otlpTracesSource: config.otlpTracesSource,
              otlpTracesVariable: config.otlpTracesVariable,
            }
          : {}),
        otlpTracesEnabled: config.otlpTracesUrl !== undefined,
        ...(config.otlpMetricsUrl !== undefined
          ? {
              otlpMetricsUrl: config.otlpMetricsUrl,
              otlpMetricsSource: config.otlpMetricsSource,
              otlpMetricsVariable: config.otlpMetricsVariable,
            }
          : {}),
        otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
        ...(config.otlpLogsUrl !== undefined
          ? {
              otlpLogsUrl: config.otlpLogsUrl,
              otlpLogsSource: config.otlpLogsSource,
              otlpLogsVariable: config.otlpLogsVariable,
            }
          : {}),
        otlpLogsEnabled: config.otlpLogsUrl !== undefined,
        relayTracingAllowed: RelayTracing.allowedFor(hostEnvironment, serverSettings.managedPolicy),
      },
      settings,
      // Lecturn: connected apps and embeds get no administrator policy document.
      ...(serverSettings.managedPolicy === undefined || isAppSession
        ? {}
        : { managedPolicy: serverSettings.managedPolicy }),
      shellResumeCompletionMarker: true,
      // Lecturn: app and embed sessions cannot call getThreadFamily or getOlderSettledThreads,
      // so their shells stay whole.
      ...(!isAppSession
        ? { shellThreadFamilies: true, threadLinkMetadata: true, shellOlderSettled: true }
        : {}),
      threadResumeCompletionMarker: true,
      threadSnapshotPagination: true,
      threadFind: true,
      threadFindProgressive: true,
      secretProviderSettings: true,
      secretReferences: true,
      secretRequestReferences: true,
      featureFlags: {
        secretProviders: featureFlags.secretProviders,
        tanstackSource: featureFlags.tanstackSource,
      },
      ...Option.match(scratchWorkspaceRoot, {
        onNone: () => ({}),
        onSome: (root) => ({ scratchWorkspaceRoot: root }),
      }),
      newProjectsRoot: managedFolders.namedProjectsRoot,
      ...(lastEventLoopStall === undefined ? {} : { lastEventLoopStall }),
      serverTime: DateTime.formatIso(yield* DateTime.now),
    };
  });

  const refreshGitStatus = (cwd: string) =>
    vcsStatusBroadcaster
      .refreshStatus(cwd)
      .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

  const admitStaveWorktreeRpc = (
    operation: string,
    intent: Extract<StaveAdmission.StaveAdmissionIntent, "vcs.createWorktree" | "pr.prepare">,
    cwd: string,
  ) =>
    Option.isNone(staveProjectShells)
      ? Effect.void
      : checkStaveWorktreeRpcOwnership(staveProjectShells.value, staveAdmission, {
          operation,
          intent,
          cwd,
        });

  // Lecturn: a thread in a Stave space works in the space, so no repository worktree is added there.
  const admitTaskFolderRepository = Effect.fnUntraced(
    function* (threadId: ThreadId) {
      const thread = yield* threadManagement.getThreadShell(threadId);
      const project =
        thread === null ? Option.none() : yield* projectService.getShell(thread.projectId);
      if (Option.isNone(project)) {
        return yield* new TaskFolderError({
          operation: "add-repository",
          detail: "The thread's project was not found.",
        });
      }
      yield* admitStaveWorktreeRpc(
        "ws.workspaceAddTaskFolderRepository",
        "vcs.createWorktree",
        project.value.workspaceRoot,
      );
    },
    Effect.mapError((cause) =>
      cause._tag === "TaskFolderError"
        ? cause
        : new TaskFolderError({
            operation: "add-repository",
            detail:
              cause._tag === "GitCommandError"
                ? cause.detail
                : "Failed to read the thread's project.",
            cause,
          }),
    ),
  );

  // Stave reads live in their own module. RpcInstrumentation traces them in the
  // group middleware and RpcScopeAuthorization checks their scopes like any RPC.
  const staveRpcHandlers = yield* makeStaveRpcHandlers();
  const appsRpcHandlers = yield* AppsRpcHandlers.make(currentSession);
  // Lecturn: Squire RPCs refuse `disabled_by_server` while the Squires switch is off.
  const squireRpcHandlers = yield* SquireRpcHandlers.make();

  const getOrchestrationV2ArchivedShellSnapshot = Effect.gen(function* () {
    const { threads, projects, snapshotSequence } = yield* loadShellSnapshotParts({
      sql,
      readThreads: threadManagement.readShellSnapshot({ location: "archive" }),
      listProjects: projectStore.listShells(),
      latestSequence: applicationEvents.latestApplicationSequence,
    });
    return {
      schemaVersion: threads.schemaVersion,
      snapshotSequence,
      projects,
      threads: threads.archivedThreads,
    } as const;
  }).pipe(
    Effect.flatMap((snapshot) =>
      enrichProjectShells(snapshot.projects).pipe(
        Effect.map(({ projects }) => ({ ...snapshot, projects })),
      ),
    ),
    Effect.mapError(
      (cause) =>
        new OrchestrationV2GetShellSnapshotError({
          message: "Failed to load archived thread snapshot",
          cause,
        }),
    ),
  );

  // Rows the shell can omit, read with the same snapshot sequence the shell uses.
  const readOmittableShellRows = Effect.fn("ws.orchestrationV2.readOmittableShellRows")(function* (
    options: { readonly familyOf: ThreadId },
    message: string,
  ) {
    const { threads, snapshotSequence } = yield* loadShellSnapshotParts({
      sql,
      readThreads: threadManagement.readShellSnapshot({ location: "active", ...options }),
      listProjects: Effect.succeed([]),
      latestSequence: applicationEvents.latestApplicationSequence,
    }).pipe(
      Effect.mapError((cause) => new OrchestrationV2GetShellSnapshotError({ message, cause })),
    );
    return { snapshotSequence, threads: threads.threads };
  });

  const mutateProject = Effect.fn("ws.projects.mutate")(function* (mutation: ProjectMutation) {
    // Lecturn: a delete carries the client's Stave teardown choices; the
    // project service binds the space identity of the row it deletes.
    if (
      mutation.type === "project.delete" &&
      (mutation.staveSagaRemoveConfirmed !== undefined || mutation.staveSagaTeardown !== undefined)
    ) {
      return yield* projectService
        .delete({
          commandId: mutation.commandId,
          projectId: mutation.projectId,
          ...(mutation.force === undefined ? {} : { force: mutation.force }),
          stave: {
            ...(mutation.staveSagaRemoveConfirmed === undefined
              ? {}
              : { staveSagaRemoveConfirmed: mutation.staveSagaRemoveConfirmed }),
            ...(mutation.staveSagaTeardown === undefined
              ? {}
              : { staveSagaTeardown: mutation.staveSagaTeardown }),
          },
        })
        .pipe(
          Effect.tap(() => projectCloneTracker.discard(mutation.projectId)),
          Effect.uninterruptible,
        );
    }
    return yield* mutateProjectWithClone(projectService, projectCloneTracker, mutation);
  });

  const handlers = ServerWsRpcGroup.of({
    ...staveRpcHandlers,
    ...appsRpcHandlers,
    ...squireRpcHandlers,
    [WS_METHODS.contextualStatus]: (input) =>
      contextual
        .status(input)
        .pipe(Effect.map(AppStreamFilter.filterContextualStatusForSubject(currentSession.subject))),
    [WS_METHODS.contextualProjectSettings]: (input) => contextual.projectSettings(input),
    [WS_METHODS.contextualUpdateProjectSettings]: (input) =>
      contextual.updateProjectSettings(input),
    [WS_METHODS.contextualUpdateThreadSettings]: (input) => contextual.updateThreadSettings(input),
    [WS_METHODS.contextualRefresh]: (input) => contextual.refresh(input),
    [WS_METHODS.contextualExclude]: (input) => contextual.exclude(input),
    [WS_METHODS.contextualPreparationAction]: (input) => contextual.preparationAction(input),
    [WS_METHODS.contextualDisclosures]: (input) => contextual.disclosures(input),
    [WS_METHODS.contextualConflicts]: (input) => contextual.conflicts(input),
    [WS_METHODS.contextualResolveConflict]: (input) => contextual.resolveConflict(input),
    [WS_METHODS.contextualGroup]: (input) => contextual.group(input),
    [WS_METHODS.contextualMutateGroup]: (input) => contextual.mutateGroup(input),
    [WS_METHODS.contextualUndoGroup]: (input) => contextual.undoGroup(input),
    [WS_METHODS.contextualSources]: (input) => contextual.sources(input),
    [WS_METHODS.contextualConfigureSources]: (input) => contextual.configureSources(input),
    [WS_METHODS.contextualCaptureStatus]: (_input) => contextual.captureStatus(),
    [WS_METHODS.contextualSetCapture]: (input) => contextual.setCapture(input),
    [WS_METHODS.contextualInspect]: (input) => contextual.inspect(input),
    [WS_METHODS.contextualEvidence]: (input) => contextual.evidence(input),
    [WS_METHODS.contextualExport]: (input) => contextual.export(input),
    [WS_METHODS.contextualForget]: (input) => contextual.forget(input),
    // Clients that predate `features` decode feature ids as a closed list.
    [WS_METHODS.extensionsFundingStatus]: ({ features, ...input }) =>
      contextual
        .fundingStatus(input)
        .pipe(Effect.map((status) => extensionFundingFor(status, features))),
    [WS_METHODS.extensionsFunding]: ({ features, ...input }) =>
      contextual.funding(input).pipe(Effect.map((result) => extensionFundingFor(result, features))),
    [WS_METHODS.contextualSubscribe]: (input) => contextual.subscribe(input),
    [WS_METHODS.threadDecisionsFundingStatus]: () => threadDecisions.fundingStatus,
    [WS_METHODS.threadDecisionsFunding]: (input) => threadDecisions.funding(input),
    [WS_METHODS.threadDecisionsList]: (input) => threadDecisions.list(input),
    [WS_METHODS.threadDecisionsGet]: (input) => threadDecisions.get(input),
    [WS_METHODS.threadDecisionsMutate]: (input) => threadDecisions.mutate(input),
    [WS_METHODS.threadDecisionsSettings]: (input) => threadDecisions.settings(input),
    [WS_METHODS.threadDecisionsStatus]: (input) => threadDecisions.status(input),
    [WS_METHODS.threadDecisionsSourceWindow]: (input) => threadDecisions.sourceWindow(input),
    [WS_METHODS.threadDecisionsScan]: (input) => threadDecisions.scan(input),
    [WS_METHODS.threadDecisionsExport]: (input) => threadDecisions.export(input),
    [WS_METHODS.threadDecisionsSubscribe]: () => threadDecisions.changes,
    [WS_METHODS.threadNotesList]: (input) => threadNotes.list(input),
    [WS_METHODS.threadNotesCreate]: (input) => threadNotes.create(input),
    [WS_METHODS.threadNotesUpdate]: (input) => threadNotes.update(input),
    [WS_METHODS.threadNotesDelete]: (input) => threadNotes.delete(input),
    [WS_METHODS.pullRequestWatchList]: (input) => pullRequestWatches.list(input),
    [WS_METHODS.pullRequestWatchTrack]: (input) =>
      pullRequestWatches.track(input, currentSession.subject),
    [WS_METHODS.pullRequestWatchCommand]: (input) =>
      pullRequestWatches.command(input, currentSession.subject),
    [WS_METHODS.pullRequestWatchConfigure]: (input) => pullRequestWatches.configure(input),
    [WS_METHODS.sagaWorkbenchGetSnapshot]: (input) => sagaWorkbench.getSnapshot(input),
    [WS_METHODS.sagaWorkbenchGetEvidence]: (input) => sagaWorkbench.getEvidence(input),
    [WS_METHODS.sagaWorkbenchGetActivity]: (input) => sagaWorkbench.getActivity(input),
    [WS_METHODS.sagaWorkbenchConfigure]: (input) => sagaWorkbench.configure(input, currentSession),
    [WS_METHODS.sagaWorkbenchSetStage]: (input) => sagaWorkbench.setStage(input, currentSession),
    [WS_METHODS.sagaWorkbenchApprove]: (input) => sagaWorkbench.approve(input, currentSession),
    [WS_METHODS.sagaWorkbenchComplete]: (input) => sagaWorkbench.complete(input, currentSession),
    [WS_METHODS.sagaWorkbenchReopen]: (input) => sagaWorkbench.reopen(input, currentSession),
    [WS_METHODS.sagaWorkbenchSummarize]: (input) => sagaWorkbench.summarize(input, currentSession),
    [ORCHESTRATION_V2_WS_METHODS.previewCheckpointRevert]: (input) =>
      previewCheckpointRevert(input).pipe(Effect.provide(forkReadContext)),
    [WS_METHODS.externalSessionsList]: (input) =>
      listExternalSessions(input).pipe(
        Effect.provideService(ProviderInstanceRegistry.ProviderInstanceRegistry, providerInstances),
        Effect.provideService(SqlClient.SqlClient, sql),
      ),
    [WS_METHODS.cloudCreateManualLinkProof]: (input) => createManualCloudLinkProof(input),
    [WS_METHODS.cloudApplyManualRelayConfig]: (input) => applyManualCloudRelayConfig(input),
    [WS_METHODS.issuesList]: (input) => issues.list(input),
    [WS_METHODS.issuesDetail]: (input) => issues.detail(input),
    [WS_METHODS.issuesComments]: (input) => issues.comments(input),
    [WS_METHODS.issuesTemplates]: (input) => issues.templates(input),
    [WS_METHODS.issuesCandidates]: (input) => issues.candidates(input),
    [WS_METHODS.issuesLinkedThreads]: (input) => threadIssues.linkedThreads(input),
    [WS_METHODS.issuesCreate]: (input) => issues.create(input),
    [WS_METHODS.issuesComment]: (input) => issues.comment(input),
    [WS_METHODS.issuesUpdate]: (input) => issues.update(input),
    [WS_METHODS.issuesSetState]: (input) => issues.setState(input),
    [WS_METHODS.issuesReact]: (input) => issues.react(input),
    [WS_METHODS.issueTrackersList]: () => issueTrackers.list,
    [WS_METHODS.issueTrackersConnect]: (input) => issueTrackers.connect(input),
    [WS_METHODS.issueTrackersBindProject]: (input) => issueTrackers.bindProject(input),
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command) =>
      Effect.annotateCurrentSpan({
        "orchestration_v2.command_id": command.commandId,
        "orchestration_v2.command_type": command.type,
        "orchestration_v2.thread_id":
          command.type === "thread.fork" || command.type === "thread.merge_back"
            ? command.targetThreadId
            : command.type === "delegated_task.request" ||
                command.type === "delegated_task.wake-policy" ||
                command.type === "delegated_task.completion-delivery.acknowledge" ||
                command.type === "delegated_task.completion-delivery.dispose" ||
                command.type === "thread.created.record"
              ? command.parentThreadId
              : command.threadId,
        ...(command.type === "thread.fork" || command.type === "thread.merge_back"
          ? { "orchestration_v2.source_thread_id": command.sourceThreadId }
          : {}),
      }).pipe(
        Effect.andThen(
          rejectWhenThreadForkingDisabled(config.threadForkingEnabled, command).pipe(
            Effect.andThen(
              startup
                .enqueueCommand(
                  (command.type === "prepared-run.retry"
                    ? threadLaunch.retryPreparation(command)
                    : dispatchWithMentionIds(
                        ThreadManagementService.withCreationProvenance(command, {
                          createdBy: "user",
                          creationSource:
                            "creationSource" in command ? command.creationSource : "web",
                        }),
                        {
                          managesProviders:
                            currentSession.scopes.includes(AuthProvidersManageScope),
                        },
                      )
                  ).pipe(Effect.provide(intakeContext)),
                )
                .pipe(
                  Effect.tap((result) =>
                    result.replayed ? Effect.void : recordClientCommandAnalytics(command),
                  ),
                  Effect.map((result) => ({ sequence: result.sequence })),
                  Effect.mapError((cause) => {
                    if (cause._tag === "EnvironmentAuthorizationError") return cause;
                    const threadImportFailure =
                      command.type === "thread.import" ? findThreadImportFailure(cause) : undefined;
                    const detail =
                      threadImportFailure === undefined
                        ? userFacingDispatchErrorMessage(cause)
                        : describeThreadImportFailure(threadImportFailure);
                    return new OrchestrationV2DispatchCommandError({
                      commandId: command.commandId,
                      commandType: command.type,
                      message: detail ?? "Failed to dispatch orchestration V2 command",
                      ...(detail === undefined ? {} : { detail }),
                      ...(threadImportFailure === undefined ? {} : { threadImportFailure }),
                      cause,
                    });
                  }),
                ),
            ),
          ),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: (input) => threadManagement.stopWorkflow(input),
    [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: (input) =>
      threadManagement.forceStopThread(input),
    [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: (input) =>
      readWorkflowScript({ scriptPath: input.scriptPath }),
    [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: (input) =>
      nativeChildWork.getNativeChildWork(input),
    [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input) =>
      threadManagement.getTurnItem(input).pipe(
        Effect.map(AppStreamFilter.filterTurnItemForSubject(currentSession.subject, environmentId)),
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: "Failed to load turn item",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: (input) =>
      checkpointDiffQuery.getTurnDiff(input).pipe(
        Effect.map(AppStreamFilter.filterTurnDiffForSubject(currentSession.subject)),
        Effect.mapError(
          (cause) =>
            new OrchestrationGetTurnDiffError({
              message: "Failed to load turn diff",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: (input) =>
      checkpointDiffQuery.getFullThreadDiff(input).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationGetFullThreadDiffError({
              message: "Failed to load full thread diff",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.searchThread]: (input) =>
      threadManagement
        .searchThread(input)
        .pipe(Effect.mapError((cause) => new OrchestrationV2SearchThreadError({ cause }))),
    [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: (input) =>
      threadManagement
        .searchThreadStream(input)
        .pipe(Stream.mapError((cause) => new OrchestrationV2SearchThreadError({ cause }))),
    [ORCHESTRATION_V2_WS_METHODS.searchThreads]: (input) =>
      ThreadSearch.searchThreadsWithOlderSettledRows({
        request: input,
        search: threadSearch.search,
        searchOlderSettled: threadSearch.searchOlderSettled,
        sql,
        readThreads: (threadIds) =>
          threadManagement.readShellSnapshot({ location: "active", threadIds }),
        latestSequence: applicationEvents.latestApplicationSequence,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationSearchThreadsError({
              message: "Failed to search threads",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: (_input) =>
      getOrchestrationV2ArchivedShellSnapshot,
    [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input) =>
      readOmittableShellRows({ familyOf: input.threadId }, "Failed to load the thread family"),
    [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: (input) =>
      threadManagement.getThreadLinkMetadata(input.threadIds).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetShellSnapshotError({
              message: "Failed to load thread link metadata",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: (input) =>
      threadManagement.getThreadTitles(input.threadIds).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetShellSnapshotError({
              message: "Failed to load thread titles",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: (input) =>
      loadOlderSettledThreadsPage({
        sql,
        listThreads: threadManagement.listOlderSettledThreads(input),
        readThreads: (threadIds) =>
          threadManagement.readShellSnapshot({ location: "active", threadIds }),
        latestSequence: applicationEvents.latestApplicationSequence,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetShellSnapshotError({
              message: "Failed to load older settled threads",
              cause,
            }),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: (input) =>
      // Lecturn: the rule vcsRemoveWorktree refuses by, so clients never offer a refused removal.
      readWorktreeUse(input.worktreePath).pipe(
        Effect.map(({ threadIds, owner }) => ({ threadIds, heldByWorkspace: owner !== null })),
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetShellSnapshotError({
              message: "Failed to load the worktree's threads",
              cause,
            }),
        ),
        Effect.provide(forkReadContext),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(
          // Pre-pagination clients still call this compatibility endpoint.
          // Keep stale clients from materializing an unbounded transcript.
          threadManagement
            .getThreadSnapshotWindow(input.threadId, {
              rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
            })
            .pipe(
              Effect.map(
                (snapshot) =>
                  buildBoundedThreadProjection({
                    projection: projectThreadProjectionForWire(snapshot.projection),
                    snapshotSequence: snapshot.snapshotSequence,
                  }).projection,
              ),
              Effect.map(
                AppStreamFilter.filterThreadProjectionForSubject(
                  currentSession.subject,
                  environmentId,
                ),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationV2GetThreadProjectionError({
                    threadId: input.threadId,
                    message: `Failed to load orchestration V2 thread ${input.threadId}`,
                    cause,
                  }),
              ),
            ),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.launchThread]: (input) =>
      Effect.annotateCurrentSpan({
        "orchestration_v2.command_id": input.commandId,
        "orchestration_v2.project_id": input.projectId,
      }).pipe(
        Effect.andThen(
          startup
            .enqueueCommand(
              threadLaunch
                .checkWorktreeBase({
                  commandId: input.commandId,
                  projectId: input.projectId,
                  workspaceStrategy: input.workspaceStrategy,
                })
                .pipe(
                  Effect.andThen(
                    launchWithMentionIds({
                      commandId: input.commandId,
                      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
                      ...(input.reuseExistingThread === undefined
                        ? {}
                        : { reuseExistingThread: input.reuseExistingThread }),
                      projectId: input.projectId,
                      title: input.title,
                      ...(input.generateTitle === undefined
                        ? {}
                        : { generateTitle: input.generateTitle }),
                      modelSelection: input.modelSelection,
                      runtimeMode: input.runtimeMode,
                      interactionMode: input.interactionMode,
                      workspaceStrategy: input.workspaceStrategy,
                      ...(input.initialMessage === undefined
                        ? {}
                        : {
                            initialMessage: {
                              ...(input.initialMessage.messageId === undefined
                                ? {}
                                : { messageId: input.initialMessage.messageId }),
                              text: input.initialMessage.text,
                              attachments: input.initialMessage.attachments,
                              ...(input.initialMessage.context === undefined
                                ? {}
                                : { context: input.initialMessage.context }),
                            },
                          }),
                      ...(input.contextual === undefined ? {} : { contextual: input.contextual }),
                      createdBy: "user",
                      creationSource: input.creationSource ?? "web",
                    }),
                  ),
                  Effect.provide(intakeContext),
                ),
            )
            .pipe(
              // A resumed launch is a retry of one already counted.
              Effect.tap((result) =>
                result.resumed
                  ? Effect.void
                  : analytics
                      .record("client.thread.started", {
                        ...originProps,
                        workspaceStrategy: input.workspaceStrategy.type,
                      })
                      .pipe(
                        Effect.andThen(
                          input.initialMessage === undefined
                            ? Effect.void
                            : analytics.record("client.turn.requested", originProps),
                        ),
                        Effect.ignore,
                      ),
              ),
              Effect.map((result) => ({
                ...result,
                projection: AppStreamFilter.filterThreadProjectionForSubject(
                  currentSession.subject,
                  environmentId,
                )(projectThreadProjectionForWire(result.projection)),
              })),
              Effect.catchTags({
                AttachmentClaimError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
                ThreadLaunchError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    // Lecturn: a Stave worktree refusal explains itself.
                    message: findHookRejectionReason(cause) ?? "Failed to launch thread",
                    cause,
                  }),
                ServerRuntimeStartupError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: "Failed to launch thread",
                    cause,
                  }),
                ThreadManagementProviderInstanceDisabledError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
                ThreadLaunchBaseRefError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
                ThreadLaunchBranchExistsError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
                ThreadLaunchBranchConflictError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
                ThreadLaunchWorktreeRefusedError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.reason,
                    cause,
                  }),
                ThreadLaunchNotRepositoryError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
                TaskFolderError: (cause) =>
                  new OrchestrationV2ThreadLaunchError({
                    commandId: input.commandId,
                    projectId: input.projectId,
                    message: cause.message,
                    cause,
                  }),
              }),
            ),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: (input) =>
      Stream.unwrap(
        subscribeOrchestrationV2Shell(
          // Lecturn: app sessions cannot page older settled threads, so their shells stay whole.
          parseAppSubject(currentSession.subject) === null
            ? input
            : { ...input, omitOlderSettled: false },
        ),
      ).pipe(AppStreamFilter.filterShellStream(currentSession)),
    [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input) =>
      Stream.unwrap(
        Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
          Effect.andThen(threadViewers.view(input.threadId)),
          Effect.andThen(subscribeOrchestrationV2Thread(input)),
        ),
      ).pipe(AppStreamFilter.filterThreadStream(currentSession, environmentId)),
    [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: (input) =>
      Stream.unwrap(
        Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
          Effect.as(commandOutputHub.subscribe(input)),
        ),
      ),
    [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: (input) =>
      providerSessionManager.subscribePromptSuggestion(input.threadId),
    [WS_METHODS.workflowsSubscribe]: (input) =>
      input.changes === true ? workflows.watch : Workflows.wholeLists(workflows.watch),
    [WS_METHODS.workflowsCounts]: (_input) => workflows.counts,
    [WS_METHODS.workflowsGet]: (input) =>
      workflows.get(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsAnswer]: (input) =>
      serverAuth.listClientSessions(currentSessionId).pipe(
        Effect.map((sessions) =>
          EnvironmentAuth.clientSessionLabel(sessions.find((session) => session.current)?.client),
        ),
        Effect.orElseSucceed(() => EnvironmentAuth.clientSessionLabel(undefined)),
        // The label names it to others; the session tells its own client the answer is its own.
        Effect.map((label) => ({ label, sessionId: currentSessionId })),
        Effect.flatMap((answeredBy) =>
          workflows.answer(
            input.runId,
            input.name,
            {
              choice: input.choice,
              ...(input.reason === undefined ? {} : { reason: input.reason }),
            },
            answeredBy,
          ),
        ),
        Effect.mapError(toWorkflowRequestError),
      ),
    [WS_METHODS.workflowsResume]: (input) =>
      workflows.resume(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsCancel]: (input) =>
      workflows.cancel(input.runId, input.reason).pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsGetDefinition]: (_input) => workflowDefinitions.read,
    [WS_METHODS.workflowsSaveDefinition]: (input) =>
      workflowDefinitions.save(input.name, input.source),
    [WS_METHODS.workflowsDeleteDefinition]: (input) => workflowDefinitions.remove(input.name),
    [WS_METHODS.scheduledTasksSubscribe]: (_input) =>
      scheduledTasks.subscribeList().pipe(Stream.map(withVisibleWebhookUrls)),
    [WS_METHODS.scheduledTasksUpsert]: (input) => scheduledTasks.upsert(input),
    [WS_METHODS.scheduledTasksSetEnabled]: (input) =>
      Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
        Effect.andThen(scheduledTasks.setEnabled(input)),
      ),
    [WS_METHODS.scheduledTasksDelete]: (input) =>
      Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
        Effect.andThen(scheduledTasks.delete(input)),
      ),
    [WS_METHODS.scheduledTasksRunNow]: (input) =>
      Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
        Effect.andThen(scheduledTasks.runNow(input)),
      ),
    [WS_METHODS.scheduledTasksRotateWebhookToken]: (input) =>
      Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
        Effect.andThen(scheduledTasks.rotateWebhookToken(input)),
      ),
    [WS_METHODS.guestShareCreate]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(guestShares.create(input)),
      ),
    [WS_METHODS.secretsAnswerRequest]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(secretRequests.answer(input)),
      ),
    [WS_METHODS.agentFeedbackAnswerRequest]: (input) => feedbackStore.answer(input),
    [WS_METHODS.scheduledTasksListWebhookDeliveries]: (input) =>
      Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
        Effect.andThen(scheduledTasks.listWebhookDeliveries(input)),
      ),
    [WS_METHODS.scheduledTasksGetWebhookDelivery]: (input) =>
      Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
        Effect.andThen(scheduledTasks.getWebhookDelivery(input)),
      ),
    [WS_METHODS.serverProbe]: (_input) =>
      Effect.map(DateTime.now, (now) => ({ serverTime: DateTime.formatIso(now) })),
    [WS_METHODS.serverGetConfig]: (_input) =>
      loadServerConfig({
        usageLimitsCommand: false,
        workspaceSnapshotsOnDemand: false,
        deferNetworkDiscovery: false,
      }).pipe(Effect.map(AppStreamFilter.filterServerConfigForSubject(currentSession.subject))),
    [WS_METHODS.serverSearchAcpRegistry]: (input) =>
      acpRegistryCatalog
        .search(input)
        .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
    [WS_METHODS.serverPrepareAcpRegistryAgent]: (input) =>
      Effect.annotateCurrentSpan({ "acp_registry.agent_id": input.agentId }).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const blocked = ManagedProviders.disallowedDriverReason(
              serverSettings.managedPolicy,
              ProviderDriverKind.make("acpRegistry"),
            );
            return blocked === undefined
              ? acpRegistryCatalog
                  .prepare(input)
                  .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError))
              : Effect.fail(
                  new AcpRegistryOperationError({ reason: "install_failed", message: blocked }),
                );
          }),
        ),
      ),
    [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: (input) =>
      Effect.annotateCurrentSpan({ "acp_registry.agent_id": input.agentId }).pipe(
        Effect.andThen(
          acpRegistryCatalog
            .uninstallManagedBinary(input)
            .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
        ),
      ),
    [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: (input) =>
      Effect.annotateCurrentSpan({ "provider.instance_id": input.instanceId }).pipe(
        Effect.andThen(
          acpRegistryRuntimeCoordinator
            .acceptUrlAuthentication(input)
            .pipe(Effect.map((accepted) => ({ accepted }))),
        ),
      ),
    [WS_METHODS.serverListAcpRegistrySessions]: (input) =>
      Effect.annotateCurrentSpan({
        "provider.instance_id": input.instanceId,
        "project.id": input.projectId,
      }).pipe(Effect.andThen(listAcpRegistrySessions(input))),
    [WS_METHODS.serverImportAcpRegistrySession]: (input) =>
      Effect.annotateCurrentSpan({
        "provider.instance_id": input.instanceId,
        "project.id": input.projectId,
      }).pipe(Effect.andThen(acpRegistrySessions.importSession(input))),
    [WS_METHODS.serverDeleteAcpRegistrySession]: (input) =>
      Effect.annotateCurrentSpan({
        "provider.instance_id": input.instanceId,
        "project.id": input.projectId,
      }).pipe(Effect.andThen(deleteAcpRegistrySession(input))),
    [WS_METHODS.serverListAcpRegistryProviders]: (input) =>
      Effect.annotateCurrentSpan({
        "provider.instance_id": input.instanceId,
        "project.id": input.projectId,
      }).pipe(Effect.andThen(listAcpRegistryProviders(input))),
    [WS_METHODS.serverSetAcpRegistryProvider]: (input) =>
      Effect.annotateCurrentSpan({
        "provider.instance_id": input.instanceId,
        "project.id": input.projectId,
      }).pipe(Effect.andThen(setAcpRegistryProvider(input))),
    [WS_METHODS.serverDisableAcpRegistryProvider]: (input) =>
      Effect.annotateCurrentSpan({
        "provider.instance_id": input.instanceId,
        "project.id": input.projectId,
      }).pipe(Effect.andThen(disableAcpRegistryProvider(input))),
    [WS_METHODS.serverLogoutAcpRegistry]: (input) =>
      Effect.annotateCurrentSpan({ "provider.instance_id": input.instanceId }).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const { instance, manager } = yield* acpRegistrySessions.sessionManager(
              input.instanceId,
            );
            const snapshot = yield* instance.snapshot.getSnapshot;
            if (snapshot.auth.canLogout !== true) {
              return yield* new AcpRegistryOperationError({
                reason: "logout_unsupported",
                message: "The ACP agent does not advertise logout.",
              });
            }
            if (instance.auth) {
              yield* providerAuth.logout(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new AcpRegistryOperationError({
                      reason: "logout_failed",
                      message: "Could not sign out of the ACP agent.",
                      cause,
                    }),
                ),
              );
            } else {
              yield* providerSessionManager.closeInstance(input.instanceId).pipe(
                Effect.mapError(
                  (cause) =>
                    new AcpRegistryOperationError({
                      reason: "logout_failed",
                      message: "Could not stop live sessions before ACP logout.",
                      cause,
                    }),
                ),
              );
              yield* manager.logout(config.cwd);
            }
            yield* providerRegistry.refreshInstance(input.instanceId);
            return { loggedOut: true } as const;
          }),
        ),
      ),
    [WS_METHODS.serverRefreshProviders]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (input) {
        if (input.modelCatalogOnly === true) {
          yield* providerRegistry.refreshModelCatalog;
          return { providers: [] };
        }
        if (input.refreshModels) {
          yield* providerRegistry.invalidateModelCaches({
            instanceId: input.instanceId,
            cwd: input.cwd,
            fresh: input.fresh,
          });
        }
        // Usage limit source keys can come from a secret provider, so reload first.
        if (input.reloadSecrets === true && input.instanceId === undefined) {
          yield* invalidateSettingsSecrets(secretResolver, serverSettings.getSettings);
        }
        // Awaited, not forked: the RPC scope closes on return and would
        // interrupt a fork before the hub answered.
        if (input.instanceId === undefined) {
          yield* usageLimitSources.refresh;
        }
        let providers = yield* input.cwd !== undefined && input.instanceId !== undefined
          ? providerRegistry.refreshWorkspaceSnapshot({
              instanceId: input.instanceId,
              cwd: input.cwd,
              scanCwd: yield* projectService.workspaceScanDirectory(
                input.cwd,
                appSubject?.kind === "embed" ? appSubject.projectId : undefined,
              ),
              fresh: input.fresh === true,
            })
          : input.reloadSecrets === true
            ? providerRegistry.reloadSecretsAndRefresh(input.instanceId)
            : input.instanceId !== undefined
              ? providerRegistry.refreshInstance(input.instanceId)
              : providerRegistry.refresh();
        if (input.refreshModels) {
          const instances = yield* providerInstances.listInstances;
          for (const instance of instances) {
            if (
              !instance.refreshModels ||
              (input.instanceId !== undefined && input.instanceId !== instance.instanceId) ||
              !providers.some(
                (provider) =>
                  provider.instanceId === instance.instanceId &&
                  provider.enabled &&
                  provider.installed,
              )
            )
              continue;
            yield* instance.refreshModels().pipe(
              Effect.mapError(
                (error) =>
                  new ProviderSetupError({
                    instanceId: instance.instanceId,
                    operation: "refresh-models",
                    detail: error.detail,
                  }),
              ),
            );
            providers = yield* providerRegistry.refreshInstance(instance.instanceId);
          }
        }
        const { instanceId, cwd } = input;
        if (input.omitProviders === true && (instanceId === undefined || cwd === undefined)) {
          return { providers: [] };
        }
        // Last, as in the config stream: a digest made of filtered lists would not match its digest.
        const filterProviders = AppStreamFilter.filterProvidersForSubject(currentSession.subject);
        if (input.workspaceSnapshotsOnDemand !== true && !isAppSession) {
          return { providers: filterProviders(providers) };
        }
        const commandProviders =
          input.usageLimitsCommand === true
            ? withUsageLimitsCommands(providers, yield* usageLimitSources.current)
            : providers;
        if (instanceId === undefined || cwd === undefined) {
          return { providers: filterProviders(withoutWorkspaceSnapshots(commandProviders)) };
        }
        const catalogOnDemand =
          input.providerCatalogsOnDemand === true &&
          (yield* providerInstances.getInstance(instanceId))?.snapshotForCwd !== undefined;
        return {
          providers: filterProviders(
            commandProviders
              .filter((provider) => provider.instanceId === instanceId)
              .map((provider) => {
                const catalog =
                  catalogOnDemand && input.machineCatalog === true
                    ? machineCatalogNames(provider)
                    : undefined;
                return {
                  ...provider,
                  // Callers read only the cwd snapshot; the config stream carries the rest.
                  models: [],
                  slashCommands: catalog?.slashCommands ?? [],
                  skills: catalog?.skills ?? [],
                  ...(catalog === undefined
                    ? {}
                    : { catalogDigest: machineCatalogDigest(provider) }),
                  workspaceSnapshots: workspaceSnapshotOrCatalog(provider, cwd, catalogOnDemand),
                };
              }),
          ),
        };
      }),
    [WS_METHODS.mcpAppsCallTool]: (input) => mcpAppRequests.callTool(input),
    [WS_METHODS.mcpAppsToolInfo]: (input) => mcpAppRequests.toolInfo(input),
    [WS_METHODS.mcpAppsUpdateModelContext]: (input) => mcpAppRequests.updateModelContext(input),
    [WS_METHODS.mcpAppsReadResource]: (input) => mcpAppRequests.readResource(input),
    [WS_METHODS.providerMcpSignInStart]: (input) => mcpSignIn.start(input),
    [WS_METHODS.providerMcpSignInComplete]: (input) => mcpSignIn.complete(input),
    [WS_METHODS.providerUploadFeedback]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(
        function* (input) {
          const projection = yield* threadManagement.getThreadRecords(input.threadId, [
            "providerThreads",
          ]);
          const providerThread =
            projection.providerThreads.find(
              (candidate) => candidate.id === projection.thread.activeProviderThreadId,
            ) ?? projection.providerThreads.at(-1);
          const providerSessionId = providerThread?.providerSessionId ?? null;
          if (providerThread === undefined || providerSessionId === null) {
            return yield* new ProviderUploadFeedbackError({
              threadId: input.threadId,
              cause: "No provider session has run in this thread yet.",
            });
          }
          const runtime = Option.getOrNull(yield* providerSessionsV2.get(providerSessionId));
          if (runtime === null) {
            return yield* new ProviderUploadFeedbackError({
              threadId: input.threadId,
              cause: "The provider session is no longer running. Send a message first.",
            });
          }
          if (runtime.uploadFeedback === undefined) {
            return yield* new ProviderUploadFeedbackError({
              threadId: input.threadId,
              cause: `Provider '${runtime.driver}' does not support feedback uploads.`,
            });
          }
          return yield* runtime.uploadFeedback({
            providerThread,
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          });
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isProviderUploadFeedbackError(cause)
                ? cause
                : new ProviderUploadFeedbackError({
                    threadId: input.threadId,
                    cause,
                  }),
            ),
          ),
      ),
    [WS_METHODS.serverUpdateProvider]: (input) => providerMaintenanceRunner.updateProvider(input),
    [WS_METHODS.providerConsumeResetCredit]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (input) {
        if ("sourceId" in input) return yield* usageLimitSources.consumeResetCredit(input);
        const instance = yield* providerInstances.getInstance(input.instanceId);
        if (instance === undefined || !instance.enabled) {
          return yield* new ProviderSetupError({
            instanceId: input.instanceId,
            operation: "consume-reset-credit",
            detail: instance ? "This provider is disabled." : "Provider instance not found.",
          });
        }
        if (instance.consumeResetCredit === undefined) {
          return yield* new ProviderSetupError({
            instanceId: input.instanceId,
            operation: "consume-reset-credit",
            detail: "This provider does not bank reset credits.",
          });
        }
        const outcome = yield* instance.consumeResetCredit(input.creditId).pipe(
          Effect.mapError(
            (error) =>
              new ProviderSetupError({
                instanceId: input.instanceId,
                operation: "consume-reset-credit",
                detail: error.detail,
                cause: error,
              }),
          ),
        );
        return { outcome };
      }),
    [WS_METHODS.providerAuthStart]: (input) => providerAuth.start(input, currentSessionId),
    [WS_METHODS.providerAuthRespond]: (input) =>
      Effect.annotateCurrentSpan({ instanceId: input.instanceId }).pipe(
        Effect.andThen(providerAuth.respond(input, currentSessionId)),
      ),
    [WS_METHODS.providerAuthComplete]: (input) => providerAuth.complete(input, currentSessionId),
    [WS_METHODS.chatGptReconnectProfile]: (input) => providerAuth.reconnectProfile(input),
    [WS_METHODS.chatGptImportProfile]: (input) => providerAuth.importProfile(input),
    [WS_METHODS.chatGptHandoffSubscribe]: (input) =>
      subscribeChatGptHandoff(input, currentSessionId),
    [WS_METHODS.providerAuthCancel]: (input) => providerAuth.cancel(input, currentSessionId),
    [WS_METHODS.providerAuthRemoveMethod]: (input) => providerAuth.removeMethod(input),
    [WS_METHODS.providerAuthLogout]: (input) => providerAuth.logout(input),
    [WS_METHODS.providerAuthSubscribe]: (input) => providerAuth.subscribe(input, currentSessionId),
    [WS_METHODS.providerInstallStart]: (input) => providerInstallation.start(input),
    [WS_METHODS.providerInstallCancel]: (input) => providerInstallation.cancel(input),
    [WS_METHODS.providerInstallSubscribe]: (input) =>
      providerInstallation
        .subscribe(input)
        .pipe(Stream.map(AppStreamFilter.filterProviderInstallForSubject(currentSession.subject))),
    [WS_METHODS.providerInstallRemove]: (input) => providerInstallation.remove(input),
    [WS_METHODS.serverUpdateServer]: (input) => serverSelfUpdate.update(input),
    [WS_METHODS.serverGetNpmRelease]: (input) => npmRelease.get(input),
    [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
      ServerSelfUpdate.updateProgressStream(serverSelfUpdate, input),
    [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
      serverSelfUpdate.commitDesktopUpdate(input.requestId),
    [WS_METHODS.serverUpsertKeybinding]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (rule) {
        return yield* keybindings.upsertKeybindingRule(rule);
      }),
    [WS_METHODS.serverRemoveKeybinding]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (rule) {
        return yield* keybindings.removeKeybindingRule(rule);
      }),
    [WS_METHODS.serverRunStorageCleanup]: () => storageCleanup.runNow,
    [WS_METHODS.serverGetStorageCleanupReport]: () => storageCleanup.reports,
    [WS_METHODS.serverGetDatabaseStorage]: () => databaseStorage.status,
    [WS_METHODS.serverReclaimDatabaseSpace]: () => databaseStorage.requestReclaim,
    [WS_METHODS.peerLinksList]: (_input) => peerLinks.list.pipe(Effect.map((links) => ({ links }))),
    [WS_METHODS.peerLinksNames]: (_input) =>
      peerLinks.names.pipe(Effect.map((links) => ({ links }))),
    [WS_METHODS.peerLinksLink]: (input) => peerLinks.link(input),
    [WS_METHODS.peerLinksUnlink]: ({ environmentId }) => peerLinks.unlink(environmentId),
    [WS_METHODS.peerLinksSubscribeThread]: (input) => peerThreadRelay.subscribe(input),
    [WS_METHODS.peerLinksThreadHistoryPage]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(peerThreadRelay.historyPage(input)),
      ),
    [WS_METHODS.peerLinksThreadItem]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(peerThreadRelay.item(input)),
      ),
    [WS_METHODS.peerLinksPairClient]: (input) => peerClientPairing.request(input, currentSession),
    [WS_METHODS.peerLinksPairLink]: (input) =>
      peerClientPairing.requestForLink(input, currentSession),
    [WS_METHODS.peerLinksAnswerRequest]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(peerLinkRequests.answer(input)),
      ),
    [WS_METHODS.serverGetSettings]: (_input) =>
      Effect.map(serverSettings.getSettings, (settings) =>
        ServerSettings.redactServerSettingsForClient(settings, settingsClient),
      ),
    [WS_METHODS.serverUpdateSettings]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* ({ patch, providerInstanceMutation }) {
        const deviceHosts = patch.deviceHosts
          ? yield* remoteSshDeviceHosts(patch.deviceHosts).pipe(Effect.provide(deviceHostContext))
          : undefined;
        const nextPatch = { ...patch, ...(deviceHosts ? { deviceHosts } : {}) };
        const settings = yield* providerInstanceMutation === undefined
          ? serverSettings.updateSettings(nextPatch)
          : serverSettings.updateProviderInstance(providerInstanceMutation, nextPatch);
        return ServerSettings.redactServerSettingsForClient(settings, settingsClient);
      }),
    [WS_METHODS.serverDiscoverSourceControl]: (_input) => sourceControlDiscovery.discover,
    [WS_METHODS.serverCheckSecretSource]: (input) => secretCheck.check(input.source),
    [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
      TraceDiagnostics.readTraceDiagnostics({
        traceFilePath: config.serverTracePath,
        maxFiles: config.traceMaxFiles,
      }),
    [WS_METHODS.serverGetProcessDiagnostics]: (_input) => processDiagnostics.read,
    [WS_METHODS.serverGetHostResources]: (_input) => hostResources.read,
    [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
      processResourceMonitor.readHistory(input),
    [WS_METHODS.serverGetResourceTelemetryHistory]: (input) => resourceTelemetry.readHistory(input),
    [WS_METHODS.serverGetUsageSummary]: (input) => usage.readSummary(input),
    [WS_METHODS.serverRefreshUsageRates]: (_input) => usage.refreshRates,
    [WS_METHODS.serverRetryResourceTelemetry]: (_input) => resourceTelemetry.retry,
    [WS_METHODS.serverCheckOtlpEndpoint]: (input) => otlpEndpointCheck.check(input),
    [WS_METHODS.serverListTextGeneratorModels]: (input) => textGenerators.listModels(input),
    [WS_METHODS.serverPrepareTriage]: (input) => triage.prepare(input),
    [WS_METHODS.serverSignalProcess]: (input) => processDiagnostics.signal(input),
    [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
      Ref.update(rpcClientIds, (clientIds) => {
        const next = new Set(clientIds);
        next.add(RpcClientId.make(metadata.client.id));
        return next;
      }).pipe(
        Effect.andThen(
          backgroundPolicy.reportClientActivity(
            currentSessionId,
            RpcClientId.make(metadata.client.id),
            input,
          ),
        ),
      ),
    [WS_METHODS.cloudGetRelayClientStatus]: (_input) => relayClient.resolve,
    [WS_METHODS.cloudInstallRelayClient]: (_input) =>
      Stream.callback<RelayClientInstallProgressEvent, RelayClientInstallFailedError>((queue) =>
        relayClient
          .installWithProgress((event) => Queue.offer(queue, event).pipe(Effect.asVoid))
          .pipe(
            Effect.flatMap((status) =>
              Queue.offer(queue, {
                type: "complete",
                status,
              }),
            ),
            Effect.catchTags({
              RelayClientInstallError: (error) =>
                Queue.fail(
                  queue,
                  new RelayClientInstallFailedError({
                    reason: error.reason,
                    message: error.message,
                  }),
                ),
            }),
            Effect.andThen(Queue.end(queue)),
            Effect.forkScoped,
          ),
      ),
    [WS_METHODS.pullRequestsList]: (input) => pullRequests.list(input),
    [WS_METHODS.pullRequestsListStats]: (input) => pullRequests.listStats(input),
    [WS_METHODS.pullRequestsFilterOptions]: (input) => pullRequests.filterOptions(input),
    [WS_METHODS.pullRequestsRoutingIdentity]: (input) => pullRequests.routingIdentity(input),
    [WS_METHODS.pullRequestsRouting]: (input) => pullRequests.routing(input),
    [WS_METHODS.pullRequestsSummary]: (input) =>
      withPullRequestViewer(input, pullRequests.summary(input)),
    [WS_METHODS.pullRequestsStack]: (input) =>
      withPullRequestViewer(input, pullRequests.stack(input)),
    [WS_METHODS.pullRequestsLinkedThreads]: (input) =>
      resolvePullRequestSyncKey(input).pipe(
        Effect.flatMap((key) =>
          key === null
            ? Effect.succeed({ threads: [] })
            : listLinkedPullRequestThreads(key).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              ),
        ),
      ),
    [WS_METHODS.pullRequestsDetail]: (input) =>
      withPullRequestViewer(input, openedPullRequestRead(pullRequests.detail(input))),
    [WS_METHODS.pullRequestsPreview]: (input) =>
      withPullRequestViewer(input, pullRequests.preview(input)),
    [WS_METHODS.pullRequestsChecks]: (input) =>
      withPullRequestViewer(input, pullRequests.checks(input)),
    [WS_METHODS.pullRequestsActivity]: (input) =>
      withPullRequestViewer(input, openedPullRequestRead(pullRequests.activity(input))),
    [WS_METHODS.pullRequestsReviewGuide]: (input) =>
      withPullRequestViewer(input, reviewGuides.get(input)),
    [WS_METHODS.pullRequestsGenerateReviewGuide]: (input) =>
      withPullRequestViewer(input, reviewGuides.generate(input)),
    [WS_METHODS.pullRequestsThreadComments]: (input) =>
      withPullRequestViewer(input, pullRequests.threadComments(input)),
    [WS_METHODS.pullRequestsDiffFileContents]: (input) =>
      withPullRequestViewer(input, pullRequests.diffFileContents(input)),
    [WS_METHODS.pullRequestsFilesViewed]: (input) =>
      withPullRequestViewer(input, pullRequests.filesViewed(input)),
    [WS_METHODS.pullRequestsChangeBreakdown]: (input) =>
      withPullRequestViewer(input, pullRequests.changeBreakdown(input)),
    [WS_METHODS.pullRequestsSetFilesViewed]: (input) =>
      withPullRequestViewer(input, pullRequests.setFilesViewed(input)),
    [WS_METHODS.pullRequestsRunAction]: (input) =>
      withPullRequestViewer(input, pullRequests.runAction(input)).pipe(
        Effect.tap(() =>
          resolvePullRequestSyncKey(input).pipe(
            Effect.flatMap((key) =>
              key === null ? Effect.void : pullRequestSync.requestSync(key),
            ),
          ),
        ),
      ),
    [WS_METHODS.pullRequestsUpdate]: (input) =>
      withPullRequestViewer(input, pullRequests.update(input)),
    [WS_METHODS.pullRequestsComment]: (input) =>
      withPullRequestViewer(input, pullRequests.comment(input)),
    [WS_METHODS.pullRequestsUpdateComment]: (input) =>
      withPullRequestViewer(input, pullRequests.updateComment(input)),
    [WS_METHODS.pullRequestsSubmitReview]: (input) =>
      withPullRequestViewer(input, pullRequests.submitReview(input)),
    [WS_METHODS.pullRequestsReplyToThread]: (input) =>
      withPullRequestViewer(input, pullRequests.replyToThread(input)),
    [WS_METHODS.pullRequestsSetThreadResolution]: (input) =>
      withPullRequestViewer(input, pullRequests.setThreadResolution(input)),
    [WS_METHODS.pullRequestsSetReaction]: (input) =>
      withPullRequestViewer(input, pullRequests.setReaction(input)),
    [WS_METHODS.pullRequestsReportState]: (input) => pullRequests.reportState(input),
    [WS_METHODS.pullRequestsInvalidate]: (input) =>
      pullRequests
        .invalidate(input, { notifyReaders: true })
        .pipe(
          Effect.andThen(
            input.reference === undefined || input.filesViewedOnly === true
              ? Effect.void
              : resolvePullRequestSyncKey(input.reference).pipe(
                  Effect.flatMap((key) =>
                    key === null ? Effect.void : pullRequestSync.requestSync(key),
                  ),
                ),
          ),
        ),
    [WS_METHODS.pullRequestsSubscribeRefreshes]: () => pullRequests.subscribeRefreshes,
    [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: () =>
      pullRequests.subscribeLinkedThreadRefreshes,
    [WS_METHODS.pullRequestsReviewerCandidates]: (input) =>
      withPullRequestViewer(input, pullRequests.reviewerCandidates(input)),
    [WS_METHODS.pullRequestsRequestReviewers]: (input) =>
      withPullRequestViewer(input, pullRequests.requestReviewers(input)),
    [WS_METHODS.pullRequestsLabelCandidates]: (input) =>
      withPullRequestViewer(input, pullRequests.labelCandidates(input)),
    [WS_METHODS.pullRequestsSetLabels]: (input) =>
      withPullRequestViewer(input, pullRequests.setLabels(input)),
    [WS_METHODS.sourceControlLookupRepository]: (input) =>
      sourceControlRepositories.lookupRepository(input),
    [WS_METHODS.sourceControlCloneRepository]: (input) =>
      sourceControlRepositories.cloneRepository(input),
    [WS_METHODS.sourceControlSignInStart]: (input) => sourceControlSignIn.start(input),
    [WS_METHODS.sourceControlSignInWait]: (input) => sourceControlSignIn.wait(input),
    [WS_METHODS.sourceControlSignInCancel]: (input) => sourceControlSignIn.cancel(input),
    [WS_METHODS.sourceControlAppAccess]: (input) => sourceControlSignIn.access(input),
    [WS_METHODS.sourceControlStarred]: (input) => sourceControlSignIn.starred(input),
    [WS_METHODS.sourceControlStar]: (input) => sourceControlSignIn.star(input),
    [WS_METHODS.projectCloneStart]: (input) =>
      projectCloneTracker.start(input, {
        createProject: (project) =>
          projectService
            .create({
              commandId: CommandId.make(`project-clone-create:${project.projectId}`),
              projectId: project.projectId,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              createWorkspaceRootIfMissing: true,
            })
            .pipe(
              Effect.asVoid,
              Effect.mapError((cause) =>
                cause._tag === "ProjectConflictError"
                  ? cause
                  : new OrchestrationDispatchCommandError({
                      message: "Failed to create clone project.",
                      cause,
                    }),
              ),
            ),
        onCloned: (project) =>
          repositoryIdentityResolver.resolve(project.workspaceRoot, { refresh: true }).pipe(
            Effect.andThen(
              projectService.update({
                commandId: CommandId.make(`project-clone-done:${project.projectId}`),
                projectId: project.projectId,
              }),
            ),
            Effect.andThen(refreshGitStatus(project.workspaceRoot)),
            // The folder was empty when the project was created, so the cached
            // enrichment says "no repository" and clients cannot group it yet.
            Effect.andThen(projectEnrichment.invalidate([project.workspaceRoot])),
            Effect.andThen(projectEnrichment.request(project.workspaceRoot)),
            Effect.ignoreCause({ log: true }),
          ),
      }),
    [WS_METHODS.projectsEnsureScratch]: () =>
      managedFolders.ensureScratchProject.pipe(
        Effect.mapError(
          (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
        ),
      ),
    [WS_METHODS.projectsCreateNew]: (input) =>
      managedFolders
        .createNamedProject(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
          ),
        ),
    [WS_METHODS.projectsCreateFromThread]: (input) =>
      scratchThreadPromotion
        .promote(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
          ),
        ),
    [WS_METHODS.projectCloneCancel]: (input) =>
      projectCloneTracker.cancel(input.projectId).pipe(Effect.map((applied) => ({ applied }))),
    [WS_METHODS.projectCloneRetry]: (input) =>
      projectCloneTracker.retry(input.projectId).pipe(Effect.map((applied) => ({ applied }))),
    [WS_METHODS.subscribeProjectClones]: () => projectCloneTracker.stream,
    [WS_METHODS.sourceControlPublishRepository]: (input) =>
      sourceControlRepositories.publishRepository(input).pipe(
        // A failed push still leaves the new remote added.
        Effect.ensuring(
          repositoryIdentityResolver
            .resolve(input.cwd, { refresh: true })
            .pipe(Effect.andThen(refreshGitStatus(input.cwd))),
        ),
      ),
    [WS_METHODS.projectsSearchEntries]: (input) =>
      workspaceEntries.search(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectSearchEntriesError({
              cwd: input.cwd,
              queryLength: input.query.length,
              limit: input.limit,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsSearchContents]: (input) =>
      workspaceEntries.searchContents(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectSearchContentsError({
              cwd: input.cwd,
              queryLength: input.query.length,
              limit: input.limit,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsListEntries]: (input) =>
      workspaceEntries.list(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectListEntriesError({
              ...input,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsListIgnoredFiles]: (input) =>
      workspaceEntries.listIgnoredFiles(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectListEntriesError({
              ...input,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsReadFile]: (input) =>
      workspaceFileSystem.readFile(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectReadFileError({
              ...input,
              ...projectFileFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsWriteFile]: (input) =>
      workspaceFileSystem.writeFile(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectWriteFileError({
              cwd: input.cwd,
              relativePath: input.relativePath,
              ...projectFileFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsMutate]: (mutation) =>
      startup.enqueueCommand(mutateProject(mutation)).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectMutationError({
              commandId: mutation.commandId,
              message:
                cause._tag === "ProjectNotEmptyError" || cause._tag === "ProjectInvalidError"
                  ? cause.message
                  : "Failed to mutate project.",
              cause,
            }),
        ),
      ),
    [WS_METHODS.shellOpenInEditor]: (input) => externalLauncher.launchEditor(input),
    [WS_METHODS.filesystemGetMetadata]: (input) => workspaceFileSystem.getMetadata(input),
    [WS_METHODS.filesystemBrowse]: (input) =>
      workspaceEntries.browse(input).pipe(
        Effect.mapError(
          (cause) =>
            new FilesystemBrowseError({
              ...input,
              ...filesystemBrowseFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.workspaceListFolders]: (input) => workspaceFolders.list(input),
    [WS_METHODS.workspaceScanFolders]: (input) => workspaceFolders.scan(input),
    [WS_METHODS.workspaceTaskFolder]: (input) =>
      taskFolders.find(input.worktreePath).pipe(Effect.map((taskFolder) => ({ taskFolder }))),
    [WS_METHODS.workspaceAddTaskFolderRepository]: (input) =>
      admitTaskFolderRepository(input.threadId).pipe(
        Effect.andThen(taskFolders.addRepository(input)),
      ),
    [WS_METHODS.workspaceLayoutCommands]: (input) => taskFolders.layoutCommands(input.projectId),
    // The one place an approval is recorded: a person's client session, behind the scope.
    [WS_METHODS.workspaceApproveLayoutCommands]: (input) =>
      Effect.forEach(
        input.approvals,
        (approval) => layoutCommandApprovalWrites.set({ projectId: input.projectId, ...approval }),
        { discard: true },
      ).pipe(Effect.andThen(taskFolders.layoutCommands(input.projectId))),
    [WS_METHODS.attachmentsCreateUploadUrl]: (input) => issueAttachmentUploadUrl(input),
    [WS_METHODS.attachmentsDelete]: (input) => deletePendingAttachment(input.attachmentId),
    [WS_METHODS.agentSessionsScan]: () => agentSessionScanner.scan,
    [WS_METHODS.agentSessionsImport]: (input) =>
      agentSessionImporter.importRecentAgentThreads(input),
    [WS_METHODS.assetsCreateUrl]:
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(
        function* (input) {
          const path = yield* Path.Path;
          if (
            input.resource._tag === "attachment" ||
            input.resource._tag === "native-app-icon" ||
            input.resource._tag === "environment-theme-background" ||
            input.resource._tag === "tool-output-image" ||
            input.resource._tag === SOURCE_CONTROL_MEDIA_ASSET ||
            // A network path is served only from the thread's project, looked up below.
            (input.resource._tag === "media-file" &&
              path.isAbsolute(input.resource.path) &&
              !isNetworkPath(input.resource.path))
          ) {
            return yield* issueAssetUrl({ resource: input.resource });
          }
          if (input.resource._tag === "draft-workspace-file") {
            return yield* issueAssetUrl({
              resource: input.resource,
              workspaceRoot: input.resource.cwd,
            });
          }
          if (input.resource._tag === "project-favicon") {
            const project = yield* projectStore.findActiveByWorkspaceRoot(input.resource.cwd).pipe(
              Effect.mapError(
                (cause) =>
                  new AssetWorkspaceContextResolutionError({
                    resource: input.resource,
                    cause,
                  }),
              ),
            );
            if (Option.isNone(project)) {
              return yield* new AssetWorkspaceContextNotFoundError({
                resource: input.resource,
              });
            }
            // A cloned project exists before its files do. Clients ask again
            // when the clone lands (see createProjectFaviconUrlAtomFamily).
            const clone = yield* projectCloneTracker.get(project.value.projectId);
            return yield* issueAssetUrl({
              resource: input.resource,
              ...(project.value.faviconPath
                ? { projectFaviconPath: project.value.faviconPath }
                : {}),
              ...(clone !== null && clone.destinationPath === project.value.workspaceRoot
                ? { projectCheckout: clone.phase === "done" ? "cloned" : "pending" }
                : {}),
            });
          }
          const thread = yield* threadManagement.getThreadRecords(input.resource.threadId, []).pipe(
            Effect.mapError(
              (cause) =>
                new AssetWorkspaceContextResolutionError({
                  resource: input.resource,
                  cause,
                }),
            ),
          );
          const project = yield* projectService.getById(thread.thread.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new AssetWorkspaceContextResolutionError({
                  resource: input.resource,
                  cause,
                }),
            ),
          );
          if (Option.isNone(project)) {
            return yield* new AssetWorkspaceContextNotFoundError({
              resource: input.resource,
            });
          }
          return yield* issueAssetUrl({
            resource: input.resource,
            workspaceRoot: thread.thread.worktreePath ?? project.value.workspaceRoot,
          });
        },
        Effect.map(AppStreamFilter.filterAssetForSubject(currentSession.subject)),
      ),
    [WS_METHODS.assetsPersistChatAttachments]: (input) =>
      persistChatAttachments(input).pipe(Effect.map((attachments) => ({ attachments }))),
    [WS_METHODS.subscribeVcsBranch]: (input) => vcsStatusBroadcaster.streamBranchStatus(input),
    [WS_METHODS.vcsRefreshBranch]: (input) =>
      vcsStatusBroadcaster.refreshBranchStatus(input).pipe(Effect.asVoid),
    [WS_METHODS.subscribeVcsStatus]: (input) =>
      vcsStatusBroadcaster
        .streamStatus(input)
        .pipe(Stream.map(AppStreamFilter.filterVcsStatusForSubject(currentSession.subject))),
    [WS_METHODS.subscribeWorktreeSetup]: (input) => worktreeSetupTracker.stream(input.threadId),
    [WS_METHODS.worktreeSetupCancel]: (input) =>
      worktreeSetupTracker.cancel(input.threadId).pipe(Effect.map((cancelled) => ({ cancelled }))),
    [WS_METHODS.vcsRefreshStatus]: (input) =>
      vcsStatusBroadcaster.refreshStatus(input.cwd, { localOnly: input.localOnly ?? false }),
    [WS_METHODS.vcsPull]: (input) =>
      gitWorkflow.pullCurrentBranch(input.cwd).pipe(
        Effect.matchCauseEffect({
          onFailure: (cause) => Effect.failCause(cause),
          onSuccess: (result) =>
            refreshGitStatus(input.cwd).pipe(Effect.ignore({ log: true }), Effect.as(result)),
        }),
      ),
    [WS_METHODS.gitRunStackedAction]: (input) =>
      Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
        gitWorkflow
          .runStackedAction(input, {
            actionId: input.actionId,
            progressReporter: {
              publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
            },
          })
          .pipe(
            Effect.matchCauseEffect({
              // Earlier steps (branch, commit) may have landed before the failing one.
              onFailure: (cause) =>
                refreshGitStatus(input.cwd).pipe(Effect.andThen(Queue.failCause(queue, cause))),
              onSuccess: (result) =>
                (input.threadId === undefined
                  ? Effect.void
                  : linkCreatedPullRequest({
                      threadId: input.threadId,
                      cwd: input.cwd,
                      result,
                      commandId: serverCommandId("pr-created-link"),
                    }).pipe(
                      Effect.provideService(Orchestrator.OrchestratorV2, orchestrationEngine),
                      Effect.provideService(ProjectService.ProjectService, projectService),
                      Effect.provideService(
                        RepositoryIdentityResolver.RepositoryIdentityResolver,
                        repositoryIdentityResolver,
                      ),
                    )
                ).pipe(
                  Effect.andThen(
                    refreshPushedPullRequests(input, result).pipe(
                      Effect.provideService(Orchestrator.OrchestratorV2, orchestrationEngine),
                      Effect.provideService(ProjectStore.ProjectStoreV2, projectStore),
                      Effect.provideService(PullRequestService.PullRequestService, pullRequests),
                    ),
                  ),
                  Effect.andThen(refreshGitStatus(input.cwd)),
                  Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
                ),
            }),
          ),
      ),
    [WS_METHODS.gitResolvePullRequest]: (input) => gitWorkflow.resolvePullRequest(input),
    [WS_METHODS.gitPreparePullRequestThread]: (input) =>
      admitStaveWorktreeRpc("ws.gitPreparePullRequestThread", "pr.prepare", input.cwd).pipe(
        Effect.andThen(
          input.mode === "local"
            ? assertCheckoutIdle("GitWorkflowService.preparePullRequestThread", input.cwd)
            : Effect.void,
        ),
        Effect.andThen(gitWorkflow.preparePullRequestThread(input)),
        Effect.tap(() => refreshGitStatus(input.cwd)),
      ),
    [WS_METHODS.vcsListRefs]: (input) => gitWorkflow.listRefs(input),
    [WS_METHODS.vcsCreateWorktree]: (input) =>
      admitStaveWorktreeRpc("ws.vcsCreateWorktree", "vcs.createWorktree", input.cwd).pipe(
        // A project that tracks repositories gets a task folder, as its new worktree threads do.
        Effect.andThen(
          taskFolders.createForProjectFolder(input, { projectCommands }).pipe(
            Effect.mapError(
              (cause) =>
                new GitCommandError({
                  operation: "TaskFolders.create",
                  command: "git worktree add",
                  cwd: input.cwd,
                  detail: cause.detail,
                }),
            ),
          ),
        ),
        Effect.filterOrElse(
          (created) => created !== null,
          () => gitWorkflow.createWorktree(input),
        ),
        Effect.tap(() => refreshGitStatus(input.cwd)),
      ),
    [WS_METHODS.vcsRemoveWorktree]: (input) =>
      // Lecturn: never remove a Squire's scratch workspace, or a worktree
      // another thread still works in.
      refuseSquireWorkspacePath(config.stateDir, input.path).pipe(
        Effect.andThen(taskFolders.find(input.path)),
        Effect.flatMap((taskFolder) =>
          guardWorktreeRemoval(
            // A thread at a task folder's root works in every checkout below it, and removing the
            // project folder removes them all, so the whole folder is looked at.
            taskFolder?.root ?? input.path,
            // A thread's worktree may be a task folder: its repositories' worktrees go with it.
            taskFolders
              .removeIfTaskFolder({
                path: input.path,
                force: input.force === true,
                projectCommands,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new GitCommandError({
                      operation: "TaskFolders.remove",
                      command: "git worktree remove",
                      cwd: input.cwd,
                      reason: cause.reason,
                      detail: cause.detail,
                    }),
                ),
                Effect.flatMap((removed) =>
                  removed ? Effect.void : gitWorkflow.removeWorktree(input),
                ),
                // No project-root refresh here: the client awaits vcs.refreshStatus right after, and
                // a second refresh would queue behind this one and reread an unchanged repository.
                // Subscribers of the removed checkout learn it is no longer a repository.
                Effect.tap(() =>
                  vcsStatusBroadcaster
                    .refreshLocalStatus(input.path)
                    .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid),
                ),
              ),
          ),
        ),
        Effect.mapError((error) =>
          error._tag === "GitCommandError"
            ? error
            : new GitCommandError({
                operation: "ws.vcsRemoveWorktree",
                command: "git",
                cwd: input.cwd,
                detail:
                  error._tag === "WorktreeStillInUseError" ||
                  error._tag === "SquireWorkspacePathError"
                    ? error.message
                    : `failed to check which threads reference worktree ${input.path}`,
                cause: error,
              }),
        ),
        Effect.provide(forkReadContext),
      ),
    [WS_METHODS.vcsCreateRef]: (input) =>
      (input.switchRef
        ? assertCheckoutIdle("GitWorkflowService.createRef", input.cwd)
        : Effect.void
      ).pipe(
        Effect.andThen(gitWorkflow.createRef(input)),
        Effect.tap(() =>
          input.switchRef
            ? vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)
            : refreshGitStatus(input.cwd),
        ),
      ),
    [WS_METHODS.vcsSwitchRef]: (input) =>
      assertCheckoutIdle("GitWorkflowService.switchRef", input.cwd).pipe(
        Effect.andThen(gitWorkflow.switchRef(input)),
        Effect.tap(() => vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)),
      ),
    [WS_METHODS.vcsInit]: (input) =>
      vcsProvisioning.initRepository(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
    [WS_METHODS.reviewGetBranchCommits]: (input) => review.getBranchCommits(input),
    [WS_METHODS.reviewGetDiffPreview]: (input) => review.getDiffPreview(input),
    [WS_METHODS.reviewGetDiffFileContents]: (input) => review.getDiffFileContents(input),
    [WS_METHODS.terminalOpen]: (input) =>
      prepareTerminalLaunch(input).pipe(
        Effect.flatMap((launch) =>
          terminalManager
            .open(launch.input)
            .pipe(Effect.provideService(TerminalManager.TerminalCwdRecovery, launch.recover)),
        ),
      ),
    [WS_METHODS.terminalAttach]: (input, metadata) =>
      Stream.unwrap(
        prepareTerminalLaunch(input).pipe(
          Effect.map((launch) =>
            terminalManager
              .attachOutputStream(launch.input, terminalViewerId(metadata))
              .pipe(Stream.provideService(TerminalManager.TerminalCwdRecovery, launch.recover)),
          ),
        ),
      ),
    [WS_METHODS.terminalWrite]: (input, metadata) =>
      terminalManager.write(input, terminalViewerId(metadata)),
    [WS_METHODS.terminalResize]: (input, metadata) =>
      terminalManager.resize(input, terminalViewerId(metadata)),
    [WS_METHODS.terminalClear]: (input) => terminalManager.clear(input),
    [WS_METHODS.terminalClose]: (input) => terminalManager.close(input),
    [WS_METHODS.terminalObserve]: (input) =>
      terminalOutputStream(
        (listener, registerCleanup) =>
          terminalManager.observeStream(input, listener, registerCleanup),
        (listener, registerCleanup) =>
          terminalManager.resyncStream(input, listener, registerCleanup),
      ),
    [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
      Stream.callback<TerminalMetadataStreamEvent>((queue) =>
        Effect.acquireRelease(
          terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      ),
    [WS_METHODS.previewOpen]: (input) => previewManager.open(input),
    [WS_METHODS.previewResize]: (input) => previewManager.resize(input),
    [WS_METHODS.previewAdjust]: (input) => previewManager.adjust(input),
    [WS_METHODS.previewClose]: (input) => previewManager.close(input),
    [WS_METHODS.previewList]: (input) => previewManager.list(input),
    [WS_METHODS.previewClearProfile]: (input) => serverBrowser.clearProfile(input.profileId),
    [WS_METHODS.previewReportProfiles]: (input) => reportProfiles(input),
    [WS_METHODS.previewReportStatus]: (input) => previewManager.reportStatus(input),
    [WS_METHODS.subscribePreviewEvents]: (_input) => previewManager.events,
    [WS_METHODS.deviceConfigure]: (input) => deviceService.configure(input),
    [WS_METHODS.deviceTestHost]: (input) => deviceService.testHost(input),
    [WS_METHODS.deviceEasAccount]: (input) => deviceService.easAccount(input),
    [WS_METHODS.deviceSimlockIdentity]: (input) => deviceService.simlockIdentity(input),
    [WS_METHODS.deviceList]: (input) =>
      input.inspectOnly && !input.updateTool
        ? deviceService.inspect
        : authorizeEffect(
            requiredScopeForDeviceList(input),
            input.updateTool
              ? deviceService.updateTool(input.updateTool)
              : input.retryHostId
                ? deviceService.retryHost(input.retryHostId)
                : deviceService.list,
          ),
    [WS_METHODS.deviceOpen]: (input) =>
      threadWorkspaceRoot(input.threadId).pipe(
        Effect.flatMap((workspaceRoot) => deviceService.open(input, { workspaceRoot })),
      ),
    [WS_METHODS.deviceClose]: (input) => deviceService.close(input),
    [WS_METHODS.deviceShutdown]: (input) => deviceService.shutdown(input),
    [WS_METHODS.deviceDetail]: (input) => deviceService.detail(input),
    [WS_METHODS.deviceAction]: (input) => deviceService.action(input),
    [WS_METHODS.subscribeDeviceState]: (_input) => DeviceService.stateStream(deviceService),
    [WS_METHODS.previewStopLocalServer]: (input) => portDiscovery.stopServer(input),
    [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
      Stream.callback<DiscoveredLocalServerList>((queue) =>
        Effect.gen(function* () {
          const configuredUrls = input.configuredUrls ?? [];
          yield* portDiscovery.retain;
          const initial = yield* portDiscovery.scan(configuredUrls);
          const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
          yield* Queue.offer(queue, {
            servers: initial,
            scannedAt: initialScannedAt,
            configuredUrlProbing: true,
          });
          yield* portDiscovery.subscribe({ configuredUrls, initialSnapshot: initial }, (servers) =>
            Effect.gen(function* () {
              const scannedAt = DateTime.formatIso(yield* DateTime.now);
              yield* Queue.offer(queue, {
                servers,
                scannedAt,
                configuredUrlProbing: true,
              });
            }),
          );
        }),
      ),
    [WS_METHODS.subscribeServerConfig]: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const usageLimitsCommand = input.usageLimitsCommand === true;
          const workspaceSnapshotsOnDemand =
            input.workspaceSnapshotsOnDemand === true || isAppSession;
          // Only providers that can scan a cwd answer the client's on-demand catalog fetch.
          // Read per update, since a replaced instance can change that.
          const currentCatalogsPerCwd =
            workspaceSnapshotsOnDemand && input.providerCatalogsOnDemand === true
              ? providerInstances.listInstances.pipe(
                  Effect.map(
                    (instances) =>
                      new Set(
                        instances
                          .filter((instance) => instance.snapshotForCwd !== undefined)
                          .map((instance) => instance.instanceId),
                      ),
                  ),
                )
              : Effect.succeed(new Set<string>());
          // Subscribed before the snapshot so no provider change falls between them.
          const providerChanges = yield* providerRegistry.subscribeChanges;
          const catalogDigests = input.providerCatalogDigests === true;
          // Buffer changes through discovery and the initial snapshot's send.
          const keybindingsChanges = yield* keybindings.subscribeChanges;
          const settingsChanges = yield* serverSettings.subscribeChanges;
          const remoteTargets = yield* Effect.forkScoped(remoteOpenTargets.resolveTargets(), {
            startImmediately: true,
          });
          const directResult = yield* Effect.forkScoped(
            directEndpoints
              .resolve()
              .pipe(Effect.catchCause(() => directEndpoints.resolveAvailable())),
            { startImmediately: true },
          );
          const config = yield* loadServerConfig({
            usageLimitsCommand,
            workspaceSnapshotsOnDemand,
            deferNetworkDiscovery: true,
            catalogsPerCwd: yield* currentCatalogsPerCwd,
            catalogDigests,
          });
          const keybindingsUpdates = keybindingsChanges.pipe(
            Stream.map((event) => ({
              version: 1 as const,
              type: "keybindingsUpdated" as const,
              payload: {
                keybindings: event.keybindings,
                issues: event.issues,
              },
            })),
          );
          const providerStatuses = Stream.zipLatestWith(
            // The registry stream carries changes only. Seed it with the current
            // providers so a source refresh that lands before any provider change
            // still pairs up and reaches the client.
            Stream.concat(Stream.fromEffect(providerRegistry.getProviders), providerChanges),
            usageLimitSources.streamChanges.pipe(
              Stream.changesWith(usageLimitsCommand ? sameUsageLimitCommandCoverage : () => true),
            ),
            (providers, sources) =>
              usageLimitsCommand ? withUsageLimitsCommands(providers, sources) : providers,
          ).pipe(
            // Stripped before the de-dupe below, so snapshot-only changes send nothing.
            Stream.mapEffect((commandProviders) =>
              workspaceSnapshotsOnDemand
                ? currentCatalogsPerCwd.pipe(
                    Effect.map((catalogsPerCwd) =>
                      withoutWorkspaceSnapshots(commandProviders, catalogsPerCwd, catalogDigests),
                    ),
                  )
                : Effect.succeed(commandProviders),
            ),
            // Both sides replay their current value, so the first pairing normally
            // repeats the snapshot the client already holds. Compare against that
            // snapshot rather than dropping blindly: a refresh that landed between
            // the snapshot and the subscription still goes out.
            (updates) => Stream.concat(rpcInitialItems([config.providers]), updates),
            Stream.changesWith(
              (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
            ),
            Stream.drop(1),
            Stream.map((providers) => ({
              version: 1 as const,
              type: "providerStatuses" as const,
              payload: { providers },
            })),
            Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
          );
          // Gated on the subscriber's capability flag because an
          // already-shipped client decodes this stream against the old
          // event union and its whole config subscription dies on an
          // unknown member.
          const environmentThemeUpdates =
            input.environmentThemes === true
              ? environmentTheme.streamChanges.pipe(
                  Stream.map((themes) => ({
                    version: 1 as const,
                    type: "environmentThemesUpdated" as const,
                    payload: { themes },
                  })),
                )
              : Stream.empty;
          const usageLimitSourceUpdates =
            input.usageLimitSources === true
              ? usageLimitSources.streamChanges.pipe(
                  Stream.map((sources) => ({
                    version: 1 as const,
                    type: "usageLimitSourcesUpdated" as const,
                    payload: { sources },
                  })),
                )
              : Stream.empty;
          const settingsUpdates = settingsChanges.pipe(
            Stream.map((settings) =>
              ServerSettings.redactServerSettingsForClient(settings, settingsClient),
            ),
            Stream.map((settings) => ({
              version: 1 as const,
              type: "settingsUpdated" as const,
              payload: { settings },
            })),
          );

          const liveUpdates = Stream.merge(
            keybindingsUpdates,
            Stream.merge(
              providerStatuses,
              Stream.merge(
                settingsUpdates,
                Stream.merge(environmentThemeUpdates, usageLimitSourceUpdates),
              ),
            ),
          );

          // The Squires switch applies live; clients learn it from a fresh snapshot.
          const environmentChanges = squireSwitch.changes.pipe(
            Stream.mapEffect(() => serverEnvironment.getDescriptor),
          );
          const remoteResult = yield* Effect.sync(() => remoteTargets.pollUnsafe());
          const initialConfig =
            remoteResult?._tag === "Success"
              ? { ...config, remoteOpenTargets: remoteResult.value }
              : config;
          const updates = withLateConfigDiscovery(
            initialConfig,
            liveUpdates,
            externalLauncher,
            {
              resolveTargets: () => Fiber.join(remoteTargets),
            },
            { resolve: () => Fiber.join(directResult) },
            environmentChanges,
          );
          return Stream.concat(
            rpcInitialItems([
              { version: 1 as const, type: "snapshot" as const, config: initialConfig },
            ]),
            updates,
          ).pipe(
            AppStreamFilter.filterServerConfigStreamForSubject(currentSession.subject),
            // Last, so a delta is taken from what this client was really sent.
            input.providerStatusDeltas === true ? withProviderStatusDeltas : (events) => events,
          );
        }),
      ),
    [WS_METHODS.subscribeServerLifecycle]: (_input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const liveBuffer = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
          yield* Effect.forkScoped(
            lifecycleEvents.stream.pipe(
              Stream.runForEach((event) => Queue.offer(liveBuffer, event)),
            ),
            { startImmediately: true },
          );
          const snapshot = yield* lifecycleEvents.snapshot;
          const snapshotEvents = Array.from(snapshot.events).toSorted(
            (left, right) => left.sequence - right.sequence,
          );
          const liveEvents = Stream.fromQueue(liveBuffer).pipe(
            Stream.filter((event) => event.sequence > snapshot.sequence),
          );
          return Stream.concat(rpcInitialItems(snapshotEvents), liveEvents);
        }),
      ).pipe(Stream.map(AppStreamFilter.filterLifecycleEventForSubject(currentSession.subject))),
    [WS_METHODS.subscribeAuthAccess]: (_input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const liveBuffer = yield* Queue.unbounded<
            PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange
          >();
          // Each store subscribes only when consumed, so start both before the snapshot read.
          yield* Effect.forkScoped(
            Stream.runForEach(bootstrapCredentials.streamChanges, (change) =>
              Queue.offer(liveBuffer, change),
            ),
            { startImmediately: true },
          );
          yield* Effect.forkScoped(
            Stream.runForEach(sessions.streamChanges, (change) => Queue.offer(liveBuffer, change)),
            { startImmediately: true },
          );
          const initialSnapshot = yield* loadAuthAccessSnapshot();
          const revisionRef = yield* Ref.make(1);

          const liveEvents: Stream.Stream<AuthAccessStreamEvent, AuthAccessStreamError> =
            Stream.fromQueue(liveBuffer).pipe(
              Stream.mapEffect((change) =>
                Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                  Effect.flatMap((revision) =>
                    // Device trust has no incremental event older clients could decode.
                    change.type === "connectDevicesChanged"
                      ? loadAuthAccessSnapshot().pipe(
                          Effect.map((payload): AuthAccessStreamEvent => ({
                            version: 1,
                            revision,
                            type: "snapshot",
                            payload,
                          })),
                        )
                      : Effect.succeed(toAuthAccessStreamEvent(change, revision, currentSessionId)),
                  ),
                ),
              ),
            );

          return Stream.concat(
            rpcInitialItems([
              {
                version: 1 as const,
                revision: 1,
                type: "snapshot" as const,
                payload: initialSnapshot,
              },
            ]),
            liveEvents,
          );
        }),
      ),
    [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
      Stream.unwrap(
        Effect.map(resourceTelemetry.subscribe, ({ latest, changes }) =>
          Stream.concat(Stream.make(latest), changes),
        ),
      ),
  });
  return handlers;
});

// One `toLayer` over every WS handler runs past TypeScript's instantiation
// budget, and the failed inference widens the layer's requirements to `any`.
// Lecturn's RPCs get their own groups so each `toLayer` stays within it;
// RpcServer finds handlers by tag, so the layers serve the one WsRpcGroup.
type ContextualRpcTag = (typeof CONTEXTUAL_WS_METHODS)[keyof typeof CONTEXTUAL_WS_METHODS];
type AppsRpcTag = (typeof APPS_WS_METHODS)[keyof typeof APPS_WS_METHODS];
type SquireRpcTag = (typeof SquireRpcs)[number]["_tag"];
const LECTURN_WS_METHODS = [
  WS_METHODS.staveGetStatus,
  WS_METHODS.staveSpaceStatus,
  WS_METHODS.staveSagaStatus,
  WS_METHODS.staveListRepos,
  WS_METHODS.staveListSpaces,
  WS_METHODS.staveListSagas,
  WS_METHODS.staveMemoryProviders,
  WS_METHODS.staveDryRun,
  WS_METHODS.staveRunOperation,
  WS_METHODS.staveObserveOperation,
  WS_METHODS.threadDecisionsFundingStatus,
  WS_METHODS.threadDecisionsFunding,
  WS_METHODS.threadDecisionsList,
  WS_METHODS.threadDecisionsGet,
  WS_METHODS.threadDecisionsMutate,
  WS_METHODS.threadDecisionsSettings,
  WS_METHODS.threadDecisionsStatus,
  WS_METHODS.threadDecisionsSourceWindow,
  WS_METHODS.threadDecisionsScan,
  WS_METHODS.threadDecisionsExport,
  WS_METHODS.threadDecisionsSubscribe,
  WS_METHODS.threadNotesList,
  WS_METHODS.threadNotesCreate,
  WS_METHODS.threadNotesUpdate,
  WS_METHODS.threadNotesDelete,
  WS_METHODS.pullRequestWatchList,
  WS_METHODS.pullRequestWatchTrack,
  WS_METHODS.pullRequestWatchCommand,
  WS_METHODS.pullRequestWatchConfigure,
  WS_METHODS.sagaWorkbenchGetSnapshot,
  WS_METHODS.sagaWorkbenchGetEvidence,
  WS_METHODS.sagaWorkbenchGetActivity,
  WS_METHODS.sagaWorkbenchConfigure,
  WS_METHODS.sagaWorkbenchSetStage,
  WS_METHODS.sagaWorkbenchApprove,
  WS_METHODS.sagaWorkbenchComplete,
  WS_METHODS.sagaWorkbenchReopen,
  WS_METHODS.sagaWorkbenchSummarize,
  WS_METHODS.externalSessionsList,
  WS_METHODS.cloudCreateManualLinkProof,
  WS_METHODS.cloudApplyManualRelayConfig,
  ORCHESTRATION_V2_WS_METHODS.previewCheckpointRevert,
] as const;
type LecturnRpcTag = (typeof LECTURN_WS_METHODS)[number];
type WsRpcTag = RpcGroup.Rpcs<typeof ServerWsRpcGroup>["_tag"];
const lecturnRpcTags: ReadonlySet<string> = new Set(LECTURN_WS_METHODS);
const forkGroupRpcTags = [
  ...Object.values(CONTEXTUAL_WS_METHODS),
  ...Object.values(APPS_WS_METHODS),
  ...SquireRpcs.map((rpc) => rpc._tag),
  ...LECTURN_WS_METHODS,
] as const;
const forkGroupRpcTagSet: ReadonlySet<string> = new Set(forkGroupRpcTags);
// The remaining orchestration RPCs get their own group too; the core group alone outgrew the budget.
type OrchestrationRpcTag = Extract<
  Exclude<WsRpcTag, ContextualRpcTag | AppsRpcTag | SquireRpcTag | LecturnRpcTag>,
  `orchestration.${string}`
>;
// So do the issue RPCs, which upstream also splits off.
type IssueRpcTag = Extract<WsRpcTag, `issues.${string}` | `issueTrackers.${string}`>;
const isIssueRpcTag = (tag: string): tag is IssueRpcTag =>
  tag.startsWith("issues.") || tag.startsWith("issueTrackers.");
// The two largest upstream families, split off for the same budget.
type ServerRpcTag = Extract<WsRpcTag, `server.${string}` | `pullRequests.${string}`>;
const isServerRpcTag = (tag: string): tag is ServerRpcTag =>
  tag.startsWith("server.") || tag.startsWith("pullRequests.");
const isOrchestrationRpcTag = (tag: string): tag is OrchestrationRpcTag =>
  tag.startsWith("orchestration.") && !forkGroupRpcTagSet.has(tag);
const WsCoreRpcGroup = ServerWsRpcGroup.omit(
  ...forkGroupRpcTags,
  ...[...ServerWsRpcGroup.requests.keys()].filter(isOrchestrationRpcTag),
  ...[...ServerWsRpcGroup.requests.keys()].filter(isIssueRpcTag),
  ...[...ServerWsRpcGroup.requests.keys()].filter(isServerRpcTag),
);
const WsServerRpcGroup = ServerWsRpcGroup.omit(
  ...([...ServerWsRpcGroup.requests.keys()].filter((tag) => !isServerRpcTag(tag)) as Array<
    Exclude<WsRpcTag, ServerRpcTag>
  >),
);
const WsIssueRpcGroup = ServerWsRpcGroup.omit(
  ...([...ServerWsRpcGroup.requests.keys()].filter((tag) => !isIssueRpcTag(tag)) as Array<
    Exclude<WsRpcTag, IssueRpcTag>
  >),
);
const WsOrchestrationRpcGroup = ServerWsRpcGroup.omit(
  ...([...ServerWsRpcGroup.requests.keys()].filter((tag) => !isOrchestrationRpcTag(tag)) as Array<
    Exclude<WsRpcTag, OrchestrationRpcTag>
  >),
);
const WsContextualRpcGroup = RpcGroup.make(...ContextualRpcs);
const WsAppsRpcGroup = RpcGroup.make(...AppsRpcs);
const WsSquireRpcGroup = RpcGroup.make(...SquireRpcs);
const WsLecturnRpcGroup = ServerWsRpcGroup.omit(
  ...([...ServerWsRpcGroup.requests.keys()].filter((tag) => !lecturnRpcTags.has(tag)) as Array<
    Exclude<WsRpcTag, LecturnRpcTag>
  >),
);

/** The handler groups that together serve WsRpcGroup (exported for wiring tests). */
export const WS_RPC_HANDLER_GROUPS = {
  core: WsCoreRpcGroup,
  orchestration: WsOrchestrationRpcGroup,
  issues: WsIssueRpcGroup,
  server: WsServerRpcGroup,
  contextual: WsContextualRpcGroup,
  apps: WsAppsRpcGroup,
  squire: WsSquireRpcGroup,
  lecturn: WsLecturnRpcGroup,
} as const;

export const layerWsRpc = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  clientAnalyticsProps: Readonly<Record<string, unknown>>,
  serverBrowser: ServerBrowser.ServerBrowser["Service"],
  reportProfiles: ServerBrowser.ProfileReporter,
  settingsClient: { readonly secretReferences: boolean },
) =>
  Layer.unwrap(
    makeWsRpcHandlers(
      currentSession,
      clientAnalyticsProps,
      serverBrowser,
      reportProfiles,
      settingsClient,
    ).pipe(
      Effect.map((handlers) => {
        const coreHandlers: Omit<
          typeof handlers,
          | ContextualRpcTag
          | AppsRpcTag
          | SquireRpcTag
          | LecturnRpcTag
          | OrchestrationRpcTag
          | IssueRpcTag
          | ServerRpcTag
        > = handlers;
        const orchestrationHandlers: Pick<typeof handlers, OrchestrationRpcTag> = handlers;
        const issueHandlers: Pick<typeof handlers, IssueRpcTag> = handlers;
        const serverHandlers: Pick<typeof handlers, ServerRpcTag> = handlers;
        const contextualHandlers: Pick<typeof handlers, ContextualRpcTag> = handlers;
        const appsHandlers: Pick<typeof handlers, AppsRpcTag> = handlers;
        const squireHandlers: Pick<typeof handlers, SquireRpcTag> = handlers;
        const lecturnHandlers: Pick<typeof handlers, LecturnRpcTag> = handlers;
        return Layer.mergeAll(
          WsCoreRpcGroup.toLayer(coreHandlers),
          WsOrchestrationRpcGroup.toLayer(orchestrationHandlers),
          WsIssueRpcGroup.toLayer(issueHandlers),
          WsServerRpcGroup.toLayer(serverHandlers),
          WsContextualRpcGroup.toLayer(contextualHandlers),
          WsAppsRpcGroup.toLayer(appsHandlers),
          WsSquireRpcGroup.toLayer(squireHandlers),
          WsLecturnRpcGroup.toLayer(lecturnHandlers),
        );
      }),
    ),
  );

// Default socket-level Defect frames end every pending client request.
export const WS_RPC_SERVER_OPTIONS = {
  disableTracing: true,
  disableFatalDefects: true,
} as const;

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const serverBrowser = yield* ServerBrowser.ServerBrowser;
    const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
    const npmRelease = yield* NpmRelease.NpmRelease;
    const pullRequests = yield* PullRequestService.PullRequestService;
    const issues = yield* IssueService.IssueService;
    const threadIssues = yield* ThreadIssueService.ThreadIssueService;
    const issueTrackers = yield* IssueTrackerConnections.IssueTrackerConnections;
    const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
    const threadNotes = yield* ThreadNoteService;
    const threadDecisions = yield* DecisionService;
    const contextual = yield* ContextualService;
    const contextualSettings = yield* ContextualSettings;
    const pullRequestWatches = yield* LecturnPullRequestWatchService;
    const staveOperations = yield* StaveOperations.StaveOperations;
    const sagaWorkbench = yield* SagaWorkbenchService;
    const peerLinks = yield* PeerLinks.PeerLinks;
    const peerLinkRequests = yield* PeerLinkRequests.PeerLinkRequests;
    const peerThreadRelay = yield* PeerThreadRelay.PeerThreadRelay;
    const peerClientPairing = yield* PeerClientPairing.PeerClientPairing;
    // Lecturn server-lifetime services shared by every connection (one provide
    // keeps the per-connection layer within the type checker's budget). Stave
    // operations outlive the socket that started them, so every connection
    // attaches to the one registry.
    const lecturnContext = yield* Effect.context<
      | StaveAdmission.StaveAdmission
      | StaveBinary
      | StaveCli
      | StaveConfigReader
      | StaveRpcRuntime
      | ProjectionStoreV2.ProjectionStoreV2
      | CheckpointStore.CheckpointStore
      | AppsServices
    >();
    const lecturnServices = Layer.succeedContext(
      Context.merge(
        lecturnContext,
        Context.make(LecturnPullRequestWatchService, pullRequestWatches),
      ).pipe(
        Context.add(ThreadNoteService, threadNotes),
        Context.add(DecisionService, threadDecisions),
        Context.add(ContextualService, contextual),
        Context.add(ContextualSettings, contextualSettings),
        Context.add(StaveOperations.StaveOperations, staveOperations),
        Context.add(SagaWorkbenchService, sagaWorkbench),
        Context.add(PeerLinks.PeerLinks, peerLinks),
        Context.add(PeerLinkRequests.PeerLinkRequests, peerLinkRequests),
        Context.add(PeerThreadRelay.PeerThreadRelay, peerThreadRelay),
        Context.add(PeerClientPairing.PeerClientPairing, peerClientPairing),
      ),
    );
    const sql = yield* SqlClient.SqlClient;
    return HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = requestUrl(request);
        if (Option.isNone(url) || !hasCompatibleOrchestrationProtocol(url.value)) {
          return HttpServerResponse.jsonUnsafe(
            {
              code: "orchestration_protocol_incompatible",
              message: `Update this client to one that supports orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION}.`,
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
            },
            { status: 426 },
          );
        }
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const analytics = yield* AnalyticsService.AnalyticsService;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request, "rpc").pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        // Desktop bootstrap sessions connect to their own backend, including same-machine WSL.
        if (session.subject === "desktop-bootstrap") {
          delete NodeHttpServerRequest.toIncomingMessage(request).headers[
            "sec-websocket-extensions"
          ];
        }
        const clientAnalyticsProps = readClientAnalyticsProps(request);
        yield* analytics.recordOwners(readClientOwners(request), "client");
        const reportProfiles = yield* serverBrowser.profileReporter;
        const rpcWebSocketHttpEffect = yield* Effect.gen(function* () {
          const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
          yield* RpcServer.make(ServerWsRpcGroup, WS_RPC_SERVER_OPTIONS).pipe(
            Effect.provideService(RpcServer.Protocol, withOutputWindow(protocol)),
            Effect.provide(
              Layer.merge(
                AppRpcAuthorization.layer(session, (method, payload) => {
                  // Anonymous product signal: the feature and its enum variant,
                  // credited to the connecting client's surface only.
                  const usage = featureUsage(method, payload);
                  return usage === undefined
                    ? Effect.void
                    : analytics
                        .record("feature.used", {
                          ...usage,
                          ...(clientAnalyticsProps.surface === undefined
                            ? {}
                            : { surface: clientAnalyticsProps.surface }),
                        })
                        .pipe(Effect.ignore);
                }).pipe(Layer.provide(lecturnServices)),
                rpcInstrumentationLayer,
              ),
            ),
            Effect.forkScoped,
          );
          return httpEffect;
        }).pipe(
          Effect.provide(
            layerWsRpc(
              session,
              clientAnalyticsProps,
              serverBrowser,
              reportProfiles,
              readSettingsClient(url.value),
            ).pipe(
              Layer.provideMerge(RpcSerialization.layerJson),
              // Handler-context reporters see only request defects, not server-wide defects.
              Layer.provide(DefectReporter.layer),
              Layer.provide(AcpRegistrySessions.layer),
              Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
              // Installs outlive the connection that started them and lock across clients.
              Layer.provide(
                Layer.succeed(
                  ProviderMaintenanceRunner.ProviderMaintenanceRunner,
                  providerMaintenanceRunner,
                ),
              ),
              Layer.provide(Layer.succeed(NpmRelease.NpmRelease, npmRelease)),
              Layer.provide(Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, serverSelfUpdate)),
              // Share server-lifetime PR caches so WS mutations invalidate every client's HTTP diffs.
              Layer.provide(Layer.succeed(PullRequestService.PullRequestService, pullRequests)),
              Layer.provide(Layer.succeed(IssueService.IssueService, issues)),
              Layer.provide(Layer.succeed(ThreadIssueService.ThreadIssueService, threadIssues)),
              Layer.provide(
                Layer.succeed(IssueTrackerConnections.IssueTrackerConnections, issueTrackers),
              ),
              Layer.provide(OtlpEndpointCheck.layer),
              Layer.provide(
                Layer.succeed(
                  PullRequestReviewGuideService.PullRequestReviewGuideService,
                  reviewGuides,
                ),
              ),
              Layer.provide(lecturnServices),
              Layer.provide(
                SourceControlDiscovery.layer.pipe(
                  Layer.provide(
                    SourceControlProviderRegistry.layer.pipe(
                      Layer.provide(SourceControlBuiltInDrivers.layer),
                      Layer.provideMerge(GitVcsDriver.layer),
                      Layer.provide(
                        VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
        const splitFrames = url.value.searchParams.has(SOCKET_FRAME_PARTS_QUERY_PARAM);
        const framedRpcWebSocketHttpEffect = rpcWebSocketHttpEffect.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            // The RPC server upgrades the request itself, so its socket is
            // wrapped through the request it reads.
            Object.create(request, {
              upgrade: {
                value: Effect.map(request.upgrade, (socket) =>
                  withSocketHeartbeat(splitFrames ? splitLargeSocketFrames(socket) : socket),
                ),
              },
            }),
          ),
        );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () =>
            Effect.raceFirst(
              framedRpcWebSocketHttpEffect,
              sessions.awaitInvalidation(session.sessionId, session.proofKeyThumbprint).pipe(
                Effect.as(HttpServerResponse.empty()),
                Effect.catchTags({
                  SessionCredentialVerificationError: (error) =>
                    failEnvironmentInternal("internal_error", error),
                }),
              ),
            ),
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
        }),
      ),
    );
  }),
).pipe(Layer.provide(NpmRelease.layer));

/** Separately imported repositories and canonical aliases retain their Stave ownership. */
export const checkStaveWorktreeRpcOwnership = Effect.fn("checkStaveWorktreeRpcOwnership")(
  function* (
    shells: Pick<StaveProjectShells["Service"], "list" | "getActiveByWorkspaceRoot">,
    admission: StaveAdmission.StaveAdmission["Service"],
    input: {
      readonly operation: string;
      readonly intent: "vcs.createWorktree" | "pr.prepare";
      readonly cwd: string;
    },
  ) {
    const { operation, intent, cwd } = input;
    const owner = yield* shells.list.pipe(
      Effect.flatMap((projects) =>
        Effect.gen(function* () {
          for (const project of projects) {
            if (project.stave == null) continue;
            const roots = [
              project.workspaceRoot,
              ...(project.stave.primaryRepoPath ? [project.stave.primaryRepoPath] : []),
              ...project.stave.repos.map((repo) =>
                NodePath.resolve(project.workspaceRoot, repo.path),
              ),
            ];
            for (const root of roots) {
              if (yield* isPathUnder(root, cwd)) return Option.some(project);
            }
          }
          return yield* shells.getActiveByWorkspaceRoot(cwd);
        }),
      ),
      Effect.mapError(
        (cause) =>
          new GitCommandError({
            operation,
            command: "git",
            cwd,
            detail: `failed to resolve the project owning ${cwd}`,
            cause,
          }),
      ),
    );
    yield* admission
      .check(
        Option.isSome(owner)
          ? { projectRoot: owner.value.workspaceRoot, projectId: owner.value.id, intent }
          : { projectRoot: cwd, intent },
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new GitCommandError({
              operation,
              command: "git",
              cwd,
              detail: error.message,
              cause: error,
            }),
        ),
      );
  },
);
