import type { NavigationState } from "@react-navigation/native";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import { androidWorkspaceSettingsOpen } from "./android-workspace-tabs";
import { WorkspaceTabsProvider, useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useThreadWorkspaceTab } from "../../apps/useThreadWorkspaceTab";
import { workspaceTabOf } from "./workspace-tabs-state";

interface AndroidWorkspaceRoot {
  /**
   * The rail's `useNavigation()` dispatches to the focused navigator, which may be nested Settings.
   * Target the root stack's key (and read `rootNavigationRef`'s state) so a tab press resets the root.
   */
  readonly key: string;
  /** Settings is derived from navigation rather than kept in the tab reducer. */
  readonly settingsOpen: boolean;
  readonly settingsRoute: NavigationState["routes"][number] | undefined;
  readonly settingsPage: string | null;
}

const AndroidWorkspaceRootContext = createContext<AndroidWorkspaceRoot | null>(null);

export function useAndroidWorkspaceRoot() {
  return use(AndroidWorkspaceRootContext);
}

/**
 * A cold-start link opens an app's chat before its shell has loaded. Its list is Apps once the
 * shell is known, unless the user has chosen a tab by then.
 */
function ColdLinkedThreadTab(props: { readonly params: ReactNavigation.RootParamList["Thread"] }) {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const tab = useThreadWorkspaceTab({
    environmentId: first(props.params?.environmentId),
    threadId: first(props.params?.threadId),
  });
  const workspace = useWorkspaceTabs();
  const dispatch = workspace?.dispatch;
  const selectApps = tab === "apps" && workspace?.state.selectionRevision === 0;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- selects the linked chat's list in the tab store once its shell arrives from the server
  useEffect(() => {
    if (selectApps) dispatch?.({ type: "select", tab: "apps" });
  }, [dispatch, selectApps]);
  return null;
}

/** Android keeps one tab controller above the root navigator and split sidebar. */
export function AndroidWorkspaceTabsProvider(props: {
  readonly state: NavigationState;
  readonly children: ReactNode;
}) {
  const key = props.state.key;
  const settingsOpen = Platform.OS === "android" && androidWorkspaceSettingsOpen(props.state);
  const settingsIndex = props.state.routes.findIndex((route) => route.name === "Settings");
  const settingsRoute = settingsIndex < 0 ? undefined : props.state.routes[settingsIndex];
  const settingsPage =
    settingsIndex < 0 ? null : (props.state.routes[settingsIndex + 1]?.name ?? null);
  const [linkedPage] = useState(() => props.state.routes.find((route) => route.name !== "Home"));
  const linkedThread =
    linkedPage?.name === "Thread" &&
    props.state.routes.some((route) => route.key === linkedPage.key);
  const root = { key, settingsOpen, settingsRoute, settingsPage };
  return Platform.OS === "android" ? (
    // A cold-start link lands on a page with no list selection; start on that page's list.
    <WorkspaceTabsProvider initialTab={workspaceTabOf(linkedPage?.name)}>
      {linkedThread ? (
        <ColdLinkedThreadTab
          params={linkedPage.params as ReactNavigation.RootParamList["Thread"]}
        />
      ) : null}
      <AndroidWorkspaceRootContext value={root}>{props.children}</AndroidWorkspaceRootContext>
    </WorkspaceTabsProvider>
  ) : (
    props.children
  );
}
