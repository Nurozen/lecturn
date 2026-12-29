import { scopeProjectRef } from "@lecturn/client-runtime/environment";
import { staveForcedEnvMode } from "@lecturn/client-runtime/state/projectGit";
import type { EnvironmentThreadShell } from "@lecturn/client-runtime/state/shell";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationProjectShell,
  ProjectId,
  RuntimeMode,
  ScopedProjectRef,
  ThreadEnvMode,
} from "@lecturn/contracts";
import type { ComposerThreadDraftState, DraftThreadEnvMode } from "../composerDraftStore";

type ComposerModelSelectionState = Pick<
  ComposerThreadDraftState,
  "activeProvider" | "modelSelectionByProvider" | "modelSelectionExplicit"
>;

interface ThreadContextLike {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}

interface NewThreadHandler {
  (
    projectRef: ScopedProjectRef,
    options?: {
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: DraftThreadEnvMode;
      startFromOrigin?: boolean;
    },
  ): Promise<unknown>;
}

export interface ChatThreadActionContext {
  readonly activeDraftThread: ThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
}

/**
 * The default-env-mode sources a new draft can settle without reading
 * lecturn.json. The file is only consulted when neither a forced mode (Stave
 * space) nor the per-project setting decides, mirroring the priority order in
 * `resolveDefaultThreadEnvMode`.
 */
export function resolveNewThreadEnvModeSources(
  project:
    | (Pick<OrchestrationProjectShell, "defaultThreadEnvMode" | "workspaceRoot"> & {
        readonly stave?: OrchestrationProjectShell["stave"];
      })
    | undefined,
): {
  forcedMode: ThreadEnvMode | undefined;
  projectSetting: ThreadEnvMode | null | undefined;
  consultProjectFile: boolean;
} {
  const forcedMode = staveForcedEnvMode(project);
  const projectSetting = project?.defaultThreadEnvMode;
  return {
    forcedMode,
    projectSetting,
    consultProjectFile: project !== undefined && forcedMode === undefined && projectSetting == null,
  };
}

export function resolveNewDraftStartFromOrigin(input: {
  envMode: DraftThreadEnvMode;
  newWorktreesStartFromOrigin: boolean;
}): boolean {
  return input.envMode === "worktree" && input.newWorktreesStartFromOrigin;
}

export function resolveNewThreadModelSelectionOverride(input: {
  readonly projectDefaultSelection: ModelSelection | null;
  readonly carrySelection: ModelSelection | null;
  readonly carrySourceDraftId: string | null;
  readonly destinationDraftId: string;
}): ModelSelection | null {
  return (
    input.projectDefaultSelection ??
    (input.carrySourceDraftId === input.destinationDraftId ? null : input.carrySelection)
  );
}

interface ThreadModeSource {
  readonly runtimeMode?: RuntimeMode | null | undefined;
}

/**
 * The composer's override (what the controls show), then the persisted thread, then the
 * draft. Null means nothing to carry; the caller falls back to its own default.
 */
export function resolveCarriedThreadModes(sources: {
  readonly composer: ThreadModeSource | null | undefined;
  readonly shell: ThreadModeSource | null | undefined;
  readonly draft: ThreadModeSource | null | undefined;
}): { runtimeMode: RuntimeMode | null } {
  const { composer, shell, draft } = sources;
  return {
    runtimeMode: composer?.runtimeMode ?? shell?.runtimeMode ?? draft?.runtimeMode ?? null,
  };
}

export function hasExplicitComposerModelSelection(
  draft: ComposerModelSelectionState | null | undefined,
): boolean {
  const activeProvider = draft?.activeProvider;
  return (
    draft?.modelSelectionExplicit === true &&
    activeProvider !== null &&
    activeProvider !== undefined &&
    draft.modelSelectionByProvider[activeProvider] !== undefined
  );
}

export function threadHasStarted(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "itemCount" | "runtime"> | null | undefined,
): boolean {
  return Boolean(thread && (thread.latestRun !== null || thread.itemCount > 0 || thread.runtime));
}

/**
 * A draft is seeded from sticky state, project defaults, prompt links, or a carried selection.
 * That seed is what an unstarted thread sends; once the thread has started, its own selection
 * wins unless the user picked a model or traits for it.
 */
export function draftModelSelectionApplies(
  draft: Pick<ComposerThreadDraftState, "modelSelectionExplicit"> | null | undefined,
  threadStarted: boolean,
): boolean {
  return !threadStarted || draft?.modelSelectionExplicit === true;
}

export function resolveThreadActionProjectRef(
  context: ChatThreadActionContext,
): ScopedProjectRef | null {
  if (context.activeThread) {
    return scopeProjectRef(context.activeThread.environmentId, context.activeThread.projectId);
  }
  if (context.activeDraftThread) {
    return scopeProjectRef(
      context.activeDraftThread.environmentId,
      context.activeDraftThread.projectId,
    );
  }
  return context.defaultProjectRef;
}

export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return false;
  }

  await context.handleNewThread(projectRef);
  return true;
}
