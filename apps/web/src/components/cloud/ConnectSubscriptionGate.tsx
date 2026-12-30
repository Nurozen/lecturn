import { msg, T, useGT } from "gt-react";
import { m } from "~/i18n/messages";
import { useUser } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import { ExternalLinkIcon, RadioTowerIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { connectAccountProfilesAtom } from "../../cloud/connectAccounts";
import { useAccountEmailWhenSeveral } from "../../cloud/useAccountEmailWhenSeveral";
import { configuredHostedAppUrl } from "../../hostedPairing";
import { Button } from "../ui/button";

export function ConnectSubscriptionGate({
  accountId,
  onRefresh,
  preserveChoices = true,
}: {
  /** The account that needs access. Clerk's active account when left out. */
  readonly accountId?: string | null | undefined;
  readonly onRefresh: () => Promise<boolean>;
  readonly preserveChoices?: boolean;
}) {
  const gt = useGT();
  const titleId = useId();
  const { user } = useUser();
  const profiles = useAtomValue(connectAccountProfilesAtom);
  const chosen = accountId != null && accountId !== user?.id ? accountId : null;
  const namedAccount = useAccountEmailWhenSeveral(chosen ?? user?.id);
  const email = chosen ? profiles.get(chosen)?.email : user?.primaryEmailAddress?.emailAddress;
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const billingUrl = new URL("/account/billing", configuredHostedAppUrl()).href;

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- window focus listener that rechecks access after the user returns from billing
  useEffect(() => {
    const refresh = () => {
      setActionError(null);
      void onRefresh().catch(() =>
        setActionError(m(msg("Your access could not be checked. Refresh to try again."))),
      );
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [onRefresh]);

  return (
    <section
      className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4"
      aria-labelledby={titleId}
    >
      <h3 id={titleId} className="flex items-center gap-2 font-medium">
        <RadioTowerIcon className="size-4 text-primary" aria-hidden /> <T>Connect your devices</T>
      </h3>
      <p className="text-sm text-muted-foreground">
        {namedAccount
          ? gt("{account} needs Connect access before publishing.", { account: namedAccount })
          : gt("Your account needs Connect access before publishing.")}{" "}
        {preserveChoices
          ? gt("Your choices above are saved while you set up your plan.")
          : gt("After setting up your plan, enable the Connect features you want below.")}
      </p>
      <p className="text-lg font-semibold">
        <T>
          $10/month{" "}
          <span className="text-sm font-normal text-muted-foreground">or $100/year · USD</span>
        </T>
      </p>
      <p className="text-xs text-muted-foreground">
        <T>
          Three managed environments, push notifications, and Live Activities. Eligible accounts
          receive a 14-day trial with a card required. After the trial, your chosen plan renews
          automatically until canceled.
        </T>
      </p>
      <p className="text-xs">
        {email
          ? gt("Use {email} in your browser.", { email })
          : gt("Use the same Lecturn account in your browser.")}{" "}
        <T>You can choose or manage your plan there.</T>
      </p>
      <div className="flex flex-wrap gap-2">
        <a
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
          href={billingUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            if (!window.desktopBridge) return;
            event.preventDefault();
            setActionError(null);
            void window.desktopBridge
              .openExternal(billingUrl)
              .then((opened) => {
                if (!opened)
                  setActionError(gt("The browser could not be opened. Please try again."));
              })
              .catch(() =>
                setActionError(gt("The browser could not be opened. Please try again.")),
              );
          }}
        >
          <T>Choose or manage plan</T> <ExternalLinkIcon className="size-3.5" aria-hidden />
        </a>
        <Button
          variant="outline"
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true);
            setActionError(null);
            try {
              await onRefresh();
            } catch {
              setActionError(gt("Your access could not be checked. Refresh to try again."));
            }
            setRefreshing(false);
          }}
        >
          {refreshing ? gt("Checking…") : gt("Refresh access")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground" role="status">
        <T>
          After subscribing, return here and continue. Opening billing does not start a subscription
          or charge your card. Local and direct connections remain free.
        </T>
      </p>
      {actionError ? (
        <p className="text-xs text-destructive" role="alert">
          {actionError}
        </p>
      ) : null}
    </section>
  );
}
