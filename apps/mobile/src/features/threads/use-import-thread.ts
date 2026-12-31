import { scopeThreadRef } from "@lecturn/client-runtime/environment";
import {
  errorDisplayMessage,
  staveAdmissionErrorMessage,
  threadImportFailureReason,
} from "@lecturn/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";
import type { EnvironmentProject } from "@lecturn/client-runtime/state/shell";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  ThreadId,
  type EnvironmentId,
  type ExternalSessionSummary,
  type RuntimeMode,
  type ScopedThreadRef,
} from "@lecturn/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useRef } from "react";
import * as Dialog from "../../components/ui/Dialog";

import { buildModelOptions, resolveDefaultableModelSelection } from "../../lib/modelOptions";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { stickyComposerModelSelectionAtom } from "../../state/use-composer-drafts";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import {
  resolveImportModelSelection,
  resolveThreadImportAvailability,
  threadImportFailureMessage,
  type ThreadImportAvailability,
} from "./thread-import";

/**
 * The gate every import entry point shares: a live connection, a server that
 * can fork, and at least one instance that lists its outside sessions.
 */
export function useThreadImportAvailability(
  environmentId: EnvironmentId | null,
): ThreadImportAvailability {
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const connected = connectedEnvironments.some(
    (environment) =>
      environment.environmentId === environmentId && environment.connectionState === "connected",
  );
  return resolveThreadImportAvailability({
    connected,
    serverSupportsForking: serverConfig?.environment.capabilities.threadForking === true,
    providers: serverConfig?.providers ?? [],
  });
}

type ImportThreadInput = {
  readonly session: ExternalSessionSummary;
  readonly project: EnvironmentProject;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly runtimeMode: RuntimeMode;
};

/**
 * One import's outcome. A null message means there is nothing to tell the
 * user: the same session was already importing, or the command was interrupted.
 */
export type ImportThreadAttempt =
  | { readonly ok: true; readonly value: ScopedThreadRef }
  | { readonly ok: false; readonly message: string | null };

/**
 * Resolves to the outcome without alerting, so a bulk import can report failures together.
 * The caller supplies the modes (see `resolveImportThreadModes`) and the instance clamps
 * one it cannot honor. A refused import materializes nothing server-side.
 */
export function useImportThreadAttempt(): (
  input: ImportThreadInput,
) => Promise<ImportThreadAttempt> {
  const gt = useGT();
  const m = useMessages();
  const importMutation = useAtomCommand(threadEnvironment.import, { reportFailure: false });
  const inFlightSessionKeys = useRef(new Set<string>());

  return async ({ branch, project, runtimeMode, session, worktreePath }) => {
    const key = `${project.environmentId}:${session.providerInstanceId}:${session.sessionId}`;
    if (inFlightSessionKeys.current.has(key)) {
      return { ok: false, message: null };
    }
    const serverConfig = appAtomRegistry.get(
      serverEnvironment.configValueAtom(project.environmentId),
    );
    const modelSelection = resolveImportModelSelection({
      instanceId: session.providerInstanceId,
      modelOptions: buildModelOptions(serverConfig, null, undefined, project.id),
      projectDefault: resolveDefaultableModelSelection(
        serverConfig,
        project.defaultModelSelection,
        project.id,
      ),
      stickySelection: resolveDefaultableModelSelection(
        serverConfig,
        appAtomRegistry.get(stickyComposerModelSelectionAtom),
        project.id,
      ),
    });
    if (modelSelection === null) {
      return { ok: false, message: threadImportFailureMessage("provider-unavailable", m) };
    }

    inFlightSessionKeys.current.add(key);
    const threadId = ThreadId.make(uuidv4());
    // Atom commands resolve failures as values, so the key always clears here.
    const result = await importMutation({
      environmentId: project.environmentId,
      input: {
        threadId,
        projectId: project.id,
        providerInstanceId: session.providerInstanceId,
        sessionId: session.sessionId,
        modelSelection,
        runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        branch,
        worktreePath,
        createdAt: new Date().toISOString(),
      },
    });
    inFlightSessionKeys.current.delete(key);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return { ok: false, message: null };
      const error = squashAtomCommandFailure(result);
      const reason = threadImportFailureReason(error);
      return {
        ok: false,
        message:
          reason !== null
            ? threadImportFailureMessage(reason, m)
            : (staveAdmissionErrorMessage(error, m) ??
              errorDisplayMessage(error, m) ??
              gt("The session could not be imported.")),
      };
    }
    return { ok: true, value: scopeThreadRef(project.environmentId, threadId) };
  };
}

/**
 * `useImportThreadAttempt` for single-session entry points: resolves to the
 * imported thread's ref, or null after alerting why the import failed.
 */
export function useImportThread(): (input: ImportThreadInput) => Promise<ScopedThreadRef | null> {
  const gt = useGT();
  const importThread = useImportThreadAttempt();
  return async (input) => {
    const attempt = await importThread(input);
    if (attempt.ok) return attempt.value;
    if (attempt.message !== null) Dialog.alert(gt("Could not import session"), attempt.message);
    return null;
  };
}
