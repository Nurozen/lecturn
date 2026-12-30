import { T, useGT, useMessages } from "gt-react";
import { hasPhoneConnectAccount } from "../../lib/androidHostAccess";
import { PhoneConnectAccountSection } from "../cloud/PhoneConnectAccount";
import { useAtomValue } from "@effect/atom-react";
import { AuthAccessWriteScope, AuthRelayReadScope, AuthRelayWriteScope } from "@lecturn/contracts";
import * as Option from "effect/Option";
import { Link } from "@tanstack/react-router";

import { connectAccountProfilesAtom } from "~/cloud/connectAccounts";
import { useHostHoldsConnectDevices } from "~/cloud/connectDeviceApproval";
import { usePrimaryCloudLinkState } from "~/cloud/cloudLinkState";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { usePrimaryEnvironment } from "~/state/environments";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { CloudLinkRow } from "./SavedEnvironmentRows";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { relayHealthStatus } from "./RelaySettings.logic";

function ConfiguredRelaySettings() {
  const gt = useGT();
  const resolveMessage = useMessages();
  const primary = usePrimaryEnvironment();
  const link = usePrimaryCloudLinkState();
  const profiles = useAtomValue(connectAccountProfilesAtom);
  const accounts = useAtomValue(relayEnvironmentDiscovery.accountStatesValueAtom);
  const refreshDiscovery = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const primaryEnvironmentId = primary?.environmentId ?? null;
  const canReadRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope);
  const canManageRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope);
  const canWriteAccess = useEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope);
  const canRequireDeviceApproval = useHostHoldsConnectDevices(primaryEnvironmentId);
  const requireConnectDeviceApproval = primary?.serverConfig?.settings.requireConnectDeviceApproval;
  const ownerId = link.data?.cloudUserId;
  const owner = ownerId ? profiles.get(ownerId) : undefined;
  const accountState = ownerId ? accounts.get(ownerId) : undefined;
  const environment = primary ? accountState?.environments.get(primary.environmentId) : undefined;
  const status = relayHealthStatus(
    {
      deviceRelayConflict: link.data?.deviceRelayConflict,
      linked: link.data?.linked ?? false,
      managedTunnel: link.data?.managedTunnelActive ?? link.data?.linked ?? false,
      checking: link.isPending || (accountState?.refreshing ?? false),
      error: link.error ?? (accountState ? Option.getOrNull(accountState.error)?.message : null),
      availability: environment?.availability,
      offline: accountState?.offline ?? false,
    },
    resolveMessage,
  );

  if (!link.target) {
    return (
      <SettingsSection title={gt("Relay")}>
        <SettingsRow
          title={gt("Manage relay on your host")}
          description={gt(
            "Open Settings → Relay in the Lecturn desktop app or the web app served by your host to publish that environment. This hosted web client does not run a relay.",
          )}
          control={
            <Button render={<Link to="/settings/connections" />} variant="outline">
              <T>View connections</T>
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  return (
    <>
      <SettingsSection id="relay-health" title={gt("Relay health")}>
        <SettingsRow
          title={primary?.label ?? gt("This environment")}
          description={
            <span role="status" className="flex items-start gap-2">
              <span
                key={status.tone}
                aria-hidden="true"
                className="lecturn-relay-status-dot mt-1.5 shrink-0"
                data-status={status.tone}
              />
              <span>{status.label}</span>
            </span>
          }
          status={environment ? Option.getOrNull(environment.error)?.message : undefined}
          control={
            <Button
              variant="outline"
              disabled={link.isPending || accountState?.refreshing}
              onClick={() => {
                link.refresh();
                void refreshDiscovery();
              }}
            >
              <T>Refresh status</T>
            </Button>
          }
        />
        {link.data?.deviceRelayConflict ? (
          <SettingsRow
            title={gt("Device relay in use")}
            description={link.data.deviceRelayConflict}
          />
        ) : null}
        <SettingsRow
          title={gt("Associated account")}
          description={
            link.data?.linked
              ? (owner?.email ?? owner?.label ?? gt("Another Lecturn account"))
              : gt("Not linked to an account")
          }
        />
        {link.data?.relayUrl ? (
          <SettingsRow title={gt("Relay service")} description={link.data.relayUrl} />
        ) : null}
      </SettingsSection>
      <SettingsSection id="relay-publishing" title={gt("Publishing")}>
        <p className="px-3 py-4 text-sm leading-relaxed text-muted-foreground sm:px-4">
          <T>
            This device can publish through one relay at a time, across all Lecturn installations.
            The relay belongs to one account. Switching accounts does not move its projects. Unlink
            it before publishing to another account.
          </T>
        </p>
        <CloudLinkRow
          environmentId={link.target.environmentId}
          canReadRelay={canReadRelay}
          canManageRelay={canManageRelay}
          connectDeviceApproval={
            !canRequireDeviceApproval || requireConnectDeviceApproval === undefined
              ? null
              : { required: requireConnectDeviceApproval, canManage: canWriteAccess }
          }
        />
      </SettingsSection>
    </>
  );
}

export function RelaySettings() {
  const gt = useGT();
  return (
    <SettingsPageContainer>
      {hasPhoneConnectAccount() ? (
        <>
          <PhoneConnectAccountSection />
          <Button render={<Link to="/settings/connections" />} variant="outline">
            <T>View connections</T>
          </Button>
        </>
      ) : hasCloudPublicConfig() ? (
        <ConfiguredRelaySettings />
      ) : (
        <SettingsSection title={gt("Relay")}>
          <SettingsRow
            title={gt("Lecturn Connect is not configured")}
            description={gt(
              "This installation supports local and direct connections. Configure Lecturn Connect to publish this environment through a relay.",
            )}
          />
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}
