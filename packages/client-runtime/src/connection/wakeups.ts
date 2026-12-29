import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";

export type ConnectionWakeup =
  | "application-active"
  | "application-active-probe"
  | "application-active-long"
  // Replaces a live session outright, as when an embed token rotates.
  | "application-active-reconnect"
  | "application-focused"
  | "credentials-changed"
  | "network-changed"
  | AccountCredentialsChanged;

/**
 * Connect accounts that signed in or out. Relay targets owned by another
 * account keep their connection; the bare "credentials-changed" reason stands
 * for every account.
 */
export interface AccountCredentialsChanged {
  readonly _tag: "AccountCredentialsChanged";
  readonly accountIds: ReadonlySet<string>;
}

export function accountCredentialsChanged(change: {
  readonly added: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
}): AccountCredentialsChanged {
  return {
    _tag: "AccountCredentialsChanged",
    accountIds: new Set([...change.added, ...change.removed]),
  };
}

/**
 * Whether a wakeup changes the credentials of a relay target owned by
 * `accountId`. An untagged target may belong to any account, so every
 * credentials change applies to it.
 */
export function isCredentialsChangeFor(
  reason: ConnectionWakeup,
  accountId: string | undefined,
): boolean {
  if (typeof reason === "string") {
    return reason === "credentials-changed";
  }
  return accountId === undefined || reason.accountIds.has(accountId);
}

function isApplicationActiveWakeup(reason: ConnectionWakeup): boolean {
  return (
    reason === "application-active" ||
    reason === "application-active-probe" ||
    reason === "application-active-long" ||
    reason === "application-active-reconnect"
  );
}

export function resetsRetryBackoff(reason: ConnectionWakeup): boolean {
  return isApplicationActiveWakeup(reason) || reason === "network-changed";
}

// A reconnect replaces the session, and the new session subscribes on its own.
export function shouldResubscribeAfterWakeup(reason: ConnectionWakeup): boolean {
  return isApplicationActiveWakeup(reason) && reason !== "application-active-reconnect";
}

// A brief app switch (the mobile probe) does not justify listing the whole account again.
export function shouldRelistAccountAfterWakeup(reason: ConnectionWakeup): boolean {
  return (
    reason === "application-active" ||
    reason === "application-active-long" ||
    reason === "application-focused"
  );
}

// Focus fires on every window switch; any wakeup would arm a running probe's silent-socket check.
export function reachesConnectionSupervisor(reason: ConnectionWakeup): boolean {
  return reason !== "application-focused";
}

export class ConnectionWakeups extends Context.Service<
  ConnectionWakeups,
  {
    readonly changes: Stream.Stream<ConnectionWakeup>;
  }
>()("@lecturn/client-runtime/connection/wakeups/ConnectionWakeups") {}

const make = (service: ConnectionWakeups["Service"]) => ConnectionWakeups.of(service);

export const layer = (service: ConnectionWakeups["Service"]) =>
  Layer.succeed(ConnectionWakeups, make(service));
