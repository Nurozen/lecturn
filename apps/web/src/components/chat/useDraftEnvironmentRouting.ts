import { useAtomValue } from "@effect/atom-react";
import { useLoadBalancedEnvironment } from "../../hooks/useLoadBalancedEnvironment";
import { useLogicalProjectEnvironments } from "../../hooks/useLogicalProjectEnvironments";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  type EnvironmentId,
  type ProjectId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ThreadContextRecord,
} from "@lecturn/contracts";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@lecturn/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";
import { isTriagePrompt, replaceTriagePlaybookLink } from "@lecturn/shared/triagePrompt";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { accountByEnvironmentIdAtom } from "../../cloud/connectAccounts";
import {
  canAutomaticallyRetargetDraft,
  canAutomaticallyRouteToEnvironment,
} from "../../lib/automaticEnvironment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@lecturn/client-runtime/state/project-grouping";
import { useComposerDraftStore, DraftId } from "../../composerDraftStore";
import { type EnvironmentPresentation, useEnvironmentProviders } from "../../state/environments";
import { currentClientMetadata } from "../../connection/platform";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { DraftSessionState } from "../../composerDraftStore";
import { loadBalancingSendWarning } from "./composerSend.logic";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { seedDraftModelSelection } from "../../lib/seedDraftModelSelection";
import { draftFanoutSelectionsAtom } from "./chatViewSend";
import { msg, useGT } from "gt-react";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { m } from "~/i18n/messages";

const EMPTY_ENVIRONMENT_IDS: readonly EnvironmentId[] = [];

interface DraftEnvironmentRoutingInput {
  readonly environmentId: EnvironmentId;
  readonly draftId: DraftId | null;
  readonly draftThread: DraftSessionState | null;
  readonly composerRef: ComposerHandleRef;
  readonly envLocked: boolean;
  readonly automaticEnvironment: boolean;
  readonly logicalProjectEnvironments: ReturnType<typeof useLogicalProjectEnvironments>;
  readonly environmentById: ReadonlyMap<EnvironmentId, EnvironmentPresentation>;
  readonly providersByEnvironment: ReturnType<typeof useEnvironmentProviders>;
  readonly loadBalancingSettings: {
    readonly loadBalancingWeights: Readonly<Record<string, number>>;
  };
  readonly referencedThreadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly activeProviderInstanceId: ProviderInstanceId | null;
  readonly activeProviderStatus: ServerProvider | null;
  readonly activeProjectId: ProjectId | null;
  readonly activeProjectKey: string | null;
  readonly activeProjectIsScratch: boolean;
  readonly projectGroupingSettings: ReturnType<typeof selectProjectGroupingSettings>;
  readonly sendInFlightRef: { readonly current: boolean };
}

// Multiple-model selections are kept per route, so a draft moving machine takes them along.
function carryFanoutSelections(
  draft: Pick<DraftSessionState, "environmentId" | "threadId">,
  environmentId: EnvironmentId,
) {
  if (draft.environmentId === environmentId) return;
  const selectionsOn = (id: EnvironmentId) =>
    draftFanoutSelectionsAtom(scopedThreadKey(scopeThreadRef(id, draft.threadId)));
  appAtomRegistry.set(
    selectionsOn(environmentId),
    appAtomRegistry.get(selectionsOn(draft.environmentId)),
  );
}

/**
 * Which machine an unsent draft runs on: automatic load balancing across the
 * project's machines, or a manual switch, which may first open a scratch
 * project on the target machine. A triage draft takes its session along: the
 * target machine prepares one, and the playbook link follows.
 */
export function useDraftEnvironmentRouting(input: DraftEnvironmentRoutingInput) {
  const gt = useGT();
  const {
    environmentId,
    draftId,
    draftThread,
    composerRef,
    envLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    activeProviderStatus,
    activeProjectId,
    activeProjectKey,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  } = input;
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const setComposerDraftModelSelection = useComposerDraftStore((store) => store.setModelSelection);
  const getDraftSession = useComposerDraftStore((store) => store.getDraftSession);
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  const setPrompt = useComposerDraftStore((store) => store.setPrompt);
  const prepareTriage = useAtomCommand(serverEnvironment.prepareTriage, { reportFailure: false });
  const setLogicalProjectDraftThreadId = useComposerDraftStore(
    (store) => store.setLogicalProjectDraftThreadId,
  );
  const accountByEnvironmentId = useAtomValue(accountByEnvironmentIdAtom);
  const allProjects = useProjects();
  const { openScratchProject } = useScratchProject();
  const needsLoadBalancing = automaticEnvironment && !draftThread?.loadBalancedEnvironmentId;
  const eligibleLoadBalancingCandidates = logicalProjectEnvironments
    .filter((candidate) => {
      const environment = environmentById.get(candidate.environmentId);
      const environmentSettings = environment?.serverConfig?.settings;
      return (
        environment?.connection.phase === "connected" &&
        (loadBalancingSettings.loadBalancingWeights[candidate.environmentId] ?? 50) > 0 &&
        // A referenced thread's context only resolves on the environment that owns it.
        referencedThreadContexts.every(
          (record) => record.environmentId === candidate.environmentId,
        ) &&
        canAutomaticallyRouteToEnvironment({
          sourceEnvironmentId: environmentId,
          targetEnvironmentId: candidate.environmentId,
          accountByEnvironmentId,
          selectedProvider: activeProviderStatus,
          providers: (providersByEnvironment.get(candidate.environmentId) ?? []).map((provider) =>
            environmentSettings
              ? {
                  ...provider,
                  enabled: resolveProjectProviderInstanceEnabled(
                    environmentSettings,
                    candidate.projectId,
                    provider.instanceId,
                  ),
                }
              : provider,
          ),
        })
      );
    })
    .map((candidate) => candidate.environmentId);
  const loadBalancing = useLoadBalancedEnvironment(
    needsLoadBalancing ? eligibleLoadBalancingCandidates : EMPTY_ENVIRONMENT_IDS,
    loadBalancingSettings.loadBalancingWeights,
  );
  // The composer handle is context-provided, so the effect reads it through an event.
  const readComposerModelSelection = useEffectEvent(
    () => composerRef.current?.getSendContext().selectedModelSelection,
  );
  const readRouting = useStableCallback(() => ({ input, eligibleLoadBalancingCandidates }));
  const refreshBeforeSend = () => {
    if (
      !automaticEnvironment ||
      !draftId ||
      !draftThread?.loadBalancedEnvironmentId ||
      draftThread.promotedTo ||
      !activeProjectId ||
      !canAutomaticallyRetargetDraft({ draftId, environmentId, projectId: activeProjectId })
    )
      return null;
    const originalDraft = getDraftSession(draftId);
    const composerDraft = useComposerDraftStore.getState().getComposerDraft(draftId);
    return loadBalancing
      .refreshSelection(eligibleLoadBalancingCandidates)
      .then((nextEnvironmentId) => {
        const current = readRouting();
        if (
          current.input.draftId !== draftId ||
          !current.input.automaticEnvironment ||
          current.input.environmentId !== environmentId ||
          current.input.activeProjectId !== activeProjectId ||
          current.input.activeProjectKey !== activeProjectKey ||
          current.input.activeProviderStatus?.driver !== activeProviderStatus?.driver ||
          current.input.activeProviderInstanceId !== activeProviderInstanceId ||
          current.input.loadBalancingSettings.loadBalancingWeights !==
            loadBalancingSettings.loadBalancingWeights ||
          current.eligibleLoadBalancingCandidates.join("\n") !==
            eligibleLoadBalancingCandidates.join("\n") ||
          getDraftSession(draftId) !== originalDraft ||
          useComposerDraftStore.getState().getComposerDraft(draftId) !== composerDraft ||
          !canAutomaticallyRetargetDraft({ draftId, environmentId, projectId: activeProjectId })
        )
          return false;
        const target = current.input.logicalProjectEnvironments.find(
          (candidate) => candidate.environmentId === nextEnvironmentId,
        );
        if (!target?.projectId) {
          toastManager.add({
            type: "warning",
            ...loadBalancingSendWarning({
              pending: false,
              threadContexts: referencedThreadContexts,
              candidateEnvironmentIds: eligibleLoadBalancingCandidates,
            }),
          });
          return false;
        }
        const projectRef = scopeProjectRef(target.environmentId, target.projectId);
        if (originalDraft && target.environmentId !== originalDraft.environmentId) {
          const selection = composerRef.current?.getSendContext().selectedModelSelection;
          // Without the model shown here to carry over, the message stays on this machine.
          if (!selection || selection.instanceId !== activeProviderInstanceId) return true;
          useComposerDraftStore.getState().setModelSelection(draftId, selection, {
            replaceOptions: true,
            explicit: composerDraft?.modelSelectionExplicit === true,
          });
          carryFanoutSelections(originalDraft, target.environmentId);
        }
        // The send must read the target project's composer and provider context after retargeting.
        flushSync(() =>
          setDraftThreadContext(draftId, {
            projectRef,
            environmentSelection: "auto",
            loadBalancedEnvironmentId: target.environmentId,
            branch: originalDraft?.branch ?? null,
          }),
        );
        return true;
      });
  };
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- writes the resolved load-balanced environment into the draft store once the async pick settles
  useEffect(() => {
    if (!needsLoadBalancing || loadBalancing.pending || !draftId || sendInFlightRef.current) return;
    const target = logicalProjectEnvironments.find(
      (environment) => environment.environmentId === loadBalancing.environmentId,
    );
    if (!target?.projectId || !eligibleLoadBalancingCandidates.includes(target.environmentId))
      return;
    const current = useComposerDraftStore.getState().getComposerDraft(draftId);
    if (
      !activeProjectId ||
      !canAutomaticallyRetargetDraft({ draftId, environmentId, projectId: activeProjectId })
    )
      return;
    if (target.environmentId !== environmentId) {
      const selection = readComposerModelSelection();
      if (!selection || selection.instanceId !== activeProviderInstanceId) return;
      // Keep the model shown before routing, even if the target has different defaults.
      setComposerDraftModelSelection(draftId, selection, {
        replaceOptions: true,
        explicit: current?.modelSelectionExplicit === true,
      });
    }
    const draft = getDraftSession(draftId);
    if (draft) carryFanoutSelections(draft, target.environmentId);
    setDraftThreadContext(draftId, {
      projectRef: scopeProjectRef(target.environmentId, target.projectId),
      environmentSelection: "auto",
      loadBalancedEnvironmentId: target.environmentId,
    });
  }, [
    needsLoadBalancing,
    loadBalancing.pending,
    loadBalancing.environmentId,
    eligibleLoadBalancingCandidates,
    environmentId,
    activeProjectId,
    activeProviderInstanceId,
    draftId,
    logicalProjectEnvironments,
    sendInFlightRef,
    getDraftSession,
    setDraftThreadContext,
    setComposerDraftModelSelection,
  ]);
  const onAutoEnvironment = () => {
    if (envLocked || !draftId || sendInFlightRef.current) return;
    if (
      !activeProjectId ||
      !canAutomaticallyRetargetDraft({ draftId, environmentId, projectId: activeProjectId })
    ) {
      toastManager.add({
        type: "warning",
        id: "load-balancing-attachments",
        title: m(msg("Keep attachments and context on this machine")),
        description: m(
          msg(
            "Choose a machine manually to keep this draft's attachments and Contextual settings.",
          ),
        ),
      });
      return;
    }
    loadBalancing.refresh(eligibleLoadBalancingCandidates);
    setDraftThreadContext(draftId, {
      environmentSelection: "auto",
      loadBalancedEnvironmentId: null,
      branch: null,
      worktreePath: null,
    });
  };
  const onAutoEnvironmentStable = useStableCallback(onAutoEnvironment);
  const autoEnvironmentLabel = automaticEnvironment
    ? draftThread?.loadBalancedEnvironmentId
      ? gt("Auto balance")
      : loadBalancing.pending
        ? gt("Checking machines…")
        : loadBalancing.failed
          ? gt("Auto balance unavailable")
          : gt("Auto balance")
    : undefined;
  // Lecturn: the composer strip's shorter wording for the same states.
  const autoEnvironmentShortLabel =
    !automaticEnvironment || draftThread?.loadBalancedEnvironmentId
      ? undefined
      : loadBalancing.pending
        ? gt("Checking…")
        : loadBalancing.failed
          ? gt("Unavailable")
          : undefined;

  // A change in flight belongs to the draft and project it started on.
  const environmentChangeScope = `${draftId ?? ""}:${activeProjectKey ?? ""}`;
  const environmentChangeRef = useRef<{
    readonly environmentId: EnvironmentId;
    readonly scope: string;
  } | null>(null);
  const environmentChangeScopeRef = useRef("");
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- mirrors the current change scope into a ref that async environment switches compare against
  useLayoutEffect(() => {
    environmentChangeScopeRef.current = environmentChangeScope;
  });
  // Leaving the scope, or unmounting, abandons a change still in flight.
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- abandons an in-flight environment change when the draft or project scope changes or unmounts
  useLayoutEffect(
    () => () => {
      if (environmentChangeRef.current?.scope === environmentChangeScope) {
        environmentChangeRef.current = null;
      }
    },
    [environmentChangeScope],
  );
  const readPendingEnvironmentChange = () => {
    const pending = environmentChangeRef.current;
    return pending !== null && pending.scope === environmentChangeScopeRef.current ? pending : null;
  };
  // The busy state belongs to the request that set it, so an older request settling late
  // (abandoned, or superseded by a newer switch) can never clear a newer one's.
  const [busyEnvironmentChange, setBusyEnvironmentChange] = useState<{
    readonly environmentId: EnvironmentId;
    readonly scope: string;
  } | null>(null);
  const isEnvironmentChanging = busyEnvironmentChange?.scope === environmentChangeScope;

  const onEnvironmentChange = (nextEnvironmentId: EnvironmentId) => {
    if (envLocked || !draftId || sendInFlightRef.current) return;
    const originalDraft = getDraftSession(draftId);
    if (!originalDraft || originalDraft.promotedTo) return;
    const target = logicalProjectEnvironments.find(
      (env) => env.environmentId === nextEnvironmentId,
    );
    if (!target) return;
    const request = { environmentId: target.environmentId, scope: environmentChangeScope };
    environmentChangeRef.current = request;
    setBusyEnvironmentChange(null);
    // `triagePrompt` is the prompt the target machine prepared for a triage draft.
    const retarget = (project: (typeof allProjects)[number], triagePrompt?: string) => {
      const currentDraft = getDraftSession(draftId);
      if (
        environmentChangeRef.current !== request ||
        environmentChangeScopeRef.current !== request.scope ||
        sendInFlightRef.current ||
        !currentDraft ||
        currentDraft.promotedTo ||
        currentDraft.environmentId !== originalDraft.environmentId ||
        currentDraft.projectId !== originalDraft.projectId
      )
        return;
      if (triagePrompt !== undefined) {
        // Read now, so text typed while the machine prepared the session is kept.
        const prompt = getComposerDraft(draftId)?.prompt ?? "";
        const nextPrompt = replaceTriagePlaybookLink(prompt, triagePrompt);
        if (nextPrompt !== prompt) setPrompt(draftId, nextPrompt);
      }
      carryFanoutSelections(currentDraft, target.environmentId);
      const projectRef = scopeProjectRef(target.environmentId, project.id);
      if (activeProjectIsScratch) {
        setLogicalProjectDraftThreadId(
          deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings),
          projectRef,
          draftId,
          { environmentSelection: "manual", loadBalancedEnvironmentId: null },
        );
      } else {
        setDraftThreadContext(draftId, {
          projectRef,
          environmentSelection: "manual",
          loadBalancedEnvironmentId: null,
        });
      }
      seedDraftModelSelection(draftId, projectRef);
    };
    const finish = () => {
      if (environmentChangeRef.current === request) environmentChangeRef.current = null;
      setBusyEnvironmentChange((busy) => (busy === request ? null : busy));
    };
    const knownProject = allProjects.find(
      (project) =>
        project.environmentId === target.environmentId && project.id === target.projectId,
    );
    // The playbook and context files exist only on the machine that prepared them.
    const followsTriage = isTriagePrompt(getComposerDraft(draftId)?.prompt ?? "");
    if (target.projectId !== null && !(knownProject && followsTriage)) {
      if (knownProject) retarget(knownProject);
      finish();
      return;
    }
    const prepareTriagePrompt = async () => {
      const prepared = await prepareTriage({
        environmentId: target.environmentId,
        input: { client: currentClientMetadata() },
      });
      if (prepared._tag === "Success") return prepared.value.prompt;
      if (!isAtomCommandInterrupted(prepared)) {
        const error = squashAtomCommandFailure(prepared);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not switch machine")),
            description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
          }),
        );
      }
      return null;
    };
    const switchMachine = async () => {
      const triagePrompt = followsTriage ? await prepareTriagePrompt() : undefined;
      if (triagePrompt === null) return;
      const project =
        knownProject ??
        (await openScratchProject(target.environmentId, m(msg("Could not switch machine"))));
      if (project) retarget(project, triagePrompt);
    };
    setBusyEnvironmentChange(request);
    void switchMachine().finally(finish);
  };
  const onEnvironmentChangeStable = useStableCallback(onEnvironmentChange);

  return {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    autoEnvironmentShortLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  };
}
