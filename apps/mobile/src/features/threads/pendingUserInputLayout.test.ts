import { describe, expect, it } from "vite-plus/test";

import { derivePendingUserInputMaxHeight, questionBottomLayout } from "./pendingUserInputLayout";

const WINDOW = 640;
const HEADER = 56;
const BOTTOM_INSET = 24;

function stackHeight(settledStripHeight: number | null) {
  const { padding, heightBelowCard } = questionBottomLayout({
    bottomInset: BOTTOM_INSET,
    settledStripHeight,
  });
  const card = derivePendingUserInputMaxHeight({
    windowHeight: WINDOW,
    keyboardHeight: 0,
    navigationHeaderHeight: HEADER,
    composerOverlapHeight: heightBelowCard,
  });
  return card + padding + (settledStripHeight ?? 0);
}

describe("questionBottomLayout", () => {
  it("leaves room for the settled strip below the tallest question", () => {
    expect(stackHeight(168)).toBe(WINDOW - HEADER - 12);
  });

  it("pads the question itself when no strip is below it", () => {
    expect(questionBottomLayout({ bottomInset: BOTTOM_INSET, settledStripHeight: null })).toEqual({
      padding: BOTTOM_INSET,
      heightBelowCard: BOTTOM_INSET,
    });
    expect(stackHeight(null)).toBe(WINDOW - HEADER - 12);
  });
});
