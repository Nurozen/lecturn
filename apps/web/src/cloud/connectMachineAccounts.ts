import type { Discovery } from "@lecturn/client-runtime/relay";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { relayEnvironmentDiscovery } from "../state/relay";
import {
  accountMarkLabels,
  connectAccountProfilesAtom,
  type ConnectAccountProfiles,
} from "./connectAccounts";
import { knownConnectAccountsAtom } from "./knownAccounts";

/**
 * Which account listed each Lecturn Connect machine, and which accounts could not be listed. Both
 * are empty with fewer than two known accounts, when "your account" is already unambiguous.
 */
export function connectMachineAccounts(input: {
  readonly knownAccountIds: ReadonlyArray<string>;
  readonly profiles: ConnectAccountProfiles;
  readonly accountStates: ReadonlyMap<
    string,
    Pick<Discovery.RelayEnvironmentDiscoveryState, "environments" | "error">
  >;
}) {
  const labelByEnvironmentId = new Map<string, string>();
  const failures: Array<{ readonly label: string; readonly error: unknown }> = [];
  if (input.knownAccountIds.length < 2) return { labelByEnvironmentId, failures };
  const marks = accountMarkLabels(input.profiles);
  for (const [accountId, state] of input.accountStates) {
    const label = input.profiles.get(accountId)?.label ?? marks.get(accountId);
    if (label === undefined) continue;
    for (const environmentId of state.environments.keys()) {
      // The first account wins, as it does for the owner a new connection is saved under.
      if (!labelByEnvironmentId.has(environmentId)) labelByEnvironmentId.set(environmentId, label);
    }
    if (Option.isSome(state.error)) failures.push({ label, error: state.error.value });
  }
  return { labelByEnvironmentId, failures };
}

export const connectMachineAccountsAtom = Atom.make((get) =>
  connectMachineAccounts({
    knownAccountIds: get(knownConnectAccountsAtom).accountIds,
    profiles: get(connectAccountProfilesAtom),
    accountStates: get(relayEnvironmentDiscovery.accountStatesValueAtom),
  }),
).pipe(Atom.withLabel("connect:machine-accounts"));
