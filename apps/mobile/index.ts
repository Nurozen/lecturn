// Must stay first: the render counter and behavior probe wrap the DevTools hook before any React commit.
import "./src/features/development/render-counter-entry";
import "./src/features/development/behavior-probe-entry";
// Crash reporting loads preferences, which can load GT and capture Hermes's Intl constructors.
import "./src/i18n/intl-polyfills";
// Record errors thrown while the rest of the app loads.
import "./src/features/observability/observe";
import { registerRootComponent } from "expo";
import "react-native-gesture-handler";
import { LogBox } from "react-native";
import { featureFlags } from "react-native-screens";

import { UPGRADE_PROBE } from "./src/features/showcase/upgradeProbeMode";

// Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
featureFlags.experiment.synchronousScreenUpdatesEnabled = true;

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  LogBox.ignoreAllLogs();
}

// Capture-only: the upgrade job's builds mount the stored-entry probe instead of the app,
// unless the job put this marker file in the app's documents: then the same build is the real app.
const openApp = () => {
  const { File, Paths } = require("expo-file-system") as typeof import("expo-file-system");
  return new File(Paths.document, "upgrade-open-app").exists;
};
registerRootComponent(
  UPGRADE_PROBE === "" || openApp()
    ? (require("./src/App") as typeof import("./src/App")).default
    : (require("./src/features/showcase/UpgradeProbe") as typeof import("./src/features/showcase/UpgradeProbe")).UpgradeProbe,
);
