import {
  type AuthMcpApprovalDecision,
  type AuthMcpApprovalDetails,
  type AuthMcpClientAccess,
  isRuntimeModeAbove,
  parseMcpApprovalCode,
} from "@lecturn/contracts";
import { isLoopbackHost } from "@lecturn/shared/preview";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/**
 * The picker's access, lowered to a managed ceiling: the user's choice, else Auto for a typed
 * code, else Read only, since approving without a code says nothing about what the user wants.
 */
export function resolveMcpAccess(
  requested: AuthMcpClientAccess | null,
  ceiling: AuthMcpApprovalDetails["runtimeModeCeiling"],
  hasCode: boolean,
): AuthMcpClientAccess {
  const access = requested ?? (hasCode ? "auto" : "read-only");
  return access !== "read-only" &&
    ceiling !== undefined &&
    isRuntimeModeAbove(access, ceiling.maxRuntimeMode)
    ? ceiling.maxRuntimeMode
    : access;
}

/**
 * What Approve sends. A typed code is always checked as a code, even when the browser's
 * session could approve, and a level-bound code sends its own level. Null: nothing to send.
 */
export function resolveApprovalDecision(input: {
  readonly code: string;
  readonly access: AuthMcpClientAccess;
  readonly details: AuthMcpApprovalDetails;
}): Exclude<AuthMcpApprovalDecision, { readonly _tag: "deny" }> | null {
  const code = input.code.trim();
  if (code.length > 0) {
    return {
      _tag: "pairing-code",
      access: parseMcpApprovalCode(code)?.access ?? input.access,
      code,
    };
  }
  const { csrfToken, oneClickAccess } = input.details;
  return csrfToken !== undefined && (oneClickAccess ?? []).includes(input.access)
    ? { _tag: "browser-session", access: input.access, csrfToken }
    : null;
}

/**
 * The address to send the window to after a decision, or null. Only https, or http on this
 * computer, can carry a sign-in to an agent; anything else, such as `javascript:`, is refused.
 */
export function agentRedirectUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
    ? parsed.toString()
    : null;
}

export function redirectsToThisComputer(redirectHost: string): boolean {
  return isLoopbackHost(new URL(`http://${redirectHost}`).hostname);
}

/**
 * Why the signed-in Lecturn Connect account cannot approve `access` on the hosted page, or null.
 * The environment enforces the same rules; saying it here keeps Approve from looking broken.
 */
export function hostedApprovalRefusal(
  details: AuthMcpApprovalDetails,
  access: AuthMcpClientAccess | null,
  resolve: MessageResolver = m,
): string | null {
  if (details.csrfToken === undefined) {
    return resolve(
      msg(
        "This account cannot approve agents on this environment. Use another account, or go back and use a sign-in code.",
      ),
    );
  }
  if (access === null) return null;
  if (access === "full-access" && !redirectsToThisComputer(details.redirectHost)) {
    return resolve(
      msg(
        "Full access for an app on another computer needs a sign-in code. Pick another level, or go back and use a code.",
      ),
    );
  }
  return (details.oneClickAccess ?? []).includes(access)
    ? null
    : resolve(
        msg(
          "This account cannot give an agent that level. Pick another level, or go back and use a sign-in code.",
        ),
      );
}
