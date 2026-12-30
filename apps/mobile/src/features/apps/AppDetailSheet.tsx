import {
  appPairingKind,
  type AppEnvironmentStatus,
} from "@lecturn/client-runtime/state/app-status";
import { T, Var, useGT, useMessages } from "gt-react-native";
import { ScrollView, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { AppText } from "../../components/ui/AppText";
import { relativeTime } from "../../lib/time";
import { appStatusPresentation, type AppCard } from "./apps-tab-state";
import { useConnectedAppCommands } from "./useConnectedAppCommands";

function AppEnvironmentSection(props: {
  readonly status: AppEnvironmentStatus;
  readonly machineLabel: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { app, environmentId } = props.status;
  const commands = useConnectedAppCommands(environmentId);
  const presentation = appStatusPresentation(app, m);
  const repairRequest = appPairingKind(app) === "repair";
  const disabled = commands.busy || !commands.canManage;

  const revoke = () =>
    Dialog.confirm({
      title: gt("Revoke {name}?", { name: app.name }),
      message: gt(
        "Its credential stops working and its tools stop running. Its threads stay visible, and you can pair it again later.",
      ),
      confirmText: gt("Revoke"),
      destructive: true,
      onConfirm: () => void commands.revoke(app),
    });

  return (
    <ListSection
      title={props.machineLabel ?? gt("Status")}
      footer={
        !commands.canManage
          ? gt("This connection can view the app but not revoke or re-pair it.")
          : undefined
      }
    >
      <ListRowLayout
        label={presentation.label}
        description={app.appId}
        detail={
          app.lastSeenAt === null
            ? gt("Not seen yet")
            : gt("Seen {time} ago", { time: relativeTime(app.lastSeenAt, undefined, m) })
        }
      />
      {app.state === "granted" ? (
        <ListActionRow
          icon="xmark.circle.fill"
          label={gt("Revoke access")}
          description={gt("Stops its tools and rejects its credential. Threads stay visible.")}
          tone="danger"
          disabled={disabled}
          loading={commands.busy}
          onPress={revoke}
        />
      ) : repairRequest ? (
        <ListActionRow
          icon="arrow.clockwise"
          label={gt("Re-pair")}
          description={gt("{name} asked to pair again. Approving restores its access.", {
            name: app.name,
          })}
          disabled={disabled}
          loading={commands.busy}
          onPress={() => void commands.approve(app)}
        />
      ) : app.state === "revoked" || app.state === "denied" ? (
        <ListRowLayout
          icon="arrow.clockwise"
          label={gt("Re-pair")}
          description={
            props.machineLabel === null
              ? gt("Open {name} on its computer to ask for pairing again, then approve it here.", {
                  name: app.name,
                })
              : gt("Open {name} on {machine} to ask for pairing again, then approve it here.", {
                  name: app.name,
                  machine: props.machineLabel,
                })
          }
        />
      ) : null}
    </ListSection>
  );
}

/** The way out on mobile: revoke and re-pair; the rest of an app's settings stay on web and desktop. */
export function AppDetailSheet(props: {
  readonly card: AppCard;
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly onClose: () => void;
}) {
  const { card } = props;
  return (
    <Sheet title={card.name} onClose={props.onClose}>
      <ScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 16, gap: 20 }}
      >
        {card.statuses.length === 0 ? (
          <View className="px-2">
            <AppText className="text-sm text-foreground-muted">
              <T>
                This connection cannot see <Var>{card.name}</Var>'s pairing. Its threads stay listed
                here.
              </T>
            </AppText>
          </View>
        ) : (
          card.statuses.map((status) => (
            <AppEnvironmentSection
              key={status.environmentId}
              status={status}
              machineLabel={
                card.spansEnvironments
                  ? (props.environmentLabels.get(status.environmentId) ?? null)
                  : null
              }
            />
          ))
        )}
      </ScrollView>
    </Sheet>
  );
}
