import { msg, T, useGT, useMessages } from "gt-react";
import {
  APP_PAIRING_APPROVE_LABEL,
  appPairingKind,
} from "@lecturn/client-runtime/state/app-status";
import { AuthAccessReadScope, type AppStatus } from "@lecturn/contracts";
import { BlocksIcon, EllipsisIcon } from "lucide-react";

import { requestConfirmDialog } from "~/confirmDialog";
import { appsEnvironment } from "~/state/apps";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import {
  ConnectedAppCommand,
  ConnectedAppGatedTools,
  ConnectedAppIcon,
  RuntimeCeilingSelect,
} from "../apps/ConnectedAppDetails";
import { useConnectedAppCommands } from "../apps/useConnectedAppCommands";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import {
  connectedAppAccess,
  connectedAppStatus,
  deleteConnectedAppConfirmMessage,
  type ConnectedAppStatusTone,
} from "./ConnectedAppsSettings.logic";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

const STATUS_BADGE_VARIANT = {
  success: "success",
  warning: "warning",
  error: "error",
  muted: "secondary",
} as const satisfies Record<ConnectedAppStatusTone, string>;

const PAIRING_ROW_DESCRIPTIONS = {
  new: msg("Waiting for your approval to connect."),
  changed: msg(
    "Asks to run a different command, environment or origins than you approved. Its access is paused until you decide.",
  ),
  renew: msg("Asks for a new credential with the command you already approved."),
  repair: msg("Asks to pair again. Approving restores its access."),
} as const;

type ConnectedAppCommands = ReturnType<typeof useConnectedAppCommands>;

export function ConnectedAppsSettings() {
  const searchableSetting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const commands = useConnectedAppCommands(environmentId);
  const statuses = useEnvironmentQuery(
    environmentId !== null && canRead
      ? appsEnvironment.statuses({ environmentId, input: null })
      : null,
  );
  const apps = statuses.data ?? [];

  return (
    <SettingsPageContainer>
      {!canRead ? (
        <Alert variant="warning">
          <AlertDescription>
            <T>
              This connection cannot view connected apps. Pair with administrative access to manage
              them.
            </T>
          </AlertDescription>
        </Alert>
      ) : !commands.canManage ? (
        <Alert variant="info">
          <AlertDescription>
            <T>This connection can view connected apps but not approve, revoke or remove them.</T>
          </AlertDescription>
        </Alert>
      ) : null}
      {canRead && statuses.error !== null && apps.length === 0 ? (
        <Alert variant="error">
          <AlertDescription>{statuses.error}</AlertDescription>
        </Alert>
      ) : null}
      {canRead && statuses.data === null && statuses.error === null ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : null}
      {canRead && statuses.data !== null && apps.length === 0 ? (
        <SettingsSection {...searchableSetting("connected-apps")} hideTitle>
          <Empty className="min-h-52">
            <EmptyMedia variant="icon">
              <BlocksIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>No connected apps</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Apps built on Lecturn appear here when they ask to pair with this machine.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </SettingsSection>
      ) : null}
      {apps.map((app, index) => (
        <ConnectedAppSection
          key={app.appId}
          app={app}
          commands={commands}
          {...(index === 0 ? { id: searchableSetting("connected-apps").id } : {})}
        />
      ))}
    </SettingsPageContainer>
  );
}

function ConnectedAppSection({
  app,
  commands,
  id,
}: {
  readonly app: AppStatus;
  readonly commands: ConnectedAppCommands;
  readonly id?: string;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const status = connectedAppStatus(app, resolveMessage);
  const pairingKind = appPairingKind(app);
  const busy = commands.busyAppId === app.appId;
  const disabled = busy || !commands.canManage;
  const access = connectedAppAccess(app, resolveMessage);

  const remove = async (deleteThreads: boolean) => {
    const confirmed = await requestConfirmDialog(
      deleteConnectedAppConfirmMessage(app, deleteThreads),
      { variant: "destructive" },
    );
    if (confirmed === true) await commands.remove(app, deleteThreads);
  };
  const revoke = async () => {
    const confirmed = await requestConfirmDialog(
      gt(
        "Revoke {name}?\n\nIts credential stops working and its tools stop running. Its threads stay visible, and you can pair it again later.",
        { name: app.name },
      ),
      { variant: "destructive" },
    );
    if (confirmed === true) await commands.revoke(app);
  };

  return (
    <SettingsSection
      {...(id === undefined ? {} : { id })}
      title={app.name}
      icon={<ConnectedAppIcon iconDataUrl={app.iconDataUrl} />}
      titleAction={
        <Badge variant={STATUS_BADGE_VARIANT[status.tone]} size="sm" data-testid="app-status">
          {status.label}
        </Badge>
      }
      headerAction={
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt("More actions for {name}", { name: app.name })}
                disabled={disabled}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem variant="destructive" onClick={() => void remove(false)}>
              <T>Remove app</T>
            </MenuItem>
            <MenuItem variant="destructive" onClick={() => void remove(true)}>
              <T>Remove app and its threads</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      }
    >
      {pairingKind !== null ? (
        <SettingsRow
          title={gt("Pairing request")}
          description={resolveMessage(PAIRING_ROW_DESCRIPTIONS[pairingKind])}
          control={
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => void commands.deny(app)}
              >
                <T>Deny</T>
              </Button>
              <Button size="sm" disabled={disabled} onClick={() => void commands.approve(app)}>
                {resolveMessage(APP_PAIRING_APPROVE_LABEL[pairingKind])}
              </Button>
            </>
          }
        >
          {pairingKind === "changed" && app.pendingRequest !== null ? (
            <div className="space-y-1.5 pb-2">
              <p className="text-xs font-medium text-foreground/80">
                <T>Requested command</T>
              </p>
              <ConnectedAppCommand tools={app.pendingRequest.registration.headlessTools ?? null} />
            </div>
          ) : null}
        </SettingsRow>
      ) : app.state === "revoked" || app.state === "denied" ? (
        <SettingsRow
          title={gt("Re-pair")}
          description={gt(
            "Open {name} to ask for pairing again; you approve the request here or in the prompt that appears.",
            { name: app.name },
          )}
        />
      ) : null}
      <SettingsRow
        title={gt("Status")}
        description={app.appId}
        status={
          app.lastSeenAt === null
            ? gt("Not seen yet")
            : gt("Last seen {time}", {
                time: formatRelativeTimeLabel(app.lastSeenAt, undefined, resolveMessage),
              })
        }
      />
      <SettingsRow title={gt("Scopes")} description={gt("What the app's credential allows.")}>
        <ul className="space-y-1 pb-2 text-xs">
          {access.map((item) => (
            <li key={item.title}>
              <span className="font-medium text-foreground/85">{item.title}.</span>{" "}
              <span className="text-muted-foreground">{item.detail}</span>
            </li>
          ))}
        </ul>
      </SettingsRow>
      <SettingsRow
        title={gt("Pinned command")}
        description={gt("Approved at pairing; a change asks again.")}
      >
        <div className="pb-2">
          <ConnectedAppCommand tools={app.headlessTools} />
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt("Gated tools")}
        description={gt("Tools the app marked as needing approval.")}
        status={<ConnectedAppGatedTools toolPrefix={app.toolPrefix} gatedTools={app.gatedTools} />}
      />
      <SettingsRow
        title={gt("Runtime ceiling")}
        description={gt(
          "The most the app's gated tools may run without asking, whatever the thread's mode.",
        )}
        control={
          <RuntimeCeilingSelect
            value={app.runtimeCeiling}
            disabled={disabled}
            onChange={(ceiling) => void commands.setRuntimeCeiling(app, ceiling)}
          />
        }
      />
      {app.state === "granted" ? (
        <SettingsRow
          title={gt("Revoke access")}
          description={gt("Stops its tools and rejects its credential. Threads stay visible.")}
          control={
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={disabled}
              onClick={() => void revoke()}
            >
              <T>Revoke</T>
            </Button>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
