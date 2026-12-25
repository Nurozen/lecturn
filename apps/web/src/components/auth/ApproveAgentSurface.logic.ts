import { isHostedAgentApprovalEnabled } from "../../env";

/** Whether this build may approve agent sign-ins at all. */
export function approvalIsOn(): boolean {
  return isHostedAgentApprovalEnabled;
}

/** Whether another page holds this one in a frame and could steer a click onto it. */
export function pageIsFramed(): boolean {
  return window.top !== window.self;
}

export type ApproveAgentStep =
  | { readonly _tag: "wait" }
  | { readonly _tag: "sign-in" }
  | { readonly _tag: "choose" }
  | { readonly _tag: "consent"; readonly accountId: string };

/**
 * What the hosted approval page shows next. With several accounts it uses the one that owns the
 * environment, else asks: Lecturn Connect must never see every account try.
 */
export function approveAgentStep(input: {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly sessionReady: boolean;
  readonly knownAccountIds: ReadonlyArray<string>;
  readonly needsSignIn: ReadonlyArray<string>;
  /** False until Clerk's sessions were applied to the known list. */
  readonly knownAccountsSynced: boolean;
  /** The account this browser lists the environment under, when it does. */
  readonly ownerAccountId: string | null;
  /** The user's pick. "ask" is after "Use another account"; null is no pick yet. */
  readonly picked: { readonly accountId: string } | "ask" | null;
}): ApproveAgentStep {
  if (!input.isLoaded) return { _tag: "wait" };
  if (!input.isSignedIn) return { _tag: "sign-in" };
  if (!input.sessionReady || !input.knownAccountsSynced) return { _tag: "wait" };
  const usable = (accountId: string | null | undefined): accountId is string =>
    accountId != null &&
    input.knownAccountIds.includes(accountId) &&
    !input.needsSignIn.includes(accountId);
  if (input.picked === "ask") return { _tag: "choose" };
  const only = input.knownAccountIds.length === 1 ? input.knownAccountIds[0] : null;
  const accountId = [input.picked?.accountId, input.ownerAccountId, only].find(usable);
  return accountId === undefined ? { _tag: "choose" } : { _tag: "consent", accountId };
}

/**
 * The environment's own code page for this request. `environmentUrl` must come from Lecturn
 * Connect: this page's query is written by whoever made the link.
 */
export function codePageLink(environmentUrl: string, search: string): string {
  const url = new URL("/connect-agent", environmentUrl);
  url.search = search;
  url.searchParams.delete("environment");
  return url.toString();
}
