import { msg, T, useGT, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { useAuth, useClerk, useUser } from "@clerk/react";
import type { RelayBillingStatus } from "@lecturn/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { rememberBillingCheckoutAccount } from "../../cloud/accountPicker";
import { createAccountBillingClient } from "../../cloud/accountRelayClients";
import { openConnectSignIn } from "../../cloud/connectAuthCompatibility";
import { configuredHostedAppUrl, isHostedStaticApp } from "../../hostedPairing";
import { CreditCardIcon, RadioTowerIcon } from "lucide-react";
import { Button } from "../ui/button";
import { retryClerkLoad, useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import type { PickedConnectAccount } from "../clerk/ConnectAccountPicker";
import { useConnectSignOut } from "../clerk/useConnectSignOut";
import { useLecturnConnectAuthPrompt } from "../clerk/useLecturnConnectAuthPrompt";
import { DecisionFundingAccounts } from "./DecisionFundingAccounts";
import { createBillingStatusLoader } from "./billingStatusLoader";

const BILLING_STATE_LABELS: Record<RelayBillingStatus["state"], string> = {
  disabled: msg("Subscription billing is not enabled"),
  unavailable: msg("Subscription status unavailable"),
  free: msg("No active Connect subscription"),
  trialing: msg("Subscription: trialing"),
  active: msg("Subscription: active"),
  past_due: msg("Subscription: past due"),
  canceled: msg("Subscription: canceled"),
};

/**
 * `account` is the dialog's chosen account. Without one, as in Clerk's profile,
 * billing follows Clerk's active account.
 */
export function BillingAccount({
  embedded = false,
  account,
}: {
  embedded?: boolean;
  account?: PickedConnectAccount;
}) {
  return (
    <HostedBillingAccount
      embedded={embedded}
      hosted={isHostedStaticApp()}
      account={account?.visible ? account : null}
    />
  );
}

function HostedBillingAccount({
  embedded,
  hosted,
  account,
}: {
  embedded: boolean;
  hosted: boolean;
  account: PickedConnectAccount | null;
}) {
  const auth = useAuth();
  const { isLoaded } = auth;
  const loadFailed = useClerkLoadFailed();
  const userId = account ? account.accountId : auth.userId;
  const isSignedIn = account ? account.accountId != null : auth.isSignedIn;
  if (loadFailed)
    return (
      <div className="p-8">
        <Button onClick={retryClerkLoad}>
          <T>Retry sign-in</T>
        </Button>
      </div>
    );
  if (!isLoaded)
    return (
      <div className="p-8" role="status">
        <T>Loading account…</T>
      </div>
    );
  return (
    <SignedBillingAccount
      key={userId ?? "signed-out"}
      accountId={userId ?? null}
      email={account?.email ?? null}
      picker={account?.picker ?? null}
      signedIn={Boolean(isSignedIn)}
      embedded={embedded}
      hosted={hosted}
    />
  );
}

function SignedBillingAccount({
  accountId: userId,
  email,
  picker,
  signedIn,
  embedded,
  hosted,
}: {
  /** The account whose billing this is, read with its own token. */
  accountId: string | null;
  /** The chosen account's email. null names Clerk's active user. */
  email: string | null;
  picker: ReactNode;
  signedIn: boolean;
  embedded: boolean;
  hosted: boolean;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const clerk = useClerk();
  const { requestSignOut, requestSignOutAll, canSignOutAll, signOutDialog } = useConnectSignOut(
    hosted ? `${window.location.origin}/account/billing` : undefined,
    userId ?? undefined,
  );
  const { authPrompt, openAuthPrompt } = useLecturnConnectAuthPrompt();
  const { user } = useUser();
  const [status, setStatus] = useState<RelayBillingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  const busy = useRef(false);
  const statusLoader = useRef<ReturnType<typeof createBillingStatusLoader> | null>(null);
  const client = createAccountBillingClient(userId);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- loads billing status, refreshes it on window focus, and disposes the loader on unmount
  useEffect(() => {
    mounted.current = true;
    const loader = createBillingStatusLoader(client, {
      status: (value) => {
        setStatus(value);
        setError(null);
      },
      error: () =>
        setError(m(msg("Your subscription could not be checked. Refresh to try again."))),
    });
    statusLoader.current = loader;
    const refresh = () => {
      if (signedIn) void loader.refresh();
    };
    if (signedIn) {
      const sessionId = hosted
        ? new URL(window.location.href).searchParams.get("session_id")
        : null;
      void loader.refresh(sessionId ?? undefined);
    }
    if (!hosted) window.addEventListener("focus", refresh);
    return () => {
      loader.dispose();
      statusLoader.current = null;
      window.removeEventListener("focus", refresh);
      mounted.current = false;
    };
  }, [client, signedIn, hosted]);

  async function run(action: () => Promise<RelayBillingStatus | string | void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (mounted.current) {
        if (typeof result === "string") {
          if (picker && userId) rememberBillingCheckoutAccount(userId);
          window.location.assign(result);
        } else if (result) setStatus(result);
      }
    } catch {
      if (mounted.current)
        setError(
          gt("The billing request could not be completed. Refresh your status and try again."),
        );
    }
    busy.current = false;
    if (mounted.current) setPending(false);
  }
  const signedInEmail = picker ? email : user?.primaryEmailAddress?.emailAddress;
  return (
    <section className="mx-auto w-full max-w-2xl space-y-7 px-6 py-8 sm:px-8">
      {authPrompt}
      {signOutDialog}
      <header>
        <div className="mb-4 flex size-11 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
          <RadioTowerIcon className="size-5" />
        </div>
        <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
          Lecturn Connect
        </p>
        <h2 className="mt-2 text-2xl font-semibold">
          <T>Your connection, everywhere.</T>
        </h2>
      </header>
      <p className="text-sm text-muted-foreground">
        <T>Local connections, direct pairing, SSH and Tailscale remain free.</T>
      </p>
      {!signedIn ? (
        <Button
          onClick={() =>
            hosted
              ? openConnectSignIn(clerk, {
                  forceRedirectUrl: `${window.location.origin}/account/billing`,
                })
              : openAuthPrompt()
          }
        >
          <T>Sign in</T>
        </Button>
      ) : (
        <>
          {picker}
          {userId && <DecisionFundingAccounts accountId={userId} />}
          <p className="text-sm">
            {signedInEmail
              ? gt("Signed in as {email}", { email: signedInEmail })
              : gt("Signed in as your Lecturn account")}
          </p>
          {error && <p role="alert">{error}</p>}
          {!status && !error && (
            <p role="status">
              <T>Checking subscription…</T>
            </p>
          )}
          {status && (
            <section className="space-y-5 rounded-xl border border-primary/20 bg-primary/5 p-5">
              <p className="flex items-center gap-2 font-medium">
                <CreditCardIcon aria-hidden="true" className="size-4 text-primary" />
                {resolveMessage(BILLING_STATE_LABELS[status.state])}
              </p>
              {status.state !== "disabled" && (
                <p className="text-sm" role="status">
                  {status.accessReason === "suspended"
                    ? gt("Managed access is suspended while a payment issue is reviewed.")
                    : status.accessReason === "grant" || status.accessReason === "paid_and_grant"
                      ? gt("Complimentary Connect access is active.")
                      : status.hasAccess
                        ? gt("Managed Connect access is active.")
                        : gt("Managed Connect access is not active.")}
                  {status.accessUntil && status.hasAccess && (
                    <>
                      {" "}
                      {gt("Available through {date}.", {
                        date: new Date(status.accessUntil).toLocaleDateString(),
                      })}
                    </>
                  )}
                </p>
              )}
              {status.state !== "disabled" && status.state !== "unavailable" && (
                <>
                  <p className="text-sm">
                    {gt("Managed environments: {used} / {limit}", {
                      used: status.quota.used,
                      limit: status.quota.limit,
                    })}
                  </p>
                  {status.currentPeriodEnd && (
                    <p className="text-sm">
                      {gt("Current term ends {date}.", {
                        date: new Date(status.currentPeriodEnd).toLocaleDateString(),
                      })}
                    </p>
                  )}
                  {(status.cancelAt || status.cancelAtPeriodEnd) && (
                    <p className="text-sm">
                      {status.cancelAt
                        ? gt("Cancellation is scheduled for {date}.", {
                            date: new Date(status.cancelAt).toLocaleDateString(),
                          })
                        : gt("Cancellation is scheduled at the end of this term.")}
                    </p>
                  )}
                  {status.state === "trialing" && status.trialEnd && (
                    <p className="text-sm">
                      {gt("Trial ends {date}.", {
                        date: new Date(status.trialEnd).toLocaleDateString(),
                      })}
                    </p>
                  )}
                </>
              )}
              {hosted &&
                status.state === "free" &&
                !status.hasAccess &&
                !status.checkoutEnabled && (
                  <p className="text-sm text-muted-foreground">
                    <T>
                      Checkout is temporarily unavailable. Managed Connect requires an active
                      subscription, trial, or complimentary access. Refresh your status to try
                      again.
                    </T>
                  </p>
                )}
              {hosted && status.checkoutEnabled && (
                <>
                  <p className="text-sm">
                    <T>
                      Connect includes three managed environments, push notifications and Live
                      Activities.
                    </T>
                  </p>
                  {status.trialEligible && (
                    <p className="text-sm">
                      <T>
                        14-day trial. A card is required; your selected subscription renews
                        automatically after the trial. Cancel before the trial ends to avoid a
                        charge.
                      </T>
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Available in the United States. Prices are in USD; applicable taxes are
                      calculated at Checkout.
                    </T>
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Button
                      disabled={pending}
                      onClick={() => void run(() => client.checkout("month"))}
                    >
                      <T>Continue with $10/month</T>
                    </Button>
                    <Button
                      variant="outline"
                      disabled={pending}
                      onClick={() => void run(() => client.checkout("year"))}
                    >
                      <T>Continue with $100/year</T>
                    </Button>
                  </div>
                </>
              )}
              {hosted && status.portalEnabled && (
                <Button disabled={pending} onClick={() => void run(client.portal)}>
                  <T>Manage payment and cancellation</T>
                </Button>
              )}
            </section>
          )}
          <div className="flex gap-3">
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => void run(() => statusLoader.current?.refresh() ?? Promise.resolve())}
            >
              <T>Refresh status</T>
            </Button>
            <Button variant="ghost" onClick={requestSignOut}>
              <T>Sign out</T>
            </Button>
            {canSignOutAll ? (
              <Button variant="ghost" onClick={requestSignOutAll}>
                <T>Sign out of all accounts</T>
              </Button>
            ) : null}
          </div>
          {!hosted && (
            <div className="space-y-3">
              <a
                className="inline-flex rounded-lg border border-primary/30 bg-primary/10 px-4 py-2 text-sm font-medium text-foreground"
                href={new URL("/account/billing", configuredHostedAppUrl()).href}
                target="_blank"
                rel="noopener noreferrer"
              >
                <T>Manage billing in browser</T>
              </a>
              <p className="text-sm text-muted-foreground">
                <T>
                  Use the same Lecturn account in your browser. Your subscription status refreshes
                  when you return.
                </T>
              </p>
            </div>
          )}
          <p className="text-sm text-muted-foreground">
            <T>
              If you just completed Checkout, refresh status while confirmation arrives. Returning
              from Checkout alone does not activate access.
            </T>
          </p>
        </>
      )}
      <details className="border-t pt-4 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">
          <T>Subscription terms</T>
        </summary>
        <div className="mt-3 space-y-3">
          <p>
            <T>
              Subscriptions renew automatically. Cancel in the payment portal to stop the next
              renewal; access continues through the current paid or trial term.
            </T>
          </p>
          <p>
            <T>
              A failed renewal after a paid term has a three-day grace period. A trial does not
              receive extra grace after its first payment fails.
            </T>
          </p>
          <p>
            <T>
              For refunds or billing help, contact{" "}
              <a className="underline" href="mailto:accounts@cloudgatherer.net">
                accounts@cloudgatherer.net
              </a>
              . A full refund of the current term ends that term’s access. Partial refunds and
              refunds for earlier terms do not end a newer paid term. Disputed payments may suspend
              the affected term while reviewed.
            </T>
          </p>
          <p>
            <T>
              Existing users receive a 30-day transition without automatic enrollment or charges.
              Local, direct, SSH and Tailscale connections remain free.
            </T>
          </p>
          <p>
            <T>
              <a
                className="underline"
                href={new URL("/terms-of-service/", configuredHostedAppUrl()).href}
                target="_blank"
                rel="noreferrer"
              >
                Service terms
              </a>{" "}
              and{" "}
              <a
                className="underline"
                href={new URL("/privacy-policy/", configuredHostedAppUrl()).href}
                target="_blank"
                rel="noreferrer"
              >
                privacy notice
              </a>
            </T>
          </p>
        </div>
      </details>
      {!embedded && hosted && (
        <a href="/" className="text-sm underline">
          <T>Back to Lecturn</T>
        </a>
      )}
    </section>
  );
}
