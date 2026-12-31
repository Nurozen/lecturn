import type { AuthClientMetadata, AuthPairingLink } from "@lecturn/contracts";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

export interface ConnectDeviceApprovalPrompt {
  readonly pairingLinkId: string;
  readonly title: string;
  readonly message: string;
}

/** The device picks its own label, so the label never replaces the other details. */
export function describeConnectDevice(device: AuthClientMetadata | undefined): string {
  const details = [device?.label, device?.os, device?.browser, device?.ipAddress].filter(
    (value) => value !== undefined && value.length > 0,
  );
  return details.length > 0 ? [...new Set(details)].join(" · ") : m(msg("Unknown device"));
}

/** Requests waiting on approval, oldest first. */
export function connectDeviceApprovalPrompts(input: {
  readonly environmentLabel: string;
  /** The account that owns the host, or null while only one account is signed in. */
  readonly accountEmail: string | null;
  readonly pairingLinks: ReadonlyArray<AuthPairingLink>;
}): ReadonlyArray<ConnectDeviceApprovalPrompt> {
  const waiting = input.pairingLinks.flatMap((link) =>
    link.connectDeviceRequest !== undefined ? [{ link, ...link.connectDeviceRequest }] : [],
  );
  return [...waiting]
    .sort(
      (left, right) =>
        left.link.createdAt.epochMilliseconds - right.link.createdAt.epochMilliseconds,
    )
    .map(({ link, verificationCode, client: device }) => ({
      pairingLinkId: link.id,
      title: m(msg("Approve this device?")),
      message: input.accountEmail
        ? m(
            msg(
              "{device}, signed in as {email}, wants to connect to {environment} through {product}. It shows code {code}. Approve it only if that code matches.",
              {
                device: describeConnectDevice(device),
                email: input.accountEmail,
                environment: input.environmentLabel,
                product: "Lecturn Connect",
                code: verificationCode,
              },
            ),
          )
        : m(
            msg(
              "{device} wants to connect to {environment} through {product}. It shows code {code}. Approve it only if that code matches.",
              {
                device: describeConnectDevice(device),
                environment: input.environmentLabel,
                product: "Lecturn Connect",
                code: verificationCode,
              },
            ),
          ),
    }));
}

/**
 * Shows approval prompts one at a time: an Android alert replaces the one on screen, which
 * would drop an unanswered request. A prompt answered with "retry" goes back to the front;
 * "later" puts it back without showing anything until the next offer.
 */
export function createApprovalPromptQueue<P extends { readonly pairingLinkId: string }>(
  present: (prompt: P, answer: (outcome: "done" | "retry" | "later") => void) => void,
) {
  const known = new Set<string>();
  const waiting: P[] = [];
  let showing: { prompt: P; dropped: boolean } | null = null;
  const next = () => {
    if (showing) return;
    const prompt = waiting.shift();
    if (prompt === undefined) return;
    const current = { prompt, dropped: false };
    showing = current;
    let answered = false;
    present(prompt, (outcome) => {
      if (answered) return;
      answered = true;
      showing = null;
      // A dropped prompt is forgotten, so its host can offer it again when it comes back.
      if (outcome !== "done" && !current.dropped) waiting.unshift(current.prompt);
      if (outcome !== "later") next();
    });
  };
  return {
    /** Forgets waiting prompts that match, such as a host that went away. */
    drop(matches: (prompt: P) => boolean) {
      if (showing && matches(showing.prompt)) {
        showing.dropped = true;
        known.delete(showing.prompt.pairingLinkId);
      }
      for (let index = waiting.length - 1; index >= 0; index--) {
        const prompt = waiting[index]!;
        if (!matches(prompt)) continue;
        waiting.splice(index, 1);
        known.delete(prompt.pairingLinkId);
      }
    },
    /** Adds new prompts. A known one is never shown again, but its text follows the offer. */
    offer(prompts: ReadonlyArray<P>) {
      // Also re-shows a prompt deferred because another dialog took the screen.
      for (const prompt of prompts) {
        const { pairingLinkId } = prompt;
        if (showing?.prompt.pairingLinkId === pairingLinkId) {
          // A host that came back while its prompt is still open gets the answer to that prompt.
          showing.prompt = prompt;
          showing.dropped = false;
          known.add(pairingLinkId);
          continue;
        }
        if (!known.has(pairingLinkId)) {
          known.add(pairingLinkId);
          waiting.push(prompt);
          continue;
        }
        const index = waiting.findIndex((entry) => entry.pairingLinkId === pairingLinkId);
        if (index >= 0) waiting[index] = prompt;
      }
      next();
    },
  };
}
