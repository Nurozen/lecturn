import { T, useGT } from "gt-react";
import { deriveEmbedTurnState } from "@lecturn/client-runtime/embed/guest";
import { scopeProjectRef, scopeThreadRef } from "@lecturn/client-runtime/environment";
import {
  isListedThreadLineage,
  type ConnectedAppThreadContinuedIn,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@lecturn/contracts";
import { appLinkFromPath, appLinkPath } from "@lecturn/shared/connectedAppLinks";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { readEmbedBridge, startEmbedBridge } from "../../embed/bridge";
import { runEmbedHostCommand, type EmbedNewThread } from "../../embed/hostCommands";
import { appsEnvironment, useAppEmbedContext } from "../../state/apps";
import {
  useQuietThreadShell,
  useThreadProjection,
  useThreadShellsForProjectRefs,
} from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatView from "../ChatView";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { toastManager } from "../ui/toast";
import { AppReferencesContext, type DescribeAppReferences } from "./AppReferencesContext";
import { AppRefStoredLabels, appRefLabelScope } from "./AppRefStoredLabels";
import { EmbedProvidersPanel } from "./EmbedProvidersPanel";
import { EmbedThreadSwitcher } from "./EmbedThreadSwitcher";

/**
 * Tells the host what the pane shows. A leaf of its own, because the thread detail it reads
 * changes on every streamed event and must not re-render the ChatView beside it.
 */
function EmbedThreadReporter({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}) {
  const threadRef = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(threadRef);
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const state = threadId === null ? null : deriveEmbedTurnState({ projection, shell });
  const loaded = threadId === null || projection !== null;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- reports the shown thread and its turn state to the host page through the embed postMessage bridge
  useEffect(() => {
    const bridge = startEmbedBridge();
    bridge?.reportThread(threadId);
    if (threadId !== null && state !== null) bridge?.reportTurnState(threadId, state);
  }, [threadId, state]);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- tells the host page through the embed bridge that the shown thread has loaded
  useEffect(() => {
    if (loaded) startEmbedBridge()?.reportReady(threadId);
  }, [threadId, loaded]);
  return null;
}

/**
 * A sidecar thread the helper copied to the user's Lecturn. Its history stays readable
 * here, but new turns belong to the copy, so the composer is hidden and this points there.
 */
function EmbedContinuedNotice({
  appId,
  continuedIn,
}: {
  readonly appId: string | null;
  readonly continuedIn: ConnectedAppThreadContinuedIn;
}) {
  const link =
    appId === null
      ? null
      : appLinkFromPath(
          appLinkPath({
            appId,
            thread: { environmentId: continuedIn.environmentId, threadId: continuedIn.threadId },
          }),
        );
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
      <span className="text-muted-foreground">
        <T>Continued in Lecturn</T>
      </span>
      {link === null ? null : (
        <a
          href={link}
          className="font-medium text-primary underline-offset-4 hover:underline"
          onClick={(event) => {
            // The host owns navigation out of the view; a bare page falls back to the href.
            const bridge = readEmbedBridge();
            if (bridge === null) return;
            event.preventDefault();
            bridge.openLink(link).catch(() => undefined);
          }}
        >
          <T>Open in Lecturn</T>
        </a>
      )}
    </div>
  );
}

// Module-level so every render hands chips the same function and they do not ask again.
const describeHostRefs: DescribeAppReferences = async (refs) =>
  (await readEmbedBridge()?.describeRefs(refs)) ?? {};

/** A full-pane view that replaces the chat until the user goes back to it. */
export type EmbedPanel = "providers";

/** The embedded project: its thread (or switcher), driven by the host over the bridge. */
export function EmbedView({
  environmentId,
  projectId,
  threadId,
  panel,
  switcher,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId | null;
  readonly panel: EmbedPanel | null;
  readonly switcher: boolean;
}) {
  const gt = useGT();
  const projectRef = scopeProjectRef(environmentId, projectId);
  const projectRefs = [projectRef];
  const liveThreads = useThreadShellsForProjectRefs(projectRefs)
    .filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        isListedThreadLineage(thread.lineage),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  // A host may open the project without naming a thread, and the embed has no draft composer to
  // fall back to, so it shows the project's most recent live thread.
  // A panel's route names no thread; the host keeps hearing about the one the user left.
  const [lastThreadId, setLastThreadId] = useState(threadId);
  if (threadId !== null && threadId !== lastThreadId) setLastThreadId(threadId);
  const shownThreadId =
    threadId ?? (panel === null ? null : lastThreadId) ?? liveThreads[0]?.id ?? null;

  const continuedIn =
    liveThreads.find((thread) => thread.id === shownThreadId)?.source.continuedIn ?? null;

  const appContext = useAppEmbedContext(projectRef);
  // Only the first known origins count: the bridge decides once whether its parent may listen.
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- authorizes the app's embed origins on the postMessage bridge once its context loads
  useEffect(() => {
    if (appContext !== null) startEmbedBridge()?.authorizeHost(appContext.embedOrigins);
  }, [appContext]);
  const appReferences =
    appContext === null
      ? null
      : {
          refPrefixes: appContext.refPrefixes,
          iconUrl: appContext.iconDataUrl,
          activate: (ref: string) => readEmbedBridge()?.navigate(ref),
          labelScope:
            shownThreadId === null ? null : appRefLabelScope(environmentId, shownThreadId),
          describe: describeHostRefs,
        };

  const composerRef = useRef<ChatComposerHandle | null>(null);
  const navigate = useNavigate();
  const createEmbedThread = useAtomCommand(appsEnvironment.createEmbedThread, {
    reportFailure: false,
  });
  const [creating, setCreating] = useState(false);

  const openThread = (nextThreadId: string) =>
    void navigate({
      to: "/embed/$environmentId/$projectId/$threadId",
      params: { environmentId, projectId, threadId: nextThreadId },
    });
  // The server creates the thread for the app that owns this project, which is the only way the
  // host's appData can be set on it.
  const createThread = async (input: EmbedNewThread): Promise<string | null> => {
    setCreating(true);
    const result = await createEmbedThread({
      environmentId,
      input: { ...input, projectId },
    });
    setCreating(false);
    if (result._tag === "Success") return result.value.threadId;
    toastManager.add({ type: "error", title: gt("Couldn't start a new thread") });
    return null;
  };
  const closePanel = () => {
    if (shownThreadId !== null) {
      openThread(shownThreadId);
      return;
    }
    void navigate({
      to: "/embed/$environmentId/$projectId",
      params: { environmentId, projectId },
    });
  };
  const onHostCommand = useEffectEvent((command: Parameters<typeof runEmbedHostCommand>[0]) => {
    void runEmbedHostCommand(command, {
      composer: () => (continuedIn === null ? composerRef.current : null),
      openThread,
      createThread,
      openProviders: () =>
        void navigate({
          to: "/embed/$environmentId/$projectId/providers",
          params: { environmentId, projectId },
        }),
    });
  });
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- subscribes to host commands on the embed postMessage bridge until unmount
  useEffect(() => startEmbedBridge()?.subscribeHostCommands(onHostCommand), []);

  return (
    <AppReferencesContext value={appReferences}>
      <ComposerHandleContext value={composerRef}>
        <EmbedThreadReporter environmentId={environmentId} threadId={shownThreadId} />
        {shownThreadId === null ? null : (
          <AppRefStoredLabels environmentId={environmentId} threadId={shownThreadId} />
        )}
        <main
          className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background"
          data-embed-continued={continuedIn === null ? undefined : "true"}
        >
          {panel === "providers" ? (
            <EmbedProvidersPanel
              environmentId={environmentId}
              projectId={projectId}
              onBack={closePanel}
            />
          ) : null}
          {switcher && panel === null ? (
            <EmbedThreadSwitcher
              threads={liveThreads}
              activeThreadId={shownThreadId}
              creating={creating}
              onSelect={openThread}
              onNewThread={() => {
                void createThread({}).then((created) => {
                  if (created !== null) openThread(created);
                });
              }}
            />
          ) : null}
          {panel !== null ? null : shownThreadId !== null ? (
            <>
              <ChatView environmentId={environmentId} threadId={shownThreadId} routeKind="server" />
              {continuedIn === null ? null : (
                <EmbedContinuedNotice appId={appContext?.appId ?? null} continuedIn={continuedIn} />
              )}
            </>
          ) : (
            <p className="m-auto text-sm text-muted-foreground">
              <T>No threads in this project yet.</T>
            </p>
          )}
        </main>
      </ComposerHandleContext>
    </AppReferencesContext>
  );
}
