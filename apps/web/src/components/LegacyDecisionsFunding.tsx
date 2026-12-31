import { msg, T, useGT, useMessages } from "gt-react";
import { linkRemoteDecisionEnvironment } from "../cloud/linkEnvironmentAtoms";
import { readToken } from "../cloud/accountTokens";
import { readEnvironmentCanConfigureRelay, readPreparedConnection } from "../state/session";
import { useServerConfigs } from "../state/entities";
import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { useState } from "react";
import { useUser } from "@clerk/react";
import {
  AuthRelayWriteScope,
  type DecisionFundingChallengeResult,
  type DecisionFundingState,
  type EnvironmentId,
} from "@lecturn/contracts";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import { useCloudLinkController } from "../cloud/useCloudLinkController";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentSessionState } from "../state/session";
import { useEnvironmentQuery } from "../state/query";
import { threadDecisionEnvironment } from "../state/threadDecisions";
import { useAtomCommand } from "../state/use-atom-command";
import { isElectron } from "../env";
import { Button } from "./ui/button";

const FUNDING_STATE_LABELS: Record<DecisionFundingState, string> = {
  unfunded: msg("unfunded", { $context: "membership funding state" }),
  pending: msg("pending", { $context: "membership funding state" }),
  active: msg("active", { $context: "membership funding state" }),
  revoked: msg("revoked", { $context: "membership funding state" }),
  unavailable: msg("unavailable", { $context: "membership funding state" }),
};

/** Host authority requests a challenge; the browser payer independently approves it. */
type FundingProps = { environmentId: EnvironmentId; onChange: () => void };
export function LegacyDecisionsFunding(props: FundingProps) {
  return resolveCloudPublicConfig().clerkPublishableKey ? (
    <ConfiguredDecisionsFunding {...props} />
  ) : (
    <FundingControls {...props} />
  );
}
function ConfiguredDecisionsFunding(props: FundingProps) {
  const gt = useGT();
  const primaryId = usePrimaryEnvironmentId();
  const controller = useCloudLinkController(primaryId);
  const { user } = useUser();
  const remoteLink = useAtomCommand(linkRemoteDecisionEnvironment, { reportFailure: false });
  const configs = useServerConfigs();
  return (
    <FundingControls
      {...props}
      accountLabel={user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.id}
      linkError={controller.operationError}
      ensureLink={async () => {
        if (primaryId === props.environmentId)
          return (
            controller.linked ||
            (await controller.reconcileCloudState({
              managedTunnel: false,
              publish: false,
              decisions: true,
            }))
          );
        if (!user) return true;
        if (configs.get(props.environmentId)?.environment.capabilities.manualCloudLink !== true)
          throw new Error(
            gt("Update the selected remote environment to enable cloud registration from here."),
          );
        const prepared = readPreparedConnection(props.environmentId),
          relayUrl = resolveCloudPublicConfig().relayUrl;
        if (!prepared || !relayUrl)
          throw new Error(
            gt("Reconnect the selected remote environment before linking membership."),
          );
        const clerkToken = await readToken(user.id);
        if (!clerkToken) throw new Error(gt("Sign in here to register this remote environment."));
        const result = await remoteLink({
          environmentId: props.environmentId,
          prepared,
          clerkToken,
          relayUrl,
        });
        if (result._tag === "Failure") {
          // Only a new link needs the relay configuration permission. Without it the funding
          // request goes on, and a host that is not linked yet says so itself.
          if (!readEnvironmentCanConfigureRelay(props.environmentId)) return true;
          throw squashAtomCommandFailure(result);
        }
        return true;
      }}
    />
  );
}
function FundingControls({
  environmentId,
  onChange,
  accountLabel,
  linkError,
  ensureLink,
}: FundingProps & {
  accountLabel?: string | undefined;
  linkError?: string | null;
  ensureLink?: () => Promise<boolean>;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const funding = useEnvironmentQuery(
    threadDecisionEnvironment.fundingStatus({ environmentId, input: {} }),
  );
  const command = useAtomCommand(threadDecisionEnvironment.funding, { reportFailure: false });
  const primaryId = usePrimaryEnvironmentId();
  const session = useEnvironmentSessionState(environmentId);
  const canFund =
    (isElectron && primaryId === environmentId) ||
    (session.data?.authenticated === true &&
      session.data.scopes?.includes(AuthRelayWriteScope) === true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [challenge, setChallenge] = useState<DecisionFundingChallengeResult | null>(null),
    [confirmRevoke, setConfirmRevoke] = useState(false);
  const state = funding.data;
  async function act(operation: "challenge" | "redeem" | "revoke") {
    if (!state) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      if (operation === "challenge" && ensureLink && !(await ensureLink())) {
        setError(
          gt(
            "Link this host to your signed-in Lecturn account before requesting funding. Check account settings if sign-in is needed.",
          ),
        );
        return;
      }
      if (operation === "redeem" && !challenge) return;
      const input =
        operation === "redeem"
          ? {
              operation,
              challengeId: challenge!.challengeId,
              expectedGeneration: challenge!.generation,
            }
          : { operation, expectedGeneration: state.generation };
      const result = await command({ environmentId, input });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      if (result.value.challenge) setChallenge(result.value.challenge);
      else if (operation !== "challenge") setChallenge(null);
      setConfirmRevoke(false);
      funding.refresh();
      onChange();
    };
    return await attempt()
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error
            ? cause.message
            : gt("Funding could not be updated. Refresh and try again."),
        );
      })
      .finally(() => {
        setBusy(false);
      });
  }
  return (
    <div
      className="space-y-2 rounded-lg border border-border/60 p-3"
      aria-label={gt("Decision funding")}
    >
      <h3 className="text-sm font-medium">
        <T>Detection allowance</T>
      </h3>
      <p className="text-xs text-muted-foreground">
        {state?.accountLabel
          ? gt("Funded by {accountLabel} · {state}", {
              accountLabel: state.accountLabel,
              state: resolveMessage(FUNDING_STATE_LABELS[state.state]),
            })
          : state
            ? gt("Funding: {state}", {
                state: resolveMessage(FUNDING_STATE_LABELS[state.state]),
              })
            : gt("Loading funding status…")}
      </p>
      {state?.allowance ? (
        <p className="text-xs">
          {gt(
            "{remaining} input tokens remaining · {used} used · {reserved} reserved. Resets {date}.",
            {
              remaining: state.allowance.remainingInputTokens.toLocaleString(),
              used: state.allowance.usedInputTokens.toLocaleString(),
              reserved: state.allowance.reservedInputTokens.toLocaleString(),
              date: new Date(state.allowance.windowEnd).toLocaleDateString(),
            },
          )}
        </p>
      ) : null}
      {state?.state === "active" && !state.eligible ? (
        <p className="text-xs">
          <T>
            This membership is not currently eligible for new analysis. Saved decisions remain
            available.
          </T>
        </p>
      ) : null}
      {state?.remoteRevocationPending ? (
        <p className="text-xs">
          <T>Local funding is revoked. Cloud revocation will be retried.</T>
        </p>
      ) : null}
      {!canFund ? (
        <p className="text-xs text-muted-foreground">
          <T>Funding changes require this host’s relay management permission.</T>
        </p>
      ) : (
        <>
          {accountLabel ? (
            <p className="text-xs">
              {gt(
                "Signed in here as {accountLabel}. The browser approval shows the account that will pay.",
                { accountLabel },
              )}
            </p>
          ) : (
            <p className="text-xs">
              <T>
                Approve the challenge in a browser signed in to the individual membership that will
                fund this host.
              </T>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !state}
              onClick={() => void act("challenge")}
            >
              {state?.state === "active" ? gt("Change funding account…") : gt("Link membership…")}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                funding.refresh();
                onChange();
              }}
            >
              <T>Refresh allowance</T>
            </Button>
            {state && (state.state === "active" || state.state === "pending") ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmRevoke(true)}
              >
                <T>Revoke funding…</T>
              </Button>
            ) : null}
          </div>
          {challenge ? (
            <div className="space-y-2 border-t border-border/50 pt-2">
              <p className="text-xs">
                {gt(
                  "Open the approval page, check the host and account, then return here. Expires {time}.",
                  { time: new Date(challenge.expiresAt).toLocaleTimeString() },
                )}
              </p>
              <a
                className="text-sm underline"
                href={challenge.approvalUrl}
                target="_blank"
                rel="noreferrer"
              >
                <T>Open funding approval</T>
              </a>
              <div>
                <Button size="xs" disabled={busy} onClick={() => void act("redeem")}>
                  <T>I approved, finish linking</T>
                </Button>
              </div>
            </div>
          ) : null}
          {confirmRevoke ? (
            <div className="space-y-2 border-t border-border/50 pt-2">
              <p className="text-xs">
                <T>
                  Stop this host using this membership’s detection allowance? Saved notes remain
                  available.
                </T>
              </p>
              <Button
                size="xs"
                variant="destructive"
                disabled={busy}
                onClick={() => void act("revoke")}
              >
                <T>Revoke funding</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmRevoke(false)}
              >
                <T>Keep funding</T>
              </Button>
            </div>
          ) : null}
        </>
      )}
      {(error ?? funding.error ?? linkError) ? (
        <p role="alert" className="text-xs text-destructive">
          {error ?? funding.error ?? linkError}
        </p>
      ) : null}
    </div>
  );
}
