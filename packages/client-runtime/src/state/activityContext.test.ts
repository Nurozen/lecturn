import { ProviderInstanceId } from "@lecturn/contracts";
import * as DateTime from "effect/DateTime";
import { mFallback } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";
import {
  activityVisualState,
  runActivityState,
  watchManagerActivityState,
  activityVisualColor,
  activityVisualPresentation,
  threadActivityExcerpt,
  describeThreadActivity,
  type ActivityThreadContext,
} from "./activityContext.ts";

const thread: ActivityThreadContext = {
  title: "Fix the failing CI check",
  runtime: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  latestUserMessageAt: "2026-09-13T12:00:00Z",
};
const message = (role: "user" | "assistant", text: string, createdAt: string) => ({
  role,
  text,
  createdAt,
  updatedAt: createdAt,
});
describe("activity task context", () => {
  it("includes only the current turn's most recent assistant text", () => {
    const result = describeThreadActivity(thread, mFallback, [
      message("assistant", "Earlier task is finished", "2026-09-13T11:59:00Z"),
      message("assistant", "Inspecting the failing assertion", "2026-09-13T12:00:01Z"),
      message("user", "private next prompt", "2026-09-13T12:00:02Z"),
    ]);
    expect(result).toContain("Inspecting the failing assertion");
    expect(result).not.toContain("Earlier task");
    expect(result).not.toContain("private next prompt");
  });
  it("retains the task and precise blocker alongside progress", () => {
    const result = describeThreadActivity(
      {
        ...thread,
        hasPendingApprovals: true,
        planProgress: { step: "Run targeted tests", completedSteps: 2, totalSteps: 3 },
      },
      mFallback,
    );
    expect(result).toContain("Waiting for your approval");
    expect(result).toContain("Run targeted tests (2/3 complete)");
  });
  it("reads V2 projection messages and a failed runtime", () => {
    const failed = {
      ...thread,
      runtime: {
        status: "failed" as const,
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: "provider process exited",
        updatedAt: "2026-09-13T12:00:05Z",
      },
    };
    const v2Message = {
      role: "assistant" as const,
      text: "Rebuilding the index",
      createdAt: DateTime.makeUnsafe("2026-09-13T12:00:03Z"),
      updatedAt: DateTime.makeUnsafe("2026-09-13T12:00:04Z"),
    };
    const result = describeThreadActivity(failed, mFallback, [v2Message]);
    expect(result).toContain("Agent error: provider process exited");
    expect(result).toContain("Latest response: Rebuilding the index");
    expect(threadActivityExcerpt(failed, mFallback, [v2Message])).toBe("provider process exited");
    expect(threadActivityExcerpt(thread, mFallback, [v2Message])).toBe("Rebuilding the index");
  });
  it("does not mislabel a silent agent as stuck or reuse prior-turn progress", () => {
    const result = describeThreadActivity(thread, mFallback, [
      message("assistant", "Done", "2026-09-13T11:59:00Z"),
    ]);
    expect(result).toContain(thread.title);
    expect(result).toContain("No progress update yet");
    expect(result).not.toContain("stuck");
    expect(result).not.toContain("Done");
  });
});

describe("compact activity cues", () => {
  it("does not confuse a passing check with completed work", () => {
    expect(activityVisualState({ checks: [{ status: "success" }] })).toBe("idle");
    expect(activityVisualState({ states: ["complete"], checks: [{ status: "success" }] })).toBe(
      "complete",
    );
    expect(activityVisualState({ states: ["idle"], settled: true })).toBe("complete");
  });
  it("prioritizes offline, blockers and failures over running work", () => {
    const pending = [{ status: "pending" }];
    expect(activityVisualState({ states: ["offline"], checks: pending })).toBe("offline");
    expect(activityVisualState({ states: ["attention"], checks: pending })).toBe("attention");
    expect(activityVisualState({ states: ["active"], checks: [{ status: "failure" }] })).toBe(
      "failed",
    );
    expect(activityVisualState({ states: [null, undefined], checks: pending })).toBe("active");
    expect(activityVisualState({ checks: [{ status: "neutral" }] })).toBe("idle");
  });
  it("reads run and watch states from their status values", () => {
    expect(
      (["starting", "running", "failed", "completed", "waiting", "cancelled"] as const).map(
        runActivityState,
      ),
    ).toEqual(["active", "active", "failed", "complete", "idle", "idle"]);
    expect(
      (["working", "monitoring", "offline", "idle", "unassigned"] as const).map(
        watchManagerActivityState,
      ),
    ).toEqual(["active", "active", "offline", "idle", "idle"]);
  });
  it("bounds the excerpt to current assistant text and keeps explicit blockers first", () => {
    const messages = [
      message("assistant", "Earlier task", "2026-09-13T11:59:00Z"),
      message("assistant", "Inspecting\n  tests " + "x".repeat(250), "2026-09-13T12:00:01Z"),
      message("user", "ignore this prompt", "2026-09-13T12:00:02Z"),
    ];
    const excerpt = threadActivityExcerpt(thread, mFallback, messages);
    expect(excerpt).toHaveLength(180);
    expect(excerpt).toMatch(/^Inspecting tests /);
    expect(excerpt).not.toContain("ignore this");
    expect(
      threadActivityExcerpt({ ...thread, hasPendingUserInput: true }, mFallback, messages),
    ).toBe("Waiting for your answer");
    expect(threadActivityExcerpt(thread, mFallback, [messages[0]!])).toBe("No task update yet");
  });
});

describe("activity indicator contrast", () => {
  function luminance(hex: string) {
    const [r, g, b] = hex
      .slice(1)
      .match(/../g)!
      .map((part) => {
        const channel = Number.parseInt(part, 16) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  }
  it.each(["light", "dark"] as const)(
    "keeps %s status icons at least 3:1 against activity surfaces",
    (appearance) => {
      const surfaces = appearance === "light" ? ["#ffffff", "#f4eedf"] : ["#061622", "#102a39"];
      for (const state of Object.keys(
        activityVisualPresentation,
      ) as (keyof typeof activityVisualPresentation)[]) {
        const foreground = luminance(activityVisualColor(state, appearance));
        for (const surface of surfaces) {
          const background = luminance(surface);
          const contrast =
            (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
          expect(contrast, `${state} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
      }
    },
  );
});
