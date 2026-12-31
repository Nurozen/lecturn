// Capture-only (not for merge), F9 final run: "old" is this file as on the branch, "new" is it with gate/phone-cpu/tabs.patch.
import { CAPTURE_TABS_NEW } from "../../showcase/captureSwitches";
import { WorkspaceNativeTabs as TabsNew } from "./WorkspaceNativeTabsNew";
import { WorkspaceNativeTabs as TabsOld } from "./WorkspaceNativeTabsOld";

export const WorkspaceNativeTabs = CAPTURE_TABS_NEW ? TabsNew : TabsOld;
