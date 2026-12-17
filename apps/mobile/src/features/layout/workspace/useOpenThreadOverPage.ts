import { StackActions, useNavigation } from "@react-navigation/native";
import { Platform } from "react-native";

import { useOpenWorkspaceDetail } from "../useOpenWorkspaceDetail";
import { useSelectWorkspaceDetail } from "./useSelectWorkspaceDetail";

/**
 * Opens a thread from a page drilled into from the workspace (Squire, Decisions, Contextual,
 * PR watch, an app's threads), through the shell's `useOpenWorkspaceDetail`.
 */
export function useOpenThreadOverPage() {
  const openDetail = useOpenWorkspaceDetail();
  return (params: ReactNavigation.RootParamList["Thread"]) =>
    openDetail({ name: "Thread", params });
}

/** Swaps the page for a thread, so Back skips it; Android selects, as returning to its list expects. */
export function useReplaceWithThread() {
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  return (params: ReactNavigation.RootParamList["Thread"]) => {
    if (Platform.OS === "android") selectDetail({ name: "Thread", params });
    else navigation.dispatch(StackActions.replace("Thread", params));
  };
}
