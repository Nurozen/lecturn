import { managedCapabilityDenial } from "@lecturn/client-runtime/contract-labels";
import { AuthRelayWriteScope, type EnvironmentId } from "@lecturn/contracts";

import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentCanConfigureRelay, readEnvironmentScope } from "../../state/session";

/**
 * A policy that turns Connect off refuses relay links and preferences, which would fail the
 * whole batch, so those environments are skipped like ones this session cannot configure.
 */
export function canUpdateConnect(environmentId: EnvironmentId): boolean {
  const policy = appAtomRegistry.get(
    serverEnvironment.configValueAtom(environmentId),
  )?.managedPolicy;
  return (
    readEnvironmentScope(environmentId, AuthRelayWriteScope) &&
    managedCapabilityDenial(policy, "connect") === undefined
  );
}

/** Linking also saves the preference, so it needs both permissions. */
export function canLinkToConnect(environmentId: EnvironmentId): boolean {
  return canUpdateConnect(environmentId) && readEnvironmentCanConfigureRelay(environmentId);
}
