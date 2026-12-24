import {
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type EnvironmentId,
  managedCapabilityDenial,
} from "@lecturn/contracts";

import { isElectron } from "../env";
import { isLoopbackHostname } from "../environments/primary";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useManagedPolicy } from "../state/managedPolicy";
import { useEnvironmentScope } from "../state/session";
import { useCloudLinkState } from "./cloudLinkState";
import { hasCloudPublicConfig } from "./publicConfig";
import { resolveLecturnConnectTurnOn } from "./lecturnConnectState";

/** Whether this client can turn on Lecturn Connect for `environmentId`, and if not, why. */
export function useLecturnConnectTurnOn(environmentId: EnvironmentId | null) {
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const connectDenial = managedCapabilityDenial(useManagedPolicy(environmentId), "connect");
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const linkState = useCloudLinkState(environmentId).data;
  return resolveLecturnConnectTurnOn({
    desktopApp: isElectron,
    // Unknown while loading and on older servers, which keep today's switch in Settings.
    linkableHere: linkState?.linkableHere ?? true,
    localBrowser:
      !isElectron &&
      environmentId !== null &&
      environmentId === primaryEnvironmentId &&
      isLoopbackHostname(window.location.hostname),
    cloudConfigured: hasCloudPublicConfig(),
    canReadRelay,
    canWriteRelay,
    connectDenial,
  });
}
