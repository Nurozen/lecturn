const PENDING_USER_INPUT_MAX_HEIGHT = 560;
const PENDING_USER_INPUT_MIN_HEIGHT = 160;
const PENDING_USER_INPUT_VERTICAL_GAP = 12;

export const ESTIMATED_KEYBOARD_HEIGHT = 336;

/** Card transitions and feed insets must share timing to avoid drift. */
export const USER_INPUT_TOGGLE_DURATION_MS = 220;

/**
 * Lecturn: a settled thread keeps its Unsettle strip below the question, and the strip already
 * pads itself clear of the bottom inset. Otherwise the question is last and pads itself.
 */
export function questionBottomLayout(input: {
  readonly bottomInset: number;
  /** Null while the thread is not settled. */
  readonly settledStripHeight: number | null;
}): { readonly padding: number; readonly heightBelowCard: number } {
  return input.settledStripHeight === null
    ? { padding: input.bottomInset, heightBelowCard: input.bottomInset }
    : { padding: 0, heightBelowCard: Math.max(input.bottomInset, input.settledStripHeight) };
}

export function derivePendingUserInputMaxHeight(input: {
  readonly windowHeight: number;
  readonly keyboardHeight: number;
  readonly navigationHeaderHeight: number;
  readonly composerOverlapHeight: number;
}): number {
  "worklet";
  const availableHeight =
    input.windowHeight -
    Math.max(0, input.keyboardHeight) -
    Math.max(0, input.navigationHeaderHeight) -
    Math.max(0, input.composerOverlapHeight) -
    PENDING_USER_INPUT_VERTICAL_GAP;

  return Math.min(
    PENDING_USER_INPUT_MAX_HEIGHT,
    Math.max(PENDING_USER_INPUT_MIN_HEIGHT, availableHeight),
  );
}
