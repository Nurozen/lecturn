import { msg, T, useGT, useMessages } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useGlassPalette } from "../../lib/useGlassPalette";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { useAtomValue } from "@effect/atom-react";
import type { SidebarProjectGroupingMode } from "@lecturn/contracts";
import { AsyncResult } from "effect/reactivity";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SettingsScreen } from "./components/SettingsScreen";
import {
  mobileProjectGroupingModePatch,
  resolveMobileProjectGroupingSettings,
} from "../../state/project-grouping";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSidebarNestSagas } from "../../state/stave";
import { SettingsChoiceRow } from "./components/SettingsChoiceRow";
import { SettingsSection } from "./components/SettingsSection";
import { LanguageSettingsSection } from "./SettingsLanguageRouteScreen";
import { NewThreadSettingsSection, WorkingSectionSettings } from "./ThreadSettingsSections";

const GROUPING_OPTIONS: ReadonlyArray<{
  readonly mode: SidebarProjectGroupingMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "repository",
    label: msg("Group by repository"),
    description: msg("Matching repositories appear as one project."),
  },
  {
    mode: "repository_path",
    label: msg("Group by repository path"),
    description: msg("Keep monorepo paths separate."),
  },
  {
    mode: "separate",
    label: msg("Keep separate"),
    description: msg("Show every workspace as its own project."),
  },
];

export function SettingsProjectGroupingRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const glass = useGlassPalette();
  const nestSagas = useSidebarNestSagas();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const selectedMode = AsyncResult.isSuccess(preferencesResult)
    ? resolveMobileProjectGroupingSettings(preferencesResult.value).sidebarProjectGroupingMode
    : null;

  return (
    <SettingsScreen title={gt("General")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <LanguageSettingsSection />
        <SettingsSection title={gt("Project grouping")}>
          {GROUPING_OPTIONS.map((option, index) => (
            <SettingsChoiceRow
              key={option.mode}
              label={m(option.label)}
              description={m(option.description)}
              selected={selectedMode === option.mode}
              separated={index > 0}
              disabled={!preferencesReady}
              onPress={() => {
                void savePreferences(mobileProjectGroupingModePatch(option.mode));
              }}
            />
          ))}
        </SettingsSection>
        <SettingsSection title={gt("Stave sagas")}>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: nestSagas, disabled: !preferencesReady }}
            disabled={!preferencesReady}
            onPress={() => savePreferences({ sidebarNestSagas: !nestSagas })}
            style={({ pressed }) => ({
              backgroundColor: pressed
                ? themeColorWithAlpha(glass.accent, glass.dark ? 0.12 : 0.07)
                : "transparent",
              opacity: preferencesReady ? 1 : 0.5,
            })}
            className="flex-row items-center gap-4 p-4"
          >
            <View className="min-w-0 flex-1 gap-1">
              <Text className="text-base text-foreground">
                <T>Nest saga members</T>
              </Text>
              <Text className="text-sm text-foreground-muted">
                <T>Use dependency order in the tablet sidebar and legacy list.</T>
              </Text>
            </View>
            <Text className="text-sm text-foreground-muted">
              {nestSagas ? gt("On") : gt("Off")}
            </Text>
          </Pressable>
        </SettingsSection>
        <WorkingSectionSettings />
        <NewThreadSettingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}
