import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@lecturn/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";
import {
  createSquireOpenedTracker,
  squireApprovalEntries,
  type SquireApprovalEntry,
} from "@lecturn/client-runtime/state/squire";
import type {
  EnvironmentId,
  SquireCardId,
  SquireCardRow,
  SquireId,
  SquireItemAction,
} from "@lecturn/contracts";
import { useMessages } from "gt-react-native";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentQuery } from "../../state/query";
import { squireEnvironment, useSquireEntry } from "../../state/squire";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  squireActOutcome,
  squireItemsActInput,
  type SquireActOutcome,
  type SquireAnswer,
} from "./squireApproval.logic";

const NO_ITEMS: ReadonlyArray<SquireCardRow> = [];
const APPROVAL_KINDS = ["steer", "proposal", "question", "overlap"] as const;
const CHAT_ROWS_LIMIT = 200;

const squireOpenedThisSession = createSquireOpenedTracker();

/**
 * The rows a Squire's chat renders, oldest first. Open rows load on their own, so a long closed
 * history never crowds them out, with the newest closed rows on a chat-first server keeping
 * their place. Open FYIs load apart for the inactivity check, and on older servers, whose notify
 * text has no other surface.
 */
export function useSquireChatApprovals(
  environmentId: EnvironmentId,
  squireId: SquireId | null,
  chatFirst: boolean,
): ReadonlyArray<SquireApprovalEntry<SquireCardRow>> {
  const m = useMessages();
  const entry = useSquireEntry(environmentId, squireId);
  const open = useEnvironmentQuery(
    squireId === null
      ? null
      : squireEnvironment.items({
          environmentId,
          input: {
            squireId,
            scope: "open",
            kinds: [...APPROVAL_KINDS],
            limit: CHAT_ROWS_LIMIT,
          },
        }),
  );
  const fyis = useEnvironmentQuery(
    squireId === null
      ? null
      : squireEnvironment.items({
          environmentId,
          input: { squireId, scope: "open", kinds: ["fyi"], limit: CHAT_ROWS_LIMIT },
        }),
  );
  const recent = useEnvironmentQuery(
    squireId === null || !chatFirst
      ? null
      : squireEnvironment.items({
          environmentId,
          input: {
            squireId,
            scope: "all",
            kinds: [...APPROVAL_KINDS],
            limit: CHAT_ROWS_LIMIT,
          },
        }),
  );
  if (squireId === null) return EMPTY_APPROVALS;
  const byId = new Map<SquireCardId, SquireCardRow>();
  for (const row of recent.data?.items ?? NO_ITEMS) byId.set(row.id, row);
  for (const row of open.data?.items ?? NO_ITEMS) byId.set(row.id, row);
  for (const row of fyis.data?.items ?? NO_ITEMS) byId.set(row.id, row);
  return squireApprovalEntries(
    [...byId.values()],
    {
      squireId,
      isLead: entry?.squire.role === "lead",
      chatFirst,
    },
    m,
  );
}

const EMPTY_APPROVALS: ReadonlyArray<SquireApprovalEntry<SquireCardRow>> = [];

/** Rules this session saved from a chat row; a row's "Saved to rules" outlasts its card closing. */
export const squireSavedRuleCardsAtom = Atom.make(
  new Set<SquireCardId>() as ReadonlySet<SquireCardId>,
).pipe(Atom.keepAlive, Atom.withLabel("mobile-squire-saved-rule-cards"));

/** `squire.items.act` with a fresh request id; failures come back as the card's inline error. */
export function useSquireItemsAct(environmentId: EnvironmentId) {
  const m = useMessages();
  const act = useAtomCommand(squireEnvironment.itemsAct, { reportFailure: false });
  const canAct = useAtomValue(squireEnvironment.itemsAct.permissionAtom(environmentId));
  const run = async (
    cardIds: ReadonlyArray<SquireCardId>,
    action: SquireItemAction,
    extra: { readonly text?: string | undefined; readonly answer?: SquireAnswer } = {},
  ): Promise<SquireActOutcome | null> => {
    const result = await act({
      environmentId,
      input: squireItemsActInput(uuidv4(), cardIds, action, extra),
    });
    if (result._tag === "Failure" && isAtomCommandInterrupted(result)) return null;
    const error = result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
    const message = errorDisplayMessage(error, m);
    return squireActOutcome(result, cardIds[0]!, message, m);
  };
  return { canAct, run };
}

/** Marks the expanded card opened, once per card per app session. */
export function useSquireMarkOpened(
  environmentId: EnvironmentId,
  cardId: SquireCardId | null,
  openedAt: string | null | undefined,
) {
  const canMark = useAtomValue(squireEnvironment.itemsMarkOpened.permissionAtom(environmentId));
  const markOpened = useAtomCommand(squireEnvironment.itemsMarkOpened, { reportFailure: false });
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- a row coming into view is the event; the mark is a one-off server write.
  useEffect(() => {
    // Wait for the row or card, so a card some surface already opened is never re-sent.
    if (cardId === null || openedAt === undefined || !canMark) return;
    if (!squireOpenedThisSession.take(environmentId, cardId, openedAt)) return;
    void markOpened({
      environmentId,
      input: { requestId: uuidv4(), cardIds: [cardId] },
    }).then((result) => {
      if (result._tag === "Failure") squireOpenedThisSession.release(environmentId, cardId);
    });
  }, [environmentId, cardId, openedAt, canMark, markOpened]);
}
