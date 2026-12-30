import { useAtomValue } from "@effect/atom-react";
import { accountOwnerTarget } from "@lecturn/client-runtime/connection";
import { AuthAccessWriteScope, type AuthPairingLink, type EnvironmentId } from "@lecturn/contracts";
import { useEffect, useEffectEvent, useRef } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { environmentCatalog } from "../../connection/catalog";
import { authEnvironment } from "../../state/auth";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { connectAccountsReadyAtom } from "../cloud/knownAccounts";
import { useAccountSections } from "../home/useAccountSections";
import {
  type ConnectDeviceApprovalPrompt,
  connectDeviceApprovalPrompts,
  createApprovalPromptQueue,
} from "./connectDeviceApproval";
import { msg } from "gt-react-native";

/** Asks to approve Lecturn Connect devices waiting on hosts that require it and this phone manages. */
export function ConnectDeviceApprovalCoordinator() {
  const { environments } = useEnvironments();
  const requiring = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.settings.requireConnectDeviceApproval === true,
  );
  const managed = useEnvironmentsWithScope(requiring, AuthAccessWriteScope);
  return (
    <>
      {requiring
        .filter((environment) => managed.has(environment.environmentId))
        .map((environment) => (
          <EnvironmentApprovalWatcher
            key={environment.environmentId}
            environmentId={environment.environmentId}
            environmentLabel={environment.label}
          />
        ))}
    </>
  );
}

/** "gone": the request expired or was answered elsewhere before this answer arrived. */
type ApprovalAnswer = "done" | "failed" | "gone";

interface QueuedApprovalPrompt extends ConnectDeviceApprovalPrompt {
  readonly environmentId: EnvironmentId;
  readonly approve: () => Promise<ApprovalAnswer>;
  readonly deny: () => Promise<ApprovalAnswer>;
}

const watchedEnvironments = new Set<EnvironmentId>();

// One queue for every host: a second Android alert would replace an unanswered first one.
const approvalPrompts = createApprovalPromptQueue<QueuedApprovalPrompt>((prompt, answer) => {
  const respond = (action: () => Promise<ApprovalAnswer>, failure: string) => () =>
    void action().then((outcome) => {
      // A host that went away or lost access cannot be retried; let the next prompt show.
      if (outcome === "done" || !watchedEnvironments.has(prompt.environmentId)) {
        return answer("done");
      }
      if (outcome === "gone") {
        return Dialog.alert(
          m(msg("Request no longer waiting")),
          m(msg("It expired or was answered elsewhere.")),
          [{ text: m(msg("OK")), onPress: () => answer("done") }],
          { onDismiss: () => answer("done") },
        );
      }
      const retryIfWatched = () =>
        answer(watchedEnvironments.has(prompt.environmentId) ? "retry" : "done");
      Dialog.alert(
        failure,
        m(msg("The request is still waiting. Try again.")),
        [{ text: m(msg("OK")), onPress: retryIfWatched }],
        // Another dialog took the screen; offer the request again on the next update.
        { onDismiss: () => answer("later") },
      );
    });
  Dialog.alert(
    prompt.title,
    prompt.message,
    [
      {
        text: m(msg("Deny")),
        onPress: respond(prompt.deny, m(msg("Could not deny the device"))),
      },
      {
        text: m(msg("Approve")),
        onPress: respond(prompt.approve, m(msg("Could not approve the device"))),
      },
    ],
    // Another dialog took the screen; offer the request again on the next update.
    { cancelable: false, onDismiss: () => answer("later") },
  );
});

// Offline, the accounts may never load. A request must still be shown before it expires.
const ACCOUNT_WAIT_MS = 5_000;

/** The host's account to name in a prompt, and whether it is still unknown because accounts load. */
function useHostAccount(environmentId: EnvironmentId) {
  const accountsReady = useAtomValue(connectAccountsReadyAtom);
  const entry = useAtomValue(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  const sections = useAccountSections();
  const accountId = sections?.owners.get(environmentId);
  const account = sections?.accounts.find((candidate) => candidate.accountId === accountId);
  return {
    accountEmail: account?.email || null,
    accountPending:
      !accountsReady &&
      entry !== undefined &&
      accountOwnerTarget(entry)._tag === "RelayConnectionTarget",
  };
}

function EnvironmentApprovalWatcher(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const access = useEnvironmentQuery(
    authEnvironment.accessChanges({ environmentId: props.environmentId, input: null }),
  );
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const pairingLinks =
    access.data?.type === "snapshot" ? access.data.payload.pairingLinks : undefined;

  const { accountEmail, accountPending } = useHostAccount(props.environmentId);

  const offerPrompts = useEffectEvent(
    (links: ReadonlyArray<AuthPairingLink>, email: string | null) => {
      const prompts = connectDeviceApprovalPrompts({
        environmentLabel: props.environmentLabel,
        accountEmail: email,
        pairingLinks: links,
      });
      approvalPrompts.offer(
        prompts.map((prompt) => ({
          ...prompt,
          environmentId: props.environmentId,
          approve: () =>
            approve({
              environmentId: props.environmentId,
              input: { pairingLinkId: prompt.pairingLinkId },
            }).then((result) =>
              result._tag !== "Success" ? "failed" : result.value.approved ? "done" : "gone",
            ),
          deny: () =>
            deny({ environmentId: props.environmentId, input: { id: prompt.pairingLinkId } }).then(
              (result) =>
                result._tag !== "Success" ? "failed" : result.value.revoked ? "done" : "gone",
            ),
        })),
      );
    },
  );
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- registers this host with the module-level prompt queue and drops its prompts when it goes away
  useEffect(() => {
    const environmentId = props.environmentId;
    watchedEnvironments.add(environmentId);
    return () => {
      watchedEnvironments.delete(environmentId);
      approvalPrompts.drop((prompt) => prompt.environmentId === environmentId);
    };
  }, [props.environmentId]);
  // When the first waiting request stops waiting for the accounts; a new snapshot keeps it.
  const accountWaitEndsAt = useRef<number | null>(null);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- a new request on the access stream opens a native alert, once its account is known or the wait ends
  useEffect(() => {
    if (pairingLinks === undefined) return;
    const waiting = pairingLinks.some((link) => link.connectDeviceRequest !== undefined);
    if (!accountPending || !waiting) {
      accountWaitEndsAt.current = null;
      return offerPrompts(pairingLinks, accountEmail);
    }
    // The React Compiler cannot compile `??=` yet.
    const endsAt = accountWaitEndsAt.current ?? performance.now() + ACCOUNT_WAIT_MS;
    accountWaitEndsAt.current = endsAt;
    const timer = setTimeout(
      () => offerPrompts(pairingLinks, accountEmail),
      Math.max(0, endsAt - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [pairingLinks, accountEmail, accountPending]);

  return null;
}
