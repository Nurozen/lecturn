import { msg } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import { knownPublishingAccount, type ConnectAccountProfiles } from "./connectAccounts";

const STRANGER_MESSAGE = msg(
  "This environment is still published to a different Lecturn account. Sign out to stop its local relay, then sign in to the account you want to use. The previous owner can remove the offline environment from their account.",
);

function publisherMessage(email: string | null, signedIn: boolean): string {
  if (email === null)
    return signedIn
      ? msg(
          "Another of your accounts published this computer. Choose it to change publishing, or unlink this computer.",
        )
      : msg(
          "Another of your accounts published this computer. Sign in to it again to change publishing, or unlink this computer.",
        );
  return signedIn
    ? msg(
        "{email} published this computer. Choose it to change publishing, or unlink this computer.",
        { email },
      )
    : msg(
        "{email} published this computer. Sign in to it again to change publishing, or unlink this computer.",
        { email },
      );
}

export interface PublishAccountState {
  /** This computer is published, and not under the account being acted as. */
  readonly mismatch: boolean;
  readonly message: string | null;
  /** The publishing account, when choosing it is the way on. */
  readonly actAs: { readonly accountId: string; readonly label: string } | null;
  /** Whether unlinking is allowed, and whose token removes the registration. null means no token. */
  readonly unlink:
    | { readonly allowed: true; readonly tokenAccountId: string | null }
    | { readonly allowed: false };
}

/**
 * This computer links to one account. Says what the account being acted as
 * may do about a link that another account holds. One of this client's own
 * accounts can be chosen instead, or have its link removed from here. A
 * stranger's link stays out of reach, as it always was.
 */
export function describePublishAccount(
  input: {
    readonly linked: boolean;
    readonly accountId: string | null | undefined;
    readonly accountSignedIn: boolean;
    readonly publisherId: string | null | undefined;
    readonly knownAccountIds: ReadonlyArray<string>;
    readonly needsSignIn: ReadonlyArray<string>;
    readonly profiles: ConnectAccountProfiles;
    /** Whether the surface has a picker to choose the publisher with. */
    readonly canChoose: boolean;
  },
  resolve: MessageResolver,
): PublishAccountState {
  const accountId = input.accountId ?? null;
  const mismatch =
    input.linked && input.accountSignedIn && accountId !== null && input.publisherId !== accountId;
  if (!mismatch) {
    return {
      mismatch,
      message: null,
      actAs: null,
      unlink: { allowed: true, tokenAccountId: accountId },
    };
  }
  const publisher = knownPublishingAccount({
    publisherId: input.publisherId,
    knownAccountIds: input.knownAccountIds,
    needsSignIn: input.needsSignIn,
    profiles: input.profiles,
  });
  if (publisher === null) {
    return {
      mismatch,
      message: resolve(STRANGER_MESSAGE),
      actAs: null,
      unlink: { allowed: false },
    };
  }
  const email = publisher.email ?? null;
  return {
    mismatch,
    message: resolve(publisherMessage(email, publisher.signedIn)),
    actAs:
      publisher.signedIn && input.canChoose
        ? {
            accountId: publisher.accountId,
            label:
              email === null
                ? resolve(msg("Use that account"))
                : resolve(msg("Use {email}", { email })),
          }
        : null,
    unlink: { allowed: true, tokenAccountId: publisher.signedIn ? publisher.accountId : null },
  };
}
