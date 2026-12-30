import { APP_PAIRING_APPROVE_LABEL } from "@lecturn/client-runtime/state/app-status";
import { T, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { RequestActionButton } from "../threads/RequestActionButton";
import { appPairingDescription, type AppPairingItem } from "./apps-tab-state";
import { useConnectedAppCommands } from "./useConnectedAppCommands";

/** A pairing request inside the app's box, answered here or in Settings on another client. */
export function AppPairingRow(props: { readonly item: AppPairingItem }) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const commands = useConnectedAppCommands(item.environmentId);
  const disabled = commands.busy || !commands.canManage;
  // A changed request runs a different command than the one approved, so show what will run.
  const tools = item.app.pendingRequest?.registration.headlessTools;
  const requestedCommand =
    item.kind === "changed" && tools !== undefined
      ? [tools.command, ...tools.args].join(" ")
      : null;
  return (
    <View className="gap-2.5 px-[14px] py-2">
      <View className="gap-0.5">
        <AppText className="text-sm font-lecturn-medium text-foreground">
          {appPairingDescription(item.kind, item.machineLabel, m)}
        </AppText>
        {requestedCommand !== null ? (
          <AppText selectable className="font-mono text-xs text-foreground-secondary">
            {requestedCommand}
          </AppText>
        ) : null}
        {!commands.canManage ? (
          <AppText className="text-xs text-foreground-muted">
            <T>This connection cannot approve apps.</T>
          </AppText>
        ) : null}
      </View>
      <View className="flex-row gap-2.5">
        <RequestActionButton
          label={gt("Deny")}
          tone="secondary"
          disabled={disabled}
          accessibilityLabel={gt("Deny {name}", { name: item.card.name })}
          onPress={() => void commands.deny(item.app)}
        />
        <RequestActionButton
          label={m(APP_PAIRING_APPROVE_LABEL[item.kind])}
          tone="primary"
          disabled={disabled}
          accessibilityLabel={
            item.kind === "repair"
              ? gt("Re-pair {name}", { name: item.card.name })
              : item.kind === "changed"
                ? gt("Approve changes {name}", { name: item.card.name })
                : gt("Approve {name}", { name: item.card.name })
          }
          onPress={() => void commands.approve(item.app)}
        />
      </View>
    </View>
  );
}
