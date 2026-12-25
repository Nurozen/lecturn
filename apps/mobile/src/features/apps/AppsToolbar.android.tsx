import { useNavigation } from "@react-navigation/native";

import { AppBar } from "../../components/ui/AppBar";
import { openSettings } from "../settings/settings-navigation";
import { WorkspaceBrandTitle } from "../layout/workspace/WorkspaceBrandTitle";

/**
 * Keeps the environment switcher reachable while the Apps tab is selected. It draws the same
 * workspace bar as the Chats and Pulls tabs, so switching tabs leaves the title where it was.
 */
export function AppsToolbar() {
  const navigation = useNavigation();
  return (
    <AppBar
      title="Lecturn"
      titleContent={
        <WorkspaceBrandTitle
          accessibilityLabel="Lecturn, Apps"
          onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        />
      }
    />
  );
}
