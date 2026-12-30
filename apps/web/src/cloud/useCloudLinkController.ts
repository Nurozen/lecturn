import { AuthRelayReadScope, AuthRelayWriteScope, type EnvironmentId } from "@lecturn/contracts";
import { ManagedRelay, selectedTeam } from "@lecturn/client-runtime/relay";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { threadDecisionEnvironment } from "../state/threadDecisions";
import { useConnectAccountAuth } from "./useConnectAccountAuth";
import { useAtomValue } from "@effect/atom-react";
import {
  findErrorTraceId,
  thrownErrorMessage,
  translatableError,
} from "@lecturn/client-runtime/errors";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import { msg, useMessages } from "gt-react";
import { createAccountBillingClient, createAccountTeamsClient } from "./accountRelayClients";
import { readToken } from "./accountTokens";
import { describePublishAccount } from "./cloudLinkAccount";
import { connectAccountProfilesAtom } from "./connectAccounts";
import { knownConnectAccountsAtom } from "./knownAccounts";
import { isConnectSubscriptionRequired } from "./connectSubscriptionGate";

import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { stackedThreadToast } from "../components/ui/toastHelpers";
import { relayFailureReason } from "./relayFailureReason";
import { relayEnvironmentDiscovery } from "../state/relay";
import {
  readEnvironmentCanConfigureRelay,
  readEnvironmentScope,
  useEnvironmentCanConfigureRelay,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { isCloudEnvironmentLinkError } from "./linkEnvironment";
import { refreshManagedTunnelUsage } from "./managedRelayState";
import {
  linkEnvironment as linkEnvironmentAtom,
  unlinkEnvironment as unlinkEnvironmentAtom,
  updateEnvironmentPreferences as updateEnvironmentPreferencesAtom,
} from "./linkEnvironmentAtoms";
import { readCachedCloudLinkState, useCloudLinkState } from "./cloudLinkState";
import { isManagedTunnelActive, cloudChangeReplacesLink } from "./lecturnConnectState";

export interface CloudLinkDesiredState {
  readonly managedTunnel: boolean;
  readonly publish: boolean;
  readonly decisions?: boolean;
  readonly unlink?: boolean;
  readonly holdWebhooksWhileOffline?: boolean;
}

const isManagedRelayRequestFailedError = Schema.is(ManagedRelay.ManagedRelayRequestFailedError);
const isManagedRelayClientError = Schema.is(ManagedRelay.ManagedRelayClientError);

/** The account's tunnel cap when the relay refused a new tunnel for being at it. */
function tunnelLimitFromLinkFailure(cause: unknown): number | null {
  if (!isCloudEnvironmentLinkError(cause)) return null;
  const relayCause = cause.cause;
  if (!isManagedRelayRequestFailedError(relayCause)) return null;
  return relayCause.relayError?._tag === "RelayEnvironmentLinkLimitExceededError"
    ? relayCause.relayError.maxTunnels
    : null;
}

/**
 * Links `environmentId` as `accountId`, with that account's own token, or as
 * Clerk's active account when none is given. `onSelectAccount` is the surface's picker.
 */
export function useCloudLinkController(
  environmentId: EnvironmentId | null,
  options: {
    readonly accountId?: string | null | undefined;
    readonly onSelectAccount?: (accountId: string) => void;
  } = {},
) {
  const resolveMessage = useMessages();
  const auth = useConnectAccountAuth();
  const known = useAtomValue(knownConnectAccountsAtom);
  const profiles = useAtomValue(connectAccountProfilesAtom);
  const userId = options.accountId === undefined ? auth.userId : options.accountId;
  const isSignedIn =
    userId === auth.userId
      ? auth.isSignedIn
      : Boolean(userId) && !known.needsSignIn.includes(userId ?? "");
  const readAccountToken = (accountId: string | null | undefined) =>
    accountId ? readToken(accountId) : Promise.resolve(null);
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const linkEnvironment = useAtomCommand(linkEnvironmentAtom, {
    reportFailure: false,
  });
  const unlinkEnvironment = useAtomCommand(unlinkEnvironmentAtom, {
    reportFailure: false,
  });
  const updateDecisionFunding = useAtomCommand(threadDecisionEnvironment.funding, {
    reportFailure: false,
  });
  const updateEnvironmentPreferences = useAtomCommand(updateEnvironmentPreferencesAtom, {
    reportFailure: false,
  });
  const cloudLinkState = useCloudLinkState(environmentId);
  const accountRef = useRef(userId);
  const companyPublishingAllowed = useRef(true);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- publishes the committed account to a ref that async link operations check, clearing it on unmount
  useEffect(() => {
    accountRef.current = userId;
    return () => {
      accountRef.current = undefined;
    };
  }, [userId]);
  const [subscriptionRequiredFor, setSubscriptionRequiredFor] = useState<string | null>(null);
  const subscriptionRequired = Boolean(userId && subscriptionRequiredFor === userId);
  const relayEnvironments = useAtomValue(relayEnvironmentDiscovery.stateValueAtom).environments;
  const relayProviderKind = environmentId
    ? relayEnvironments.get(environmentId)?.environment.endpoint.providerKind
    : undefined;
  const [operationError, setOperationError] = useState<string | null>(null);
  const [tunnelLimit, setTunnelLimit] = useState<number | null>(null);

  const reportUpdateFailure = (cause: unknown, reason?: string) => {
    if (isConnectSubscriptionRequired(cause)) {
      setSubscriptionRequiredFor(userId ?? null);
      setOperationError(null);
      return;
    }
    const message =
      thrownErrorMessage(cause, m) ?? m(msg("Could not update Lecturn Connect access."));
    const traceId = findErrorTraceId(cause);
    console.error("[lecturn-connect] Could not update Lecturn Connect", {
      message,
      traceId,
      cause,
    });
    setOperationError(
      traceId ? m(msg("{message} Trace ID: {traceId}", { message, traceId })) : message,
    );
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not update Lecturn Connect")),
        description: reason ?? relayFailureReason(cause) ?? message,
        ...(traceId
          ? {
              actionProps: {
                children: m(msg("Copy trace ID")),
                onClick: () => void navigator.clipboard?.writeText(traceId),
              },
              actionVariant: "outline",
            }
          : {}),
        data: { hideCopyButton: true },
      }),
    );
  };

  const linkData = cloudLinkState.data;
  const linkRevoked = linkData?.linkRevoked ?? false;
  const managedTunnelActive = linkData ? isManagedTunnelActive(linkData, relayProviderKind) : false;
  const managedTunnelOutOfSync =
    linkData !== null && !managedTunnelActive && isManagedTunnelActive(linkData, undefined);
  const publishAgentActivity = cloudLinkState.data?.publishAgentActivity ?? false;
  const holdWebhooksWhileOffline = cloudLinkState.data?.holdWebhooksWhileOffline ?? false;
  const linked = !linkRevoked && (cloudLinkState.data?.linked ?? false);
  const canConfigureRelay = useEnvironmentCanConfigureRelay(environmentId);
  const needsRelayConfiguration = (desired: CloudLinkDesiredState) =>
    !canConfigureRelay &&
    linkData !== null &&
    (cloudChangeReplacesLink(linkData, relayProviderKind, desired) ||
      ((desired.managedTunnel || desired.publish) && Boolean(linkData.deviceRelayConflict)));

  const { onSelectAccount } = options;
  const publishAccount = describePublishAccount(
    {
      linked,
      accountId: userId,
      accountSignedIn: Boolean(isSignedIn),
      publisherId: cloudLinkState.data?.cloudUserId,
      knownAccountIds: known.accountIds,
      needsSignIn: known.needsSignIn,
      profiles,
      canChoose: onSelectAccount !== undefined,
    },
    resolveMessage,
  );
  const accountMismatchMessage = publishAccount.message;
  const { actAs } = publishAccount;
  const accountMismatchAction =
    actAs && onSelectAccount
      ? { label: actAs.label, run: () => onSelectAccount(actAs.accountId) }
      : null;

  const checkSubscription = async (clerkToken?: string): Promise<boolean> => {
    const account = userId;
    const organizationId = linked
      ? (cloudLinkState.data?.organizationId ?? null)
      : selectedTeam(userId);
    try {
      companyPublishingAllowed.current = true;
      if (organizationId) {
        const result = await createAccountTeamsClient(account, clerkToken || undefined).list();
        if (accountRef.current !== account || (!linked && selectedTeam(account) !== organizationId))
          return false;
        const organization = result.organizations.find(
          (item) => item.organizationId === organizationId,
        );
        if (!organization?.hasAccess) {
          setOperationError(
            m(
              msg(
                "Your company Connect access is not active. Ask your administrator to assign a seat and check company billing.",
              ),
            ),
          );
          return false;
        }
        companyPublishingAllowed.current = organization.policy?.publishAgentActivity !== false;
        setSubscriptionRequiredFor(null);
        setOperationError(null);
        return true;
      }
      const status = await createAccountBillingClient(account, clerkToken || undefined).getStatus();
      if (!account || accountRef.current !== account) return false;
      if (status.state === "unavailable") {
        // Reported here rather than thrown: the compiler skips a hook with `throw` inside `try`.
        reportUpdateFailure(
          translatableError(msg("Your subscription could not be checked. Refresh to try again.")),
        );
        return false;
      }
      // A disabled billing service does not impose a purchase requirement.
      const allowed = status.state === "disabled" || status.hasAccess;
      setSubscriptionRequiredFor(allowed ? null : account);
      setOperationError(null);
      return allowed;
    } catch (cause) {
      if (accountRef.current === account) reportUpdateFailure(cause);
      return false;
    }
  };

  const reconcileCloudState = async (desired: CloudLinkDesiredState): Promise<boolean> => {
    setOperationError(null);
    const organizationId = linked
      ? (cloudLinkState.data?.organizationId ?? null)
      : selectedTeam(userId);
    setTunnelLimit(null);
    const target = cloudLinkState.target;
    if (!target) {
      reportUpdateFailure(new Error(m(msg("Choose an environment first."))));
      return false;
    }
    const environmentId = target.environmentId;
    const canManageLink = () => {
      if (
        !readEnvironmentScope(environmentId, AuthRelayReadScope) ||
        !readEnvironmentScope(environmentId, AuthRelayWriteScope)
      ) {
        reportUpdateFailure(
          new Error(
            m(msg("This connection needs permission to view and manage Lecturn Connect settings.")),
          ),
        );
        return false;
      }
      return true;
    };
    const readLinkState = () => {
      const state = readCachedCloudLinkState(target);
      if (state === null) {
        reportUpdateFailure(
          new Error(m(msg("Wait until the current Lecturn Connect settings can be read."))),
        );
      }
      return state;
    };
    if (!canManageLink()) return false;
    let keepDecisionFunding = desired.decisions === true && desired.unlink !== true;
    let revokeFundingGeneration: number | null = null;
    if (
      linked &&
      !desired.managedTunnel &&
      !desired.publish &&
      !keepDecisionFunding &&
      appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
        .capabilities.threadDecisions === true
    ) {
      const funding = await executeAtomQuery(
        appAtomRegistry,
        threadDecisionEnvironment.fundingStatus({ environmentId, input: {} }),
        { refresh: true, reportFailure: false },
      );
      if (
        funding._tag === "Failure" ||
        (funding.value.state === "unavailable" && !desired.unlink)
      ) {
        reportUpdateFailure(
          translatableError(
            msg(
              "Could not verify decision funding. Retry before removing this environment’s cloud link.",
            ),
          ),
        );
        return false;
      }
      if (desired.unlink) revokeFundingGeneration = funding.value.generation;
      else
        keepDecisionFunding = funding.value.state === "active" || funding.value.state === "pending";
    }
    const wantsLink = desired.managedTunnel || desired.publish || keepDecisionFunding;
    if (wantsLink && readLinkState() === null) return false;
    // Another account's link can only be removed, and only when it is one of
    // this client's own accounts.
    if (accountMismatchMessage && (wantsLink || !publishAccount.unlink.allowed)) {
      reportUpdateFailure(new Error(accountMismatchMessage));
      return false;
    }
    const tokenAccountId =
      !wantsLink && publishAccount.unlink.allowed ? publishAccount.unlink.tokenAccountId : userId;
    const tokenResult = await settlePromise(() => readAccountToken(tokenAccountId));
    if (!canManageLink()) return false;

    // A failed mutation may have partially applied, so refresh server state on every exit.
    if (!wantsLink) {
      if (revokeFundingGeneration !== null) {
        const revoked = await updateDecisionFunding({
          environmentId,
          input: { operation: "revoke", expectedGeneration: revokeFundingGeneration },
        });
        if (revoked._tag === "Failure") {
          reportUpdateFailure(squashAtomCommandFailure(revoked));
          return false;
        }
      }
      // Unlink needs no relay token; failed token reads must still allow it.
      const unlinkResult = await unlinkEnvironment({
        target,
        clerkToken: tokenResult._tag === "Success" ? (tokenResult.value ?? null) : null,
      });
      refreshManagedTunnelUsage();
      if (unlinkResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(unlinkResult)) {
          const cause = squashAtomCommandFailure(unlinkResult);
          // Only the relay delete fails with a relay error, and it runs after the local unlink.
          const relayKeptLink =
            isCloudEnvironmentLinkError(cause) && isManagedRelayClientError(cause.cause);
          reportUpdateFailure(
            cause,
            relayKeptLink
              ? m(
                  msg(
                    "Disconnected here, but Lecturn Connect still lists it. Remove it in Account.",
                  ),
                )
              : undefined,
          );
        }
        cloudLinkState.refresh();
        await refreshRelayEnvironments();
        return false;
      }
    } else {
      const currentLinkState = readLinkState();
      if (currentLinkState === null) return false;
      if (tokenResult._tag === "Failure") {
        reportUpdateFailure(squashAtomCommandFailure(tokenResult));
        return false;
      }
      const clerkToken = tokenResult.value;
      if (!clerkToken) {
        reportUpdateFailure(new Error(m(msg("Sign in to Lecturn Connect before enabling this."))));
        return false;
      }
      const replacesLink =
        Boolean(currentLinkState.deviceRelayConflict) ||
        cloudChangeReplacesLink(currentLinkState, relayProviderKind, {
          managedTunnel: desired.managedTunnel,
          // A link kept only for decision funding is made the same way.
          publish: desired.publish || keepDecisionFunding,
        });
      if (replacesLink && !readEnvironmentCanConfigureRelay(environmentId)) {
        reportUpdateFailure(
          new Error(
            m(
              msg(
                "This connection needs the relay configuration permission to configure Lecturn Connect.",
              ),
            ),
          ),
        );
        return false;
      }
      if (
        ((desired.managedTunnel || desired.publish) && !(await checkSubscription(clerkToken))) ||
        (!linked && selectedTeam(userId) !== organizationId)
      )
        return false;
      if (replacesLink) {
        const linkResult = await linkEnvironment({
          target,
          clerkToken,
          mode: desired.managedTunnel ? "managed" : desired.publish ? "publish_only" : "decisions",
          publishAgentActivity: desired.publish && companyPublishingAllowed.current,
          ...(organizationId && (desired.managedTunnel || desired.publish)
            ? { organizationId }
            : {}),
        });
        // Any link attempt can change the account's tunnel count.
        refreshManagedTunnelUsage();
        if (linkResult._tag === "Failure") {
          if (!isAtomCommandInterrupted(linkResult)) {
            const cause = squashAtomCommandFailure(linkResult);
            // The caller shows an upgrade prompt instead of an error.
            const limit = tunnelLimitFromLinkFailure(cause);
            if (limit === null) reportUpdateFailure(cause);
            else setTunnelLimit(limit);
          }
          cloudLinkState.refresh();
          return false;
        }
      }
      if (!canManageLink() || readLinkState() === null) {
        cloudLinkState.refresh();
        return false;
      }
      const prefResult = await updateEnvironmentPreferences({
        target,
        publishAgentActivity: desired.publish && companyPublishingAllowed.current,
        ...(desired.holdWebhooksWhileOffline === undefined
          ? {}
          : { holdWebhooksWhileOffline: desired.holdWebhooksWhileOffline }),
      });
      if (prefResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(prefResult)) {
          reportUpdateFailure(squashAtomCommandFailure(prefResult));
        }
        cloudLinkState.refresh();
        return false;
      }
    }

    cloudLinkState.refresh();
    const refreshResult = await refreshRelayEnvironments();
    if (refreshResult._tag === "Failure" && !isAtomCommandInterrupted(refreshResult)) {
      reportUpdateFailure(squashAtomCommandFailure(refreshResult));
      return false;
    }
    return true;
  };

  return {
    isSignedIn,
    linkState: cloudLinkState,
    linked,
    linkRevoked,
    managedTunnelActive,
    managedTunnelOutOfSync,
    publishAgentActivity,
    holdWebhooksWhileOffline,
    operationError,
    subscriptionRequired,
    checkSubscription,
    accountMismatchMessage,
    accountMismatchAction,
    unlinkBlocked: publishAccount.mismatch && !publishAccount.unlink.allowed,
    tunnelLimit,
    needsRelayConfiguration,
    reconcileCloudState,
  };
}
