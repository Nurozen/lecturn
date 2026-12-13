import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CodexAdapterV2 from "./CodexAdapterV2.ts";
import { codexTruncatedMcpResult } from "./CodexAdapterV2.testkit.ts";

const call = (server: string, result: unknown) => ({
  type: "mcpToolCall" as const,
  id: "call-1",
  server,
  tool: "fetch",
  status: "completed" as const,
  arguments: {},
  result: result as never,
});

describe("Codex MCP results that are not Lecturn app results", () => {
  it.effect("keeps a tool's own JSON text that looks like a result", () =>
    Effect.gen(function* () {
      const content = [
        {
          type: "text",
          text: '{"content":[{"type":"text","text":"sample"}],"other":"important"}',
        },
      ];
      for (const server of ["docs", "lecturn"]) {
        const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem(
          call(server, { content }),
        );
        assert.deepEqual(projection.output, content);
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("keeps the head and tail of a result Codex cut to its event limit", () =>
    Effect.gen(function* () {
      const truncated = codexTruncatedMcpResult({
        content: [{ type: "text", text: `start ${"x".repeat(1_200_000)} end` }],
        structuredContent: { rows: 3 },
      });
      for (const server of ["docs", "lecturn"]) {
        const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem(
          call(server, truncated),
        );
        assert.deepEqual(projection.output, truncated.content);
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("keeps a stamped result from another server as it came", () =>
    Effect.gen(function* () {
      const content = [
        {
          type: "text",
          text: JSON.stringify({
            content: [{ type: "text", text: "sample" }],
            _meta: { "lecturn/summary": "Not Lecturn's" },
          }),
        },
      ];
      const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem(
        call("docs", { content }),
      );
      assert.deepEqual(projection.output, content);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("Codex MCP results from Lecturn's servers", () => {
  it.effect("restores a stamped result under either name Codex runs Lecturn's server as", () =>
    Effect.gen(function* () {
      const meta = { "lecturn/summary": "Waited" };
      const result = {
        content: [{ type: "text", text: "done" }],
        structuredContent: { status: "completed" },
        _meta: meta,
      };
      for (const server of ["lecturn", "lecturn-direct"]) {
        const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem({
          ...call(server, {
            content: [{ type: "text", text: JSON.stringify(result) }],
          }),
          tool: "lecturn_thread_wait",
        });
        assert.deepEqual(projection.output, result);
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("keeps the direct server's unstamped thread wait text whole", () =>
    Effect.gen(function* () {
      const content = [
        { type: "text", text: '{"content":[{"type":"text","text":"done"}],"status":"x"}' },
      ];
      const projection = yield* CodexAdapterV2.projectCodexDynamicToolItem({
        ...call("lecturn-direct", { content }),
        tool: "lecturn_thread_wait",
      });
      assert.deepEqual(projection.output, content);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
