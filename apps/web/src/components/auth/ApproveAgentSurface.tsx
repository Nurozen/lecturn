import { useAuth, useClerk } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@lecturn/client-runtime/relay";
import {
  type ConnectMcpApprovalCall,
  ConnectMcpApprovalUnavailableError,
} from "@lecturn/client-runtime/state/connectMcpApproval";
import {
  type AuthMcpApprovalDetails,
  type AuthMcpAuthorizationRequest,
  EnvironmentId,
} from "@lecturn/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { msg, T, useGT, Var } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { m } from "../../i18n/messages";

import {
  accountByEnvironmentIdAtom,
  connectAccountProfilesAtom,
} from "../../cloud/connectAccounts";
import { openConnectSignIn } from "../../cloud/connectAuthCompatibility";
import { isElectron } from "../../env";
import { runConnectMcpApproval } from "../../state/connectMcpApproval";
import { resolveClerkSignInProps } from "../clerk/authRedirect";
import { retryClerkLoad, useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import {
  useConnectAccountPicker,
  useKnownAccountsToChooseFrom,
} from "../clerk/ConnectAccountPicker";
import { useConnectSignIn } from "../clerk/useConnectSignIn";
import { useConnectSignOut } from "../clerk/useConnectSignOut";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { StandalonePageHeader } from "../ui/standalone-page";
import {
  approvalIsOn,
  approveAgentStep,
  codePageLink,
  pageIsFramed,
} from "./ApproveAgentSurface.logic";
import { AuthSurfaceShell } from "./AuthSurfaceShell";
import {
  type McpApprovalAnswer,
  type McpApprovalTransport,
  McpConsent,
  readAuthorizationRequest,
} from "./ConnectAgentSurface";

const isUnavailable = Schema.is(ConnectMcpApprovalUnavailableError);

/** An environment whose address Lecturn Connect gave this account, never the page's own query. */
interface CheckedEnvironment {
  readonly url: string;
  readonly label: string;
}

function readEnvironmentId(): EnvironmentId | null {
  const value = new URL(window.location.href).searchParams.get("environment");
  return value ? EnvironmentId.make(value) : null;
}

/** Sends each call with the chosen account's Lecturn Connect session and remembers where the environment is. */
function connectTransport(
  environmentId: EnvironmentId,
  accountId: string,
  onEnvironment: (environment: CheckedEnvironment) => void,
): McpApprovalTransport {
  const send = async (
    call: ConnectMcpApprovalCall,
  ): Promise<McpApprovalAnswer<AuthMcpApprovalDetails>> => {
    const result = await runConnectMcpApproval(environmentId, accountId, call);
    if (Result.isFailure(result)) {
      return {
        kind: "error",
        message: isUnavailable(result.failure)
          ? result.failure.message
          : m(msg("Could not reach this environment. Try again.")),
      };
    }
    onEnvironment({
      url: result.success.environmentUrl,
      label: result.success.environmentLabel,
    });
    const { answer } = result.success;
    switch (answer.kind) {
      case "details":
        return { kind: "ok", value: answer.details };
      case "redirect":
        return { kind: "redirect", url: answer.url };
      case "refused":
        return { kind: "error", message: answer.message };
    }
  };
  return {
    load: (authorization) => send({ kind: "approval", payload: authorization }),
    decide: (authorization, decision) =>
      send({ kind: "decision", payload: { authorization, decision } }),
  };
}

/**
 * The consent screen for an agent sign-in on a Lecturn Connect environment: the owner signs in to
 * Lecturn Connect here and approves with that session, so no sign-in code is needed.
 */
export function ApproveAgentSurface() {
  const gt = useGT();
  // Off, nothing below mounts, so no link can load a request, open sign-in or send a decision.
  if (!approvalIsOn()) {
    return (
      <Message
        title={gt("Approval is not available here")}
        description={gt(
          "Lecturn Connect cannot approve agent sign-ins right now. Go back to the page on your environment that sent you here and use a sign-in code.",
        )}
      />
    );
  }
  return <HostedApproval />;
}

function HostedApproval() {
  const gt = useGT();
  const [environmentId] = useState(readEnvironmentId);
  const [authorization] = useState(readAuthorizationRequest);
  // Another site could frame this page and steer a click onto Approve.
  const [framed] = useState(pageIsFramed);
  const [environment, setEnvironment] = useState<CheckedEnvironment | null>(null);
  const [picked, setPicked] = useState<{ readonly accountId: string } | "ask" | null>(null);
  const clerk = useClerk();
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const session = useAtomValue(managedRelaySessionAtom);
  const known = useKnownAccountsToChooseFrom();
  const owners = useAtomValue(accountByEnvironmentIdAtom);
  const profiles = useAtomValue(connectAccountProfilesAtom);
  const account = useConnectAccountPicker("agent-approval", { label: gt("Approve as") });
  const { gate, addAccount } = useConnectSignIn();
  const { requestSignOut, signOutDialog } = useConnectSignOut(window.location.href);
  const signInOpened = useRef(false);
  const step = approveAgentStep({
    isLoaded,
    isSignedIn: Boolean(isSignedIn),
    sessionReady: session !== null,
    knownAccountIds: known.accountIds,
    needsSignIn: known.needsSignIn,
    knownAccountsSynced: known.synced,
    ownerAccountId: environmentId === null ? null : (owners.get(environmentId) ?? null),
    picked,
  });
  const stepTag = step._tag;

  const openSignIn = () =>
    openConnectSignIn(clerk, resolveClerkSignInProps(window.location.href, isElectron));
  const openSignInOnLoad = useEffectEvent(openSignIn);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- opens Clerk sign-in once Clerk has loaded and nobody is signed in
  useEffect(() => {
    if (stepTag !== "sign-in" || signInOpened.current || framed || environmentId === null) return;
    signInOpened.current = true;
    openSignInOnLoad();
  }, [environmentId, framed, stepTag]);

  if (environmentId === null) {
    return (
      <Message
        title={gt("This sign-in link is incomplete")}
        description={gt("Close this page and start the sign-in again from your agent.")}
      />
    );
  }

  if (framed) {
    return (
      <Message
        title={gt("Open this page in its own window")}
        description={gt("For your safety, agent sign-ins cannot be approved inside another site.")}
      />
    );
  }

  const codeWay = <CodePageWay environment={environment} />;

  if (loadFailed) {
    return (
      <Message
        title={gt("Could not load sign-in")}
        description={gt(
          "Lecturn Connect sign-in did not load. Check your connection, then try again.",
        )}
      >
        <div className="mt-6">
          <Button type="button" onClick={retryClerkLoad}>
            <T>Retry sign-in</T>
          </Button>
        </div>
        {codeWay}
      </Message>
    );
  }

  if (step._tag === "wait") {
    return (
      <Message
        title={gt("Connecting to Lecturn Connect")}
        description={gt("One moment while your account loads.")}
      >
        <Spinner className="mt-6" size="lg" tone="muted" />
        {codeWay}
      </Message>
    );
  }

  if (step._tag === "sign-in") {
    return (
      <Message
        title={gt("Sign in to approve")}
        description={gt(
          "Sign in to Lecturn Connect with the account this environment is linked to.",
        )}
      >
        <div className="mt-6">
          <Button type="button" onClick={openSignIn}>
            <T>Sign in</T>
          </Button>
        </div>
        {codeWay}
      </Message>
    );
  }

  if (step._tag === "choose") {
    return (
      <Message
        title={gt("Choose an account")}
        description={gt("Choose the Lecturn Connect account this environment is linked to.")}
      >
        <div className="mt-6 space-y-4">
          {account.picker}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={account.accountId == null}
              onClick={() => {
                if (account.accountId != null) setPicked({ accountId: account.accountId });
              }}
            >
              {account.email ? gt("Continue as {email}", { email: account.email }) : gt("Continue")}
            </Button>
            {gate.available ? (
              <Button type="button" variant="outline" onClick={addAccount}>
                <T>Add account</T>
              </Button>
            ) : null}
          </div>
        </div>
        {codeWay}
      </Message>
    );
  }

  const switchAccount = () => {
    if (known.accountIds.length > 1) return setPicked("ask");
    // Clerk can hold one account in some setups; there, that account has to leave first.
    if (gate.available) return addAccount();
    requestSignOut();
  };
  return (
    <>
      <AccountConsent
        // Each account asks for the request again; nothing read as another account is kept.
        key={step.accountId}
        environmentId={environmentId}
        accountId={step.accountId}
        authorization={authorization}
        environment={environment}
        onEnvironment={setEnvironment}
        footer={
          <>
            <p className="mt-6 text-xs text-muted-foreground">
              <T>
                Signed in to Lecturn Connect as{" "}
                <span className="font-medium break-words text-foreground">
                  <Var>{profiles.get(step.accountId)?.email ?? gt("your account")}</Var>
                </span>
                .
              </T>{" "}
              <Button size="sm" variant="link" onClick={switchAccount} type="button">
                <T>Use another account</T>
              </Button>
            </p>
            {codeWay}
          </>
        }
      />
      {signOutDialog}
    </>
  );
}

function AccountConsent({
  environmentId,
  accountId,
  authorization,
  environment,
  onEnvironment,
  footer,
}: {
  readonly environmentId: EnvironmentId;
  readonly accountId: string;
  readonly authorization: AuthMcpAuthorizationRequest;
  readonly environment: CheckedEnvironment | null;
  readonly onEnvironment: (environment: CheckedEnvironment) => void;
  readonly footer: ReactNode;
}) {
  const [transport] = useState(() => connectTransport(environmentId, accountId, onEnvironment));
  return (
    <McpConsent
      authorization={authorization}
      transport={transport}
      environmentLabel={environment?.label}
      footer={footer}
      hosted
    />
  );
}

/**
 * The way back to the environment's own page, where a sign-in code works without Lecturn Connect.
 * It is a link only when Lecturn Connect gave the address: this page's query can name any site.
 */
function CodePageWay({ environment }: { readonly environment: CheckedEnvironment | null }) {
  if (environment === null) {
    return (
      <p className="mt-4 text-xs text-muted-foreground">
        <T>
          To use a sign-in code instead, go back to the page on your environment that sent you here.
        </T>
      </p>
    );
  }
  return (
    <div className="mt-2">
      <Button
        size="sm"
        variant="link"
        render={<a href={codePageLink(environment.url, window.location.search)} />}
      >
        <T>Use a sign-in code instead</T>
      </Button>
    </div>
  );
}

function Message({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <AuthSurfaceShell>
      <StandalonePageHeader context={gt("Agent sign-in")} title={title} description={description} />
      {children}
    </AuthSurfaceShell>
  );
}
