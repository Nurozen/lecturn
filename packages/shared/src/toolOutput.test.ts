import { describe, expect, it } from "vite-plus/test";

import { MCP_APP_OUTPUT_KEY, readMcpAppToolOutcome } from "./mcpApp.ts";
import {
  appToolSummaryFromToolItem,
  compactDynamicToolOutput,
  mcpAppFromToolItem,
  MAX_TOOL_OUTPUT_IMAGES,
  mcpToolResultOutput,
  SEND_TO_USER_MAX_LENGTH,
  sentMessageFromToolItem,
  toolOutputImages,
  toolOutputIndicatesFailure,
  compactLecturnMcpToolOutput,
} from "./toolOutput.ts";

describe("compactDynamicToolOutput", () => {
  it("extracts IDs through the MCP result envelopes used by Lecturn summaries", () => {
    const metadata = { threadId: "thread-1", messageId: "message-1" };
    const json = JSON.stringify({ ...metadata, response: "Private response body" });
    for (const value of [
      { ...metadata, response: "Private response body" },
      { structuredContent: JSON.parse(json), content: "Ignored alternative body" },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
    ]) {
      expect(compactDynamicToolOutput(value)).toEqual(metadata);
    }
  });

  it("keeps a send_to_user message up to its limit, even in 3-byte characters", () => {
    const longest = "界".repeat(SEND_TO_USER_MAX_LENGTH);
    for (const sentMessage of ["Draft:\n\n> Hi Sam,", longest]) {
      const json = JSON.stringify({ sentMessage, message: "Shown to the user." });
      expect(compactDynamicToolOutput([{ type: "text", text: json }])).toEqual({ sentMessage });
    }
    expect(compactDynamicToolOutput({ sentMessage: `${longest}界` })).toBeUndefined();
    // OpenCode 2 Code Mode reports a script's nested send_to_user call as one `execute` item.
    const output = JSON.stringify({ sentMessage: "Draft", message: "Shown to the user." });
    expect(sentMessageFromToolItem({ toolName: "execute", output })).toBe("Draft");
    expect(compactLecturnMcpToolOutput("lecturn.send_to_user", output)).toEqual({
      sentMessage: "Draft",
    });
    expect(
      compactLecturnMcpToolOutput("lecturn.preview_recording_stop", {
        structuredContent: { id: "thread-rec-1", path: "/tmp/rec.webm" },
      }),
    ).toEqual({ id: "thread-rec-1" });
    expect(
      compactLecturnMcpToolOutput("lecturn.preview_recording_stop", {
        isError: true,
        id: "ignored",
      }),
    ).toEqual({ isError: true });
    expect(compactLecturnMcpToolOutput("other.send_to_user", output)).toBeUndefined();
  });

  it("keeps nested thread identity and scalar task IDs without result bodies", () => {
    const output = {
      thread: { threadId: "thread-1", messages: ["Private message"] },
      taskId: "task-1",
      scheduledTaskId: "scheduled-1",
      status: "failed",
      summary: "A child failed; the tool itself succeeded.",
      unlinked: [{ repository: "acme/app", state: "merged", numbers: [1] }],
      unlinkedCount: 1,
      linkedCount: 2,
    };
    expect(compactDynamicToolOutput(output)).toEqual({
      thread: { threadId: "thread-1" },
      taskId: "task-1",
      scheduledTaskId: "scheduled-1",
      linkedCount: 2,
      unlinkedCount: 1,
    });
    expect(output.thread.messages).toEqual(["Private message"]);
  });

  it("keeps explicit envelope failure while dropping error text and arbitrary output", () => {
    for (const failure of [
      { isError: true },
      { is_error: true },
      { _tag: "OrchestratorMcpFailure" },
      { error: { message: "Private error" } },
    ]) {
      expect(
        compactDynamicToolOutput({
          ...failure,
          structuredContent: { threadId: "thread-1", error: "Private details" },
        }),
      ).toEqual({ isError: true, threadId: "thread-1" });
    }
    expect(compactDynamicToolOutput("Private plain text")).toBeUndefined();
    expect(compactDynamicToolOutput({ result: { body: "Private result" } })).toBeUndefined();
  });

  it("uses the first result data but combines explicit failure flags across content blocks", () => {
    expect(
      compactDynamicToolOutput([
        { text: JSON.stringify({ threadId: "first" }) },
        { text: JSON.stringify({ threadId: "second", isError: true, error: "Private error" }) },
      ]),
    ).toEqual({ threadId: "first", isError: true });
    expect(
      compactDynamicToolOutput([{ text: "{}" }, { text: JSON.stringify({ threadId: "second" }) }]),
    ).toBeUndefined();
  });

  it("keeps complete thread creation batches and rollback markers without row bodies", () => {
    expect(
      compactDynamicToolOutput({
        threads: [
          { threadId: "created", status: "running", messages: ["Private message"] },
          { threadId: "reverted", status: "rolled_back", error: "Private error" },
          { status: "rolled_back" },
        ],
      }),
    ).toEqual({
      threads: [
        { threadId: "created" },
        { threadId: "reverted", status: "rolled_back" },
        { status: "rolled_back" },
      ],
    });
    expect(compactDynamicToolOutput({ threadId: "reverted", status: "rolled_back" })).toEqual({
      threadId: "reverted",
      status: "rolled_back",
    });
    expect(compactDynamicToolOutput({ threads: [] })).toEqual({ threads: [] });
  });

  it("omits incomplete or oversized creation evidence instead of returning a partial count", () => {
    for (const threads of [
      [{ threadId: "known" }, { title: "No confirmed ID" }],
      Array.from({ length: 101 }, (_, index) => ({ threadId: `thread-${index}` })),
      Array.from({ length: 100 }, (_, index) => ({ threadId: `${index}`.padEnd(256, "x") })),
      [{ threadId: "x".repeat(257) }],
    ]) {
      expect(
        compactDynamicToolOutput({
          threadId: "must-not-be-counted-as-one",
          status: "rolled_back",
          taskId: "task-1",
          threads,
        }),
      ).toEqual({ taskId: "task-1" });
    }
    const normalBatch = {
      threads: Array.from({ length: 100 }, (_, index) => ({
        threadId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      })),
    };
    expect(compactDynamicToolOutput(normalBatch)).toEqual(normalBatch);
    expect(
      new TextEncoder().encode(JSON.stringify(compactDynamicToolOutput(normalBatch))).byteLength,
    ).toBeLessThanOrEqual(8_192);
  });

  it("bounds parsing and envelope scanning while preserving an outer failure marker", () => {
    const oversizedJson = JSON.stringify({ threadId: "hidden", body: "😄".repeat(5_000) });
    for (const content of [
      "x".repeat(1_000_000),
      oversizedJson,
      Array.from({ length: 33 }, () => ({ text: JSON.stringify({ threadId: "hidden" }) })),
      { content: { content: { content: { content: { threadId: "too-deep" } } } } },
    ]) {
      expect(compactDynamicToolOutput({ isError: true, content })).toEqual({ isError: true });
    }
    expect(compactDynamicToolOutput({ threadId: "known", body: "x".repeat(1_000_000) })).toEqual({
      threadId: "known",
    });
  });
});

describe("connected-app card envelopes", () => {
  const card = {
    attachmentId: "thread-1-abc-html",
    server: "lecturn",
    tool: "ex_increment",
    resourceUri: "ui://ex/counter-card",
  };
  const result = { content: [{ type: "text", text: "count 3" }], structuredContent: { count: 3 } };
  const refusal = "The user declined ex_increment (approval declined).";

  // How adapters record the call: the envelope, the MCP result around it, or its text.
  const recorded = (envelope: object) => [
    envelope,
    { structuredContent: envelope, content: result.content },
    [{ type: "text", text: JSON.stringify(envelope) }],
  ];

  it("replays a call's result to its card from every recorded form", () => {
    for (const output of recorded({ [MCP_APP_OUTPUT_KEY]: card, result })) {
      expect(mcpAppFromToolItem({ toolName: "mcp__lecturn__ex_increment", output })).toEqual(card);
      expect(readMcpAppToolOutcome(output)).toEqual({ result });
    }
  });

  it("keeps a refused call's card, marked failed and cancelled with the refusal", () => {
    for (const output of recorded({ [MCP_APP_OUTPUT_KEY]: card, cancelled: { reason: refusal } })) {
      expect(mcpAppFromToolItem({ toolName: "lecturn.ex_increment", output })).toEqual(card);
      expect(readMcpAppToolOutcome(output)).toEqual({ cancelled: { reason: refusal } });
    }
    expect(
      compactDynamicToolOutput({
        isError: true,
        structuredContent: { [MCP_APP_OUTPUT_KEY]: card, cancelled: { reason: refusal } },
      }),
    ).toEqual({ isError: true, [MCP_APP_OUTPUT_KEY]: card });
  });

  it("finds no outcome in output without a card", () => {
    expect(readMcpAppToolOutcome({ result })).toEqual({});
    expect(readMcpAppToolOutcome([{ type: "text", text: "count 3" }])).toEqual({});
  });
});

describe("toolOutputIndicatesFailure", () => {
  it("preserves the command failure phrases across shells without copying the output", () => {
    for (const text of [
      "FILE NOT FOUND",
      "No files found",
      "ENOENT",
      "No such file or directory",
      "CommandNotFoundException",
      "command not found",
      "Cannot find path 'a' because it does not exist",
      "The term 'example' is not recognized",
      "is not recognized as the name of a cmdlet",
      "A parameter cannot be found that matches parameter name",
      "<exited with exit code 2>",
      "Exited with exit code 1",
      "exit code: 127",
      "clean exit first, then ExIt CoDe: 3",
    ])
      expect(toolOutputIndicatesFailure(text)).toBe(true);
  });

  it("does not mark successful exit codes or incomplete failure phrases", () => {
    for (const text of [
      "Done",
      "exit code: 0",
      "Exited with exit code 0",
      "cannot find path",
      "is not recognized",
      "exit",
      "not found",
      "the path cannot be found",
    ]) {
      expect(toolOutputIndicatesFailure(text)).toBe(false);
    }
  });
});

describe("toolOutputImages", () => {
  const mcpImage = { type: "image", data: "AAAA", mimeType: "image/png" };
  const claudeImage = {
    type: "image",
    source: { type: "base64", media_type: "image/JPEG", data: "BBBB" },
  };
  const text = { type: "text", text: "{}" };

  it("finds images in each place providers store them, in order", () => {
    expect(toolOutputImages({ content: [text, claudeImage, mcpImage] })).toEqual([
      { mimeType: "image/jpeg", data: "BBBB" },
      { mimeType: "image/png", data: "AAAA" },
    ]);
    expect(toolOutputImages([mcpImage])).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(toolOutputImages(mcpImage)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    const structuredContent = { screenshot: { mimeType: "image/png", width: 728, height: 354 } };
    const content = [text, mcpImage];
    const output = mcpToolResultOutput({ content, structuredContent });
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(output).toEqual({ content, structuredContent });
    expect(mcpToolResultOutput({ content: [text], structuredContent })).toBe(structuredContent);
    expect(mcpToolResultOutput({ content })).toBe(content);
    expect(mcpToolResultOutput({ content: [text], structuredContent: {} })).toEqual([text]);
    expect(mcpToolResultOutput({ content: [text], structuredContent: [] })).toEqual([text]);
  });

  it("skips types the server must not serve inline", () => {
    expect(
      toolOutputImages([
        { ...mcpImage, mimeType: "image/svg+xml" },
        { ...mcpImage, mimeType: "text/html" },
        { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      ]),
    ).toEqual([]);
  });

  it("stops after the first few images", () => {
    const images = toolOutputImages(Array.from({ length: 10_000 }, () => mcpImage));
    expect(images).toHaveLength(MAX_TOOL_OUTPUT_IMAGES);
  });
});

describe("appToolSummaryFromToolItem", () => {
  const toolSource = {
    key: "app:dev.rocketwright.app",
    name: "RocketWright",
    kind: "integration",
  } as const;
  const summary = { "lecturn/summary": "3 candidates" };

  it("reads an app's summary from the result each adapter records, and from the wire form", () => {
    for (const output of [
      { content: [{ type: "text", text: "{}" }], structuredContent: { ok: true }, _meta: summary },
      { [MCP_APP_OUTPUT_KEY]: { attachmentId: "a" }, result: { content: [], _meta: summary } },
    ]) {
      const wire = compactDynamicToolOutput(output);
      expect(wire?._meta).toEqual(summary);
      expect(appToolSummaryFromToolItem({ toolSource, output })).toBe("3 candidates");
      expect(appToolSummaryFromToolItem({ toolSource, output: wire })).toBe("3 candidates");
    }
  });

  it("shows nothing for other tools or a summary that is not one short line", () => {
    const output = { content: [], _meta: summary };
    expect(appToolSummaryFromToolItem({ output })).toBeUndefined();
    expect(
      appToolSummaryFromToolItem({
        toolSource: { ...toolSource, key: "mcp:rocketwright" },
        output,
      }),
    ).toBeUndefined();
    for (const value of ["x".repeat(121), " ", 3]) {
      expect(
        appToolSummaryFromToolItem({ toolSource, output: { _meta: { "lecturn/summary": value } } }),
      ).toBeUndefined();
    }
  });
});
