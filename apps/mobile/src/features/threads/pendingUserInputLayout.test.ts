import { describe, expect, it } from "vite-plus/test";

import {
  derivePendingUserInputMaxHeight,
  questionBottomLayout,
  questionLineRoom,
} from "./pendingUserInputLayout";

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

describe("questionLineRoom", () => {
  // Heights without the keyboard's: the status and navigation bars are 74 and 113 high.
  const phones = {
    "iPhone SE": { windowHeight: 667, navigationHeaderHeight: 74, bottomInset: 12, keyboard: 260 },
    "iPhone 16": { windowHeight: 852, navigationHeaderHeight: 113, bottomInset: 34, keyboard: 336 },
  };

  // A line of 46 is one at the normal text size, and one of 63 at the largest; 12 more below each.
  it.each([
    ["iPhone SE", 46, 0, 511],
    ["iPhone SE", 63, 0, 494],
    ["iPhone SE", 46, 0.5, 410],
    ["iPhone SE", 63, 1, 309],
    ["iPhone 16", 46, 0, 560],
    ["iPhone 16", 63, 0, 560],
    ["iPhone 16", 46, 1, 357],
  ] as const)(
    "on an %s leaves a question below a line of %i, with the keyboard %f open, %i",
    (phone, lineHeight, keyboardProgress, expected) => {
      const { bottomInset, keyboard, ...screen } = phones[phone];
      const line = questionLineRoom({ lineHeight: lineHeight + 12, keyboardProgress });
      const question = derivePendingUserInputMaxHeight({
        ...screen,
        keyboardHeight: keyboard * keyboardProgress,
        composerOverlapHeight: bottomInset + line,
      });
      expect(question).toBe(expected);
      const used = question + line + bottomInset + keyboard * keyboardProgress;
      expect(used).toBeLessThanOrEqual(screen.windowHeight - screen.navigationHeaderHeight - 12);
    },
  );

  it("takes no room without a line", () => {
    expect(questionLineRoom({ lineHeight: null, keyboardProgress: 0 })).toBe(0);
  });
});
