import { useAuth, useClerk } from "@clerk/react";
import { readConnectAuthorizeRequest } from "@lecturn/shared/connectAuth";
import { msg, T, useGT, useMessages } from "gt-react";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { m as resolveNow } from "../../i18n/messages";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  buildConnectCliClerkAuthorizeUrl,
  connectCliSignInRedirectUrl,
  decideConnectCliAuthorizeStep,
  leaveForConnectCliAuthorize,
} from "../../cloud/connectCliAuth";
import { withActiveAccount } from "../../cloud/withActiveAccount";
import { openConnectSignIn } from "../../cloud/connectAuthCompatibility";
import { isElectron } from "../../env";
import { AuthSurfaceShell } from "../auth/AuthSurfaceShell";
import { StandalonePageHeader } from "../ui/standalone-page";
import { resolveClerkSignInProps } from "../clerk/authRedirect";
import { retryClerkLoad, useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import {
  useConnectAccountPicker,
  useKnownAccountsToChooseFrom,
} from "../clerk/ConnectAccountPicker";
import { Button } from "../ui/button";

const invalidLinkMessage = {
  context: msg("Authorization request"),
  title: msg("This connect link is incomplete"),
  description: msg(
    "The link is missing its authorization request. Re-run `lecturn connect` in your terminal and open the freshly printed URL.",
  ),
} as const;

export function ConnectCliAuthorizeSurface() {
  const [request] = useState(() => readConnectAuthorizeRequest(new URL(window.location.href)));
  const gt = useGT();
  const m = useMessages();
  const clerk = useClerk();
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const signInOpened = useRef(false);
  const redirecting = useRef(false);
  const known = useKnownAccountsToChooseFrom();
  const account = useConnectAccountPicker("cli-authorize", { label: gt("Authorize as") });
  const [confirmedAccountId, setConfirmedAccountId] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const step = decideConnectCliAuthorizeStep({
    isLoaded,
    isSignedIn: Boolean(isSignedIn),
    knownAccountIds: known.accountIds,
    knownAccountsSynced: known.synced,
    confirmedAccountId,
  });
  const stepTag = step._tag;
  const redirectAccountId = step._tag === "redirect" ? step.accountId : null;

  const openSignIn = () => {
    if (!request) {
      return;
    }
    openConnectSignIn(
      clerk,
      resolveClerkSignInProps(
        connectCliSignInRedirectUrl(request, window.location.href),
        isElectron,
      ),
    );
  };
  const openSignInOnLoad = useEffectEvent(openSignIn);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- opens Clerk sign-in or navigates the window to the authorize URL once Clerk has loaded
  useEffect(() => {
    if (!request || redirecting.current) {
      return;
    }
    if (stepTag === "sign-in") {
      if (!signInOpened.current) {
        signInOpened.current = true;
        openSignInOnLoad();
      }
      return;
    }
    if (stepTag !== "redirect") {
      return;
    }
    const authorizeUrl = buildConnectCliClerkAuthorizeUrl(request);
    if (!authorizeUrl) {
      return;
    }
    redirecting.current = true;
    // Clerk authorizes its active account, so the chosen one is made active first.
    void leaveForConnectCliAuthorize({
      accountId: redirectAccountId,
      asAccount: withActiveAccount,
      navigate: () => window.location.assign(authorizeUrl),
    }).catch((cause: unknown) => {
      redirecting.current = false;
      setConfirmedAccountId(null);
      setSwitchError(
        thrownErrorMessage(cause, resolveNow) ?? resolveNow(msg("Could not switch accounts.")),
      );
    });
  }, [redirectAccountId, request, stepTag]);

  if (!request) {
    return (
      <AuthSurfaceShell>
        <StandalonePageHeader
          context={m(invalidLinkMessage.context)}
          title={m(invalidLinkMessage.title)}
          description={m(invalidLinkMessage.description)}
        />
      </AuthSurfaceShell>
    );
  }

  return (
    <AuthSurfaceShell>
      <StandalonePageHeader
        context={gt("Browser authorization")}
        title={gt("Connecting your terminal")}
        description={
          stepTag === "choose"
            ? gt("Choose the Lecturn Connect account your terminal connects as.")
            : isSignedIn
              ? gt("Redirecting to authorize Lecturn Connect for your CLI…")
              : gt("Sign in to continue authorizing Lecturn Connect for your CLI.")
        }
      />
      {stepTag === "choose" ? (
        <div className="mt-6 space-y-4">
          {account.picker}
          {switchError ? (
            <p role="alert" className="text-sm text-destructive">
              {switchError}
            </p>
          ) : null}
          <Button
            type="button"
            disabled={account.accountId == null}
            onClick={() => {
              setSwitchError(null);
              setConfirmedAccountId(account.accountId ?? null);
            }}
          >
            {account.email ? gt("Continue as {email}", { email: account.email }) : gt("Continue")}
          </Button>
        </div>
      ) : null}
      {loadFailed ? (
        <div className="mt-6">
          <Button type="button" onClick={retryClerkLoad}>
            <T>Retry sign-in</T>
          </Button>
        </div>
      ) : isLoaded && !isSignedIn ? (
        <div className="mt-6">
          <Button type="button" onClick={openSignIn}>
            <T>Sign in</T>
          </Button>
        </div>
      ) : null}
    </AuthSurfaceShell>
  );
}
