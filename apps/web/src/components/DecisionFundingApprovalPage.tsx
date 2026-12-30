import { msg, T, useGT, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { UserButton, useAuth, useClerk, useUser } from "@clerk/react";
import type { ExtensionFeatureId, ExtensionFundingApprovalInfo } from "@lecturn/contracts";
import { CheckIcon, LaptopIcon, PuzzleIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { decisionFundingApprovalClient } from "../cloud/decisionFundingApproval";
import { extensionFundingApprovalClient } from "../cloud/extensionsFundingApproval";
import { openConnectSignIn } from "../cloud/connectAuthCompatibility";
import { resolveClerkSignInProps } from "./clerk/authRedirect";
import { retryClerkLoad, useClerkLoadFailed } from "./clerk/clerkLoadFailure";
import { useConnectAccountPicker } from "./clerk/ConnectAccountPicker";
import { AuthSurfaceShell } from "./auth/AuthSurfaceShell";
import { Button } from "./ui/button";
import {
  decisionFundingDenial,
  EXTENSION_FEATURE_LABELS,
} from "./DecisionFundingApprovalPage.logic";

type ApprovalInfo = Pick<
  ExtensionFundingApprovalInfo,
  "environmentLabel" | "environmentId" | "expiresAt" | "eligible" | "state"
> & { readonly reason?: ExtensionFundingApprovalInfo["reason"] };
type ApprovalState = {
  readonly key: string;
  readonly info?: ApprovalInfo;
  readonly error?: string | undefined;
  readonly approving?: boolean;
};

/** Old approval links continue through the Decisions compatibility endpoints. */
export function DecisionFundingApprovalPage({ challengeId }: { readonly challengeId: string }) {
  return <ExtensionsFundingApprovalPage challengeId={challengeId} featureId="decisions" legacy />;
}

export function ExtensionsFundingApprovalPage({
  challengeId,
  featureId,
  legacy = false,
}: {
  readonly challengeId: string;
  readonly featureId: ExtensionFeatureId;
  readonly legacy?: boolean;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const { isLoaded, userId: activeAccountId } = useAuth();
  const account = useConnectAccountPicker("funding-approval", { label: gt("Membership account") });
  const userId = account.accountId === undefined ? activeAccountId : account.accountId;
  const { user } = useUser();
  const clerk = useClerk();
  const loadFailed = useClerkLoadFailed();
  const featureName = resolveMessage(EXTENSION_FEATURE_LABELS[featureId]);
  const [revision, setRevision] = useState(0);
  const key = `${userId ?? ""}:${featureId}:${challengeId}:${legacy}:${revision}`;
  const currentKey = useRef(key);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- publishes the committed request key to a ref that async loads and actions check before applying results
  useLayoutEffect(() => {
    currentKey.current = key;
  }, [key]);
  const [state, setState] = useState<ApprovalState>({ key });
  const visible = state.key === key ? state : { key };
  const info = visible.info;
  const denial = decisionFundingDenial(info?.reason, featureName, resolveMessage);
  const terminal = info && ["expired", "revoked", "canceled"].includes(info.state);
  const approved = info?.state === "approved-awaiting-host";
  const linked = info?.state === "linked";
  const refresh = () => {
    setState({ key });
    setRevision((value) => value + 1);
  };
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- fetches the funding approval request and aborts the fetch on cleanup
  useEffect(() => {
    if (!userId || !challengeId) return;
    const controller = new AbortController();
    const load = async (): Promise<ApprovalInfo> => {
      if (!legacy)
        return extensionFundingApprovalClient(featureId).info(
          userId,
          challengeId,
          controller.signal,
        );
      const result = await decisionFundingApprovalClient().info(
        userId,
        challengeId,
        controller.signal,
      );
      return { ...result, state: result.approved ? "approved-awaiting-host" : "awaiting-approval" };
    };
    void load().then(
      (result) => {
        if (!controller.signal.aborted && currentKey.current === key)
          setState({ key, info: result });
      },
      (error: unknown) => {
        if (!controller.signal.aborted && currentKey.current === key)
          setState({
            key,
            error: error instanceof Error ? error.message : m(msg("Could not load this request.")),
          });
      },
    );
    return () => controller.abort();
  }, [userId, challengeId, featureId, legacy, key]);
  const approve = async () => {
    if (!userId || !info?.eligible || info.state !== "awaiting-approval" || visible.approving)
      return;
    setState({ ...visible, approving: true, error: undefined });
    try {
      if (legacy) await decisionFundingApprovalClient().approve(userId, challengeId);
      else await extensionFundingApprovalClient(featureId).approve(userId, challengeId);
      if (currentKey.current === key)
        setState({ key, info: { ...info, state: "approved-awaiting-host" } });
    } catch (error) {
      if (currentKey.current === key)
        setState({
          key,
          info,
          error: error instanceof Error ? error.message : gt("Could not approve this request."),
        });
    }
  };
  return (
    <AuthSurfaceShell compact>
      <div className="mb-5 flex items-center gap-2 text-xs font-medium text-primary">
        <PuzzleIcon className="size-3.5" aria-hidden /> <T>Lecturn Extensions</T>
        <span className="ml-auto rounded-full border border-border px-2 py-0.5 text-muted-foreground">
          {featureName}
        </span>
      </div>
      <h1 className="break-words text-xl font-semibold tracking-tight">
        {linked
          ? gt("Host connected")
          : approved
            ? gt("Membership approved")
            : info?.environmentLabel
              ? gt("Enable {featureName} on {environment}", {
                  featureName,
                  environment: info.environmentLabel,
                })
              : gt("Enable {featureName}", { featureName })}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        {linked
          ? gt("{featureName} can now use your membership on this host.", { featureName })
          : approved
            ? gt("One last step: your host needs to finish linking.")
            : gt("Choose the membership that will fund this host’s usage.")}
      </p>
      {!challengeId ? (
        <p className="mt-5 text-sm" role="alert">
          <T>This link is incomplete. Start a new request in Lecturn.</T>
        </p>
      ) : loadFailed ? (
        <Button className="mt-5 w-full" onClick={retryClerkLoad}>
          <T>Retry sign-in</T>
        </Button>
      ) : !isLoaded ? (
        <p className="mt-5 text-sm" role="status">
          <T>Loading your account…</T>
        </p>
      ) : !userId ? (
        <div className="mt-5 space-y-4">
          {account.picker}
          <p className="text-sm text-muted-foreground">
            {gt("Sign in with the membership you want to use for {featureName}.", { featureName })}
          </p>
          <Button
            className="w-full"
            onClick={() =>
              openConnectSignIn(clerk, resolveClerkSignInProps(window.location.href, false))
            }
          >
            <T>Sign in</T>
          </Button>
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          {account.picker}
          <div className="overflow-hidden rounded-xl border border-border/80 bg-background/40">
            <div className="flex items-center gap-3 p-3.5">
              {userId === activeAccountId ? <UserButton /> : null}
              <div className="min-w-0">
                <p className="text-2xs text-muted-foreground">
                  <T>Membership account</T>
                </p>
                <p className="break-all text-sm font-medium">
                  {account.email ??
                    (userId === activeAccountId
                      ? (user?.primaryEmailAddress?.emailAddress ?? user?.fullName)
                      : null) ??
                    gt("Selected membership account")}
                </p>
              </div>
            </div>
            {info ? (
              <div className="flex items-start gap-3 border-t border-border/70 p-3.5">
                <LaptopIcon className="mt-1 size-5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0">
                  <p className="text-2xs text-muted-foreground">
                    <T>Lecturn host</T>
                  </p>
                  <p className="break-words text-sm font-medium">
                    {info.environmentLabel || gt("This Lecturn host")}
                  </p>
                  <details className="mt-1 text-2xs text-muted-foreground">
                    <summary className="cursor-pointer">
                      <T>Host details</T>
                    </summary>
                    <p className="mt-1 break-all">{info.environmentId}</p>
                    <p className="mt-1">
                      {gt("Request expires {time}.", {
                        time: new Date(info.expiresAt).toLocaleString(),
                      })}
                    </p>
                  </details>
                </div>
              </div>
            ) : null}
          </div>
          {linked || approved ? (
            <div className="space-y-3">
              <div
                className="flex gap-2 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm"
                role="status"
              >
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <p>
                  {linked
                    ? gt("Connected. Return to Lecturn to use {featureName}.", { featureName })
                    : gt(
                        "Approved. Return to Lecturn to finish connecting. Approval alone does not mean the host is linked.",
                      )}
                </p>
              </div>
              {!legacy && approved ? (
                <Button variant="outline" className="w-full" onClick={refresh}>
                  <T>Check connection</T>
                </Button>
              ) : null}
            </div>
          ) : terminal ? (
            <p className="rounded-lg border p-3 text-sm" role="status">
              {info.state === "expired"
                ? gt("This request is expired. Start a new request in Lecturn.")
                : info.state === "revoked"
                  ? gt("This request is revoked. Start a new request in Lecturn.")
                  : gt("This request is canceled. Start a new request in Lecturn.")}
            </p>
          ) : info ? (
            <>
              <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
                <p>
                  <T>
                    <span className="font-medium text-foreground">One shared allowance.</span>{" "}
                    Decisions, Contextual, and Room routing with Jev draw from the same monthly
                    Extensions token pool. Usage is tracked by feature.
                  </T>
                </p>
                <p>
                  {featureId === "contextual"
                    ? gt(
                        "Selected conversation excerpts and decision evidence are sent to Lecturn’s evaluation service to assess relevance and conflicts.",
                      )
                    : featureId === "squires"
                      ? gt(
                          "Each new room post, with the room’s Squire names, briefs, scopes, and recent activity, is sent to Lecturn’s evaluation service to choose who replies. Without funding, rooms route by mentions and rules.",
                        )
                      : gt(
                          "Chat excerpts are sent to Lecturn’s evaluation service to find decisions. Your thread’s signed-in agent writes the notes.",
                        )}
                </p>
                <p className="text-xs">
                  {gt(
                    "People who can operate this host can use the allowance for {featureName}. This approval covers {featureName} only. Revoke access in Account settings → Membership. This uses your included allowance; it does not purchase a subscription.",
                    { featureName },
                  )}
                </p>
              </div>
              {info.eligible ? (
                <Button
                  className="w-full"
                  disabled={visible.approving}
                  onClick={() => void approve()}
                >
                  {visible.approving
                    ? gt("Approving…")
                    : gt("Allow {featureName}", { featureName })}
                </Button>
              ) : (
                <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
                  <p className="text-sm" role="status">
                    {denial.message}
                  </p>
                  {denial.manageMembership ? (
                    <a
                      className="inline-block text-sm text-primary underline underline-offset-4"
                      href="/account/billing"
                    >
                      <T>Manage membership</T>
                    </a>
                  ) : null}
                  <Button variant="outline" className="w-full" onClick={refresh}>
                    <T>Reload request</T>
                  </Button>
                </div>
              )}
            </>
          ) : !visible.error ? (
            <p className="text-sm" role="status">
              <T>Loading request…</T>
            </p>
          ) : null}
          {visible.error ? (
            <div className="space-y-3">
              <p className="text-sm text-destructive" role="alert">
                {visible.error}
              </p>
              <Button variant="outline" className="w-full" onClick={refresh}>
                <T>Reload request</T>
              </Button>
            </div>
          ) : null}
        </div>
      )}
      <a
        className="mt-5 block text-center text-xs text-muted-foreground underline underline-offset-4"
        href="/"
      >
        <T>Back to Lecturn</T>
      </a>
    </AuthSurfaceShell>
  );
}
