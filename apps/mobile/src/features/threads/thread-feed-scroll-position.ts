export interface ThreadWorkGroupScrollPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
}

export function resolveThreadWorkGroupInitialScroll(
  rows: ReadonlyArray<{ readonly id: string }>,
  position: ThreadWorkGroupScrollPosition | undefined,
) {
  const index = position ? rows.findIndex((row) => row.id === position.rowId) : -1;
  return index >= 0 && position ? { index, viewOffset: -position.offsetWithinRow } : undefined;
}

export function resolveThreadFeedSubmissionAnchor<AnchorId>(input: {
  readonly currentAnchorMessageId: AnchorId | null;
  readonly submittedMessageId: AnchorId;
  readonly hasStartedTurn: boolean;
  readonly hasUserMessage: boolean;
  readonly queuedMessageCount: number;
  readonly deliveryDeferred: boolean;
}): AnchorId | null {
  // Keeping the first message's anchor holds a short thread in place; a follow-up never anchors.
  if (input.currentAnchorMessageId !== null) {
    return input.currentAnchorMessageId;
  }

  if (input.deliveryDeferred || input.hasStartedTurn || input.hasUserMessage) {
    return null;
  }

  return input.queuedMessageCount > 0 ? null : input.submittedMessageId;
}

/**
 * Whether a disclosure sits at the feed's end: nothing follows its anchor
 * except the details it reveals. Anchoring such a toggle in place pushes the
 * revealed rows under the composer overlay, so a follower keeps the end pinned.
 */
export function isThreadFeedTailDisclosure(
  feed: ReadonlyArray<{ readonly id: string }>,
  anchorKey: string,
  detailsKey?: string,
): boolean {
  for (let index = feed.length - 1; index >= 0; index--) {
    const id = feed[index]!.id;
    if (id === anchorKey) return true;
    if (id !== detailsKey) return false;
  }
  return false;
}
