import {
  activityVisualColor,
  type ActivityVisualState,
} from "@lecturn/client-runtime/state/activityContext";
import { useIsFocused } from "@react-navigation/native";
import { T, msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Animated, AppState, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { GlassCard } from "../../components/GlassCard";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import type { MessageResolver } from "../../i18n/messages";
import { ActiveThreadBorder } from "../threads/ActiveThreadBorder";
import { checkSegments } from "./watch-visuals";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

export function WatchActivityFrame(props: {
  state: ActivityVisualState;
  visible: boolean;
  children: ReactNode;
  onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const { themeAppearance } = useAppearancePreferences();
  const focused = useIsFocused();
  const reducedMotion = useReducedMotion();
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const [opacity] = useState(() => new Animated.Value(1));
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- subscribes to AppState to pause the pulse in the background
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setForeground(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  const pulse =
    props.state === "attention" && props.visible && focused && foreground && !reducedMotion;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- runs the looping Animated opacity pulse and stops it on cleanup
  useEffect(() => {
    if (!pulse) {
      opacity.setValue(1);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: themeAppearance === "light" ? 0.65 : 0.3,
          duration: 1200,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 1200,
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity, pulse, themeAppearance]);
  const color = activityVisualColor(props.state, themeAppearance);
  return (
    <GlassCard onLayout={props.onLayout} className="gap-3 p-4" radius={24}>
      {props.state === "active" ? (
        <ActiveThreadBorder visible={props.visible} radius={24} />
      ) : (
        <Animated.View
          pointerEvents="none"
          accessible={false}
          style={[
            StyleSheet.absoluteFill,
            { borderRadius: 24, borderWidth: 1, borderColor: color, opacity },
          ]}
        />
      )}
      {props.children}
    </GlassCard>
  );
}

const segmentStyles: Record<
  keyof ReturnType<typeof checkSegments>,
  { icon: AppSymbolName; state: ActivityVisualState }
> = {
  passed: { icon: "checkmark.circle", state: "complete" },
  running: { icon: "clock", state: "active" },
  attention: { icon: "exclamationmark.triangle", state: "attention" },
  failed: { icon: "xmark.circle.fill", state: "failed" },
  other: {
    icon: "ellipsis.circle",
    state: "idle",
  },
};

function segmentLabel(
  key: keyof typeof segmentStyles,
  count: number,
  resolve: MessageResolver,
): string {
  switch (key) {
    case "passed":
      return resolve(
        msg("{count, plural, other {{count} passed}}", { count, $context: "CI jobs" }),
      );
    case "running":
      return resolve(
        msg("{count, plural, other {{count} running}}", { count, $context: "CI jobs" }),
      );
    case "attention":
      return resolve(
        msg("{count, plural, one {{count} needs attention} other {{count} need attention}}", {
          count,
          $context: "CI jobs",
        }),
      );
    case "failed":
      return resolve(
        msg("{count, plural, other {{count} failed}}", { count, $context: "CI jobs" }),
      );
    case "other":
      return resolve(
        msg("{count, plural, other {{count} skipped, cancelled, neutral or unknown}}", {
          count,
          $context: "CI jobs",
        }),
      );
  }
}

export function WatchCheckSegments({ checks }: { checks: readonly { status: string }[] }) {
  const gt = useGT();
  const m = useMessages();
  const { themeAppearance } = useAppearancePreferences();
  const segmentColor = (key: keyof typeof segmentStyles) =>
    activityVisualColor(segmentStyles[key].state, themeAppearance);
  const entries = Object.entries(checkSegments(checks)) as [keyof typeof segmentStyles, number][];
  return (
    <View className="gap-2">
      <View
        accessible
        accessibilityLabel={
          checks.length
            ? entries
                .filter(([, count]) => count > 0)
                .map(([key, count]) => segmentLabel(key, count, m))
                .join(", ")
            : gt("CI status unknown: no jobs reported")
        }
        style={{ flexDirection: "row", gap: 3, height: 5, overflow: "hidden", borderRadius: 3 }}
      >
        {checks.length ? (
          entries
            .filter(([, count]) => count > 0)
            .map(([key, count]) => (
              <View key={key} style={{ flex: count, backgroundColor: segmentColor(key) }} />
            ))
        ) : (
          <View
            style={{
              flex: 1,
              backgroundColor: `${activityVisualColor("idle", themeAppearance)}55`,
            }}
          />
        )}
      </View>
      <View className="flex-row flex-wrap gap-3">
        {entries
          .filter(([, count]) => count > 0)
          .map(([key, count]) => (
            <View
              key={key}
              accessible
              accessibilityLabel={segmentLabel(key, count, m)}
              className="flex-row items-center gap-1"
            >
              <SymbolView name={segmentStyles[key].icon} size={14} tintColor={segmentColor(key)} />
              <Text style={{ color: segmentColor(key), fontSize: 12 }}>{count}</Text>
            </View>
          ))}
        {!checks.length ? (
          <Text className="text-xs text-foreground-muted">
            <T>No jobs reported</T>
          </Text>
        ) : null}
      </View>
    </View>
  );
}
