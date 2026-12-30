import { type OrchestrationV2AppThread, ProviderRequestKind } from "@lecturn/contracts";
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

describe("an approval read by somebody outside", () => {
  const seenBy = [
    ["an app, an embed or a copy", (item: object) => outsideTurnItem(item as never, null)],
    ["a guest", (item: object) => guestTurnItem(item as never, "thread-1" as never)],
  ] as const;
  const card = { id: "ask", type: "approval_request", requestId: "request-1", reason: "Needs it" };
  const otherKinds = ProviderRequestKind.literals.filter((kind) => kind !== "command");

  // What each agent writes on its card: Codex, OpenCode, Muse and the ACP agents, an app's own tool.
  const asked: ReadonlyArray<
    readonly [kinds: ReadonlyArray<string>, prompt: string, shown: string | undefined]
  > = [
    [["command"], "pnpm install\ncwd /home/ada/wt", "pnpm install"],
    [
      ["command"],
      "pnpm install\ncwd /home/ada/wt\nnetwork https example.com",
      "pnpm install\nnetwork https example.com",
    ],
    [["command"], "cwd /home/ada/wt", undefined],
    [["command"], "cat <<E\ncwd is here\nE\ncwd /home/ada/wt", "cat <<E\ncwd is here\nE"],
    [["command"], "read /home/ada/notes", "read /home/ada/notes"],
    [otherKinds, "write /home/ada/My wt", "write withheld"],
    [
      otherKinds,
      "read /home/ada/docs\nwrite ~/wt\ndeny C:\\Users\\ada\nread /srv/a/**/*.ts\nnetwork",
      "read withheld\nwrite withheld\ndeny withheld\nread withheld\nnetwork",
    ],
    [otherKinds, "update src/a.ts\nwrite /home/ada/wt", "update src/a.ts\nwrite withheld"],
    [otherKinds, "/home/ada/docs/*\n/srv/My files/**", "withheld\nwithheld"],
  ];

  it.each(
    asked.flatMap(([kinds, prompt, shown]) => kinds.map((kind) => ({ kind, prompt, shown }))),
  )(
    "names what a $kind card asks but no folder of the host: $prompt",
    ({ kind, prompt, shown }) => {
      const item = { ...card, requestKind: kind };
      for (const [reader, view] of seenBy) {
        expect(view({ ...item, prompt }), reader).toEqual(
          shown === undefined ? item : { ...item, prompt: shown },
        );
      }
    },
  );

  it.each(
    ProviderRequestKind.literals.flatMap((kind) =>
      [
        "git push origin main",
        "update src/a.ts -> src/b.ts",
        "read src/a.ts\nread project roots/docs\nwrite temporary directory",
        "read / (entire filesystem)\nwrite /tmp\nread minimal system paths",
        "/*\nedit",
        "Send the report to the team",
      ].map((prompt) => ({ kind, prompt })),
    ),
  )("leaves a $kind card without a folder of the host as it is: $prompt", ({ kind, prompt }) => {
    const options = [{ decision: "acceptForSession", label: "Allow git push * this session" }];
    const item = { ...card, requestKind: kind, prompt, options };
    for (const [reader, view] of seenBy) expect(view(item), reader).toBe(item);
  });

  it("names no folder of the host in what a grant for the session covers", () => {
    const options = (covered: string) => [
      { decision: "decline", label: "Decline" },
      { decision: "acceptForSession", label: `Allow ${covered} this session` },
    ];
    const item = { ...card, requestKind: "file-read", prompt: "external_directory" };
    for (const [reader, view] of seenBy) {
      expect(view({ ...item, options: options("/home/ada/My docs/*, src/*") }), reader).toEqual({
        ...item,
        options: options("withheld, src/*"),
      });
    }
  });
});
