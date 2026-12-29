import { Platform } from "react-native";

import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import type { WorkspaceSearchTab } from "../layout/workspace/workspace-tabs-state";
import { runWhenHomeCovered } from "./home-route-visibility";

/**
 * Call it when a list opens a thread: Back then shows the list instead of the old results.
 * Split layouts keep the query; only the stacked layout opens the thread over the list.
 * Android's search field keeps its own open state, which a cleared query would leave open.
 */
export function useClearSearchOnOpen(tab: WorkspaceSearchTab): () => void {
  const { layout } = useAdaptiveWorkspaceLayout();
  const workspace = useWorkspaceTabs();
  return () => {
    if (Platform.OS === "android" || layout.usesSplitView) return;
    if (workspace === null || workspace.state.tabs[tab].query === "") return;
    runWhenHomeCovered(() => workspace.cancelSearch(tab));
  };
}
