import type { OrchestrationV2AppThread } from "@lecturn/contracts";
import { describe, expect, it } from "@effect/vitest";

import { guestThread, guestTurnItem } from "../guest/guestView.ts";
import { outsideThread, outsideTurnItem, withoutHostPlaces } from "./outsideView.ts";

describe("the host's folders in a text the server wrote", () => {
  it.each([
    [
      "Git command failed in createWorktree (/Users/ada/My project): exists",
      "Git command failed in createWorktree (withheld): exists",
    ],
    ["fatal: '/srv/other/tree' already exists", "fatal: 'withheld' already exists"],
    ["Kept /srv/a/one, /srv/a/two.", "Kept withheld, withheld"],
    ["Could not open ~/notes/plan.md", "Could not open withheld"],
    ["Could not open C:\\Users\\ada\\plan.md now", "Could not open withheld now"],
    ["See file:///srv/other/log.txt", "See withheld"],
  ])("are withheld from %s", (text, shown) => {
    expect(withoutHostPlaces(text)).toBe(shown);
  });

  it.each([
    "Start a fresh session with /clear, or continue in a new thread.",
    "Could not rename the worktree branch, so it stays feature/one.",
    "Read https://docs.example.com/guides/limits and/or ask (24/7).",
    "The file src/app/main.ts is not valid (HTTP/1.1 413).",
  ])("leave %s as it is", (text) => {
    expect(withoutHostPlaces(text)).toBe(text);
  });

  const text =
    "Workspace preparation failed: Git command failed in fetch (/srv/other/app): offline";
  const shown = "Workspace preparation failed: Git command failed in fetch (withheld): offline";

  it("stay out of a failed run and a notice", () => {
    const views = [
      (item: Parameters<typeof outsideTurnItem>[0]) => outsideTurnItem(item, null),
      (item: Parameters<typeof outsideTurnItem>[0]) => guestTurnItem(item, "thread-1" as never),
    ];
    for (const view of views) {
      const failure = { class: "validation_error", message: text, code: null };
      expect(view({ type: "error", failure } as never)).toEqual({
        type: "error",
        failure: { ...failure, message: shown },
      });
      expect(view({ type: "system_notice", title: text, message: text } as never)).toEqual({
        type: "system_notice",
        title: shown,
        message: shown,
      });
      // What the agent itself wrote stays as it wrote it.
      const reply = { type: "assistant_message", text: text };
      expect(view(reply as never)).toEqual(reply);
    }
  });

  it("stay out of why a thread's run or rollback failed", () => {
    const thread = {
      id: "thread-1",
      lineage: {},
      lastError: text,
      rollbackFailure: { requestId: "command-1", message: text },
    } as unknown as OrchestrationV2AppThread;
    expect(outsideThread(thread)).toMatchObject({
      lastError: shown,
      rollbackFailure: { requestId: "command-1", message: shown },
    });
    expect(guestThread(thread).rollbackFailure).toMatchObject({ message: shown });
  });
});
