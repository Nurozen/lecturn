import { T, useGT, useMessages } from "gt-react-native";
import { ActivityIndicator, Pressable, View } from "react-native";
import { connectBillingSummary } from "./connectBillingSummary";
import { AppText as Text } from "../../../components/ui/AppText";
import { useConnectBillingStatus } from "./useConnectBillingStatus";

/** Native companion status only: no purchase prompts, prices or external billing links. */
export function ConnectBillingStatus(props: { readonly accountId?: string | null } = {}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const { signedIn, status, loading, refresh } = useConnectBillingStatus(props.accountId);
  if (!signedIn) return null;
  const summary = status ? connectBillingSummary(status, resolveMessage) : null;
  return (
    <View className="gap-2 px-2 py-2">
      <Text className="text-sm font-medium text-foreground">
        <T>Personal Connect subscription</T>
      </Text>
      <View className="flex-row items-center justify-between gap-3">
        <Text
          className="flex-1 text-sm font-medium text-foreground"
          accessibilityLiveRegion="polite"
        >
          {loading
            ? gt("Checking Connect access…")
            : (summary?.label ?? gt("Could not check Connect access"))}
        </Text>
        {loading ? (
          <ActivityIndicator size="small" accessibilityLabel={gt("Checking Connect access")} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Refresh Connect access status")}
            className="min-h-11 justify-center px-2"
            onPress={refresh}
          >
            <Text className="text-sm text-foreground">
              <T>Refresh</T>
            </Text>
          </Pressable>
        )}
      </View>
      {!loading && !status && (
        <Text className="text-sm text-foreground-muted">
          <T>Check your connection and try again.</T>
        </Text>
      )}
      {!loading &&
        summary &&
        [summary.quota, summary.expiry, summary.features].filter(Boolean).map((line) => (
          <Text key={line} className="text-sm text-foreground-muted">
            {line}
          </Text>
        ))}
      <Text className="text-sm text-foreground-muted">
        <T>Direct connections remain free.</T>
      </Text>
    </View>
  );
}
