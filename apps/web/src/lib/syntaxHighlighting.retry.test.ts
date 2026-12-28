import { getSharedHighlighter, type DiffsHighlighter } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";

import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";

vi.mock("@pierre/diffs", () => ({ getSharedHighlighter: vi.fn(), setCustomExtension: vi.fn() }));
vi.mock("./diffRendering", () => ({ DIFF_THEME_NAMES: {} }));

const highlighter = {} as DiffsHighlighter;

function setup() {
  vi.useFakeTimers();
  const load = vi.mocked(getSharedHighlighter).mockReset().mockRejectedValue(new Error("offline"));
  return { load, [Symbol.dispose]: () => void vi.useRealTimers() };
}

it("loads a language again after its load failed", async () => {
  using context = setup();
  await expect(getSyntaxHighlighterPromise("ts")).rejects.toThrow("offline");

  context.load.mockResolvedValue(highlighter);
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(getSyntaxHighlighterPromise("ts")).resolves.toBe(highlighter);
});

it("does not load on every render while the load keeps failing", async () => {
  using context = setup();
  for (const loads of [2, 4]) {
    const failed = getSyntaxHighlighterPromise("python");
    await expect(failed).rejects.toThrow("offline");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(getSyntaxHighlighterPromise("python")).toBe(failed);
    expect(context.load).toHaveBeenCalledTimes(loads);
    await vi.advanceTimersByTimeAsync(1);
  }
});

it("recovers from a single failed request without showing plain text", async () => {
  using context = setup();
  context.load.mockReset().mockRejectedValueOnce(new Error("reset")).mockResolvedValue(highlighter);
  await expect(getSyntaxHighlighterPromise("go")).resolves.toBe(highlighter);
});
