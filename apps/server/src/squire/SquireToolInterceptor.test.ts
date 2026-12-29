// @effect-diagnostics globalJsonInEffect:off
import { NodeHttpServer } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, SquireId, ThreadId } from "@lecturn/contracts";
import type { McpProviderSessionConfig } from "@lecturn/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as SquireTools from "./SquireTools.ts";
import { SQUIRE_TOOL_NAMES } from "./squireToolNames.ts";
import { connectMcp, serveBoundMcp } from "./testkit/boundMcp.ts";

const squireId = SquireId.make("squire-interceptor");
const homeThreadId = ThreadId.make("thread-squire-interceptor-home");
const normalThreadId = ThreadId.make("thread-squire-interceptor-ordinary");
const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const externalToken = "external-client-token";
const externalScope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-squire-bound-mcp"),
  capabilities: new Set(["orchestration", "worktree", "pull-requests"]),
  issuedAt: 0,
  requestNamespace: "client-external",
  thread: undefined,
  client: { sessionId: "client-session", label: "External", access: "full-access" },
};

const ALL_SQUIRE_TOOLS = [...new Set([...SQUIRE_TOOL_NAMES.squire, ...SQUIRE_TOOL_NAMES.lead])];
/** Role tools only a Squire has; the page tools are every agent's, locked for a Squire. */
const SQUIRE_ONLY_TOOLS = ALL_SQUIRE_TOOLS.filter((name) => name.startsWith("squire_"));

interface StubCall {
  readonly caller: SquireTools.SquireToolCaller;
  readonly name: string;
  readonly args: unknown;
}

/** Answers every role tool; `refuse: true` in the arguments returns a tool-level refusal. */
const makeStub = () => {
  const calls: Array<StubCall> = [];
  const service = SquireTools.SquireTools.of({
    definitions: (role) =>
      SQUIRE_TOOL_NAMES[role].map((name) => ({
        name,
        description: `Stub ${name}.`,
        inputSchema: { type: "object", properties: {}, additionalProperties: true },
      })),
    call: (caller, name, args) =>
      Effect.sync(() => {
        calls.push({ caller, name, args });
        const refused = (args as { readonly refuse?: boolean } | undefined)?.refuse === true;
        return refused
          ? { isError: true, text: `Refused ${name}.` }
          : {
              isError: false,
              text: `Stub answered ${name}.`,
              structuredContent: { tool: name },
              ...(name === "html_preview"
                ? { image: { data: "iVBORw0KGgo=", mimeType: "image/png" } }
                : {}),
            };
      }),
  });
  return { calls, service };
};

const isGateRefusal = (answer: Record<string, unknown> | undefined) =>
  String((answer?.error as { message?: unknown } | undefined)?.message ?? "").endsWith(
    "is not available on this thread.",
  );

type ToolResult = {
  readonly isError?: boolean;
  readonly content?: ReadonlyArray<{
    readonly type: string;
    readonly text?: string;
    readonly data?: string;
    readonly mimeType?: string;
  }>;
  readonly structuredContent?: unknown;
};

const withBound = <A, E>(
  options: { readonly squireEnabled: boolean; readonly withTools: boolean },
  body: (
    bound: Effect.Success<ReturnType<typeof serveBoundMcp>>,
    stub: ReturnType<typeof makeStub>,
  ) => Effect.Effect<A, E>,
) => {
  const stub = makeStub();
  return Effect.scoped(
    Effect.flatMap(
      serveBoundMcp({
        squireEnabled: options.squireEnabled,
        squireTools: options.withTools ? stub.service : undefined,
        externalClient: { token: externalToken, scope: externalScope },
      }),
      (bound) => body(bound, stub),
    ),
  ).pipe(Effect.provide(NodeHttpServer.layerTest));
};

const externalConfig = (normal: McpProviderSessionConfig): McpProviderSessionConfig => ({
  ...normal,
  authorizationHeader: `Bearer ${externalToken}`,
});

/** Every tool the production `/mcp` registers, as an ordinary thread lists it. */
const listRegistered = (normal: McpProviderSessionConfig) =>
  promise(async () => (await connectMcp(normal)).listToolNames());

describe("SquireToolInterceptor on the bound /mcp", () => {
  it.live.each(["squire", "lead"] as const)(
    "a %s credential lists and calls only its role allowlist",
    (role) =>
      withBound({ squireEnabled: true, withTools: true }, (bound, stub) =>
        Effect.gen(function* () {
          const registered = yield* listRegistered(yield* bound.issueNormal(normalThreadId));
          assert.isAbove(registered.length, 20);
          const roleTools: ReadonlyArray<string> = SQUIRE_TOOL_NAMES[role];

          const config = yield* bound.issueSquire({ threadId: homeThreadId, squireId, role });
          const client = yield* promise(() => connectMcp(config));
          assert.deepEqual(
            [...(yield* promise(() => client.listToolNames()))].sort(),
            [...roleTools].sort(),
          );

          for (const name of roleTools) {
            const { answer } = yield* promise(() => client.callTool(name, { probe: name }));
            const result = answer?.result as ToolResult | undefined;
            assert.isFalse(result?.isError, `${name}: ${JSON.stringify(answer)}`);
            assert.equal(result?.content?.[0]?.text, `Stub answered ${name}.`);
            assert.deepEqual(result?.structuredContent, { tool: name });
          }
          // The role's page tools replace the registered ones of the same name.
          const listed = (yield* promise(() => client.request("tools/list"))).answer?.result as
            | {
                readonly tools: ReadonlyArray<{
                  readonly name: string;
                  readonly description: string;
                }>;
              }
            | undefined;
          for (const name of ["html_render", "html_preview"]) {
            assert.deepEqual(
              listed?.tools.filter((tool) => tool.name === name).map((tool) => tool.description),
              [`Stub ${name}.`],
            );
          }
          const preview = yield* promise(() => client.callTool("html_preview", {}));
          assert.deepEqual((preview.answer?.result as ToolResult | undefined)?.content?.[1], {
            type: "image",
            data: "iVBORw0KGgo=",
            mimeType: "image/png",
          });
          stub.calls.pop();
          assert.deepEqual(
            stub.calls,
            roleTools.map((name) => ({
              caller: { squireId, role, threadId: homeThreadId },
              name,
              args: { probe: name },
            })),
          );

          // Only the protocol version that requires `resultType` gets it.
          const versioned = yield* promise(() =>
            client.post(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: roleTools[0], arguments: {} },
              }),
              "2026-07-28",
            ),
          );
          assert.propertyVal(versioned.messages[0]?.result, "resultType", "complete");
          stub.calls.pop();
          assert.notProperty(preview.answer?.result, "resultType");

          // A refusal is a tool result the model reads, not a protocol error.
          const refused = yield* promise(() => client.callTool(roleTools[0]!, { refuse: true }));
          const refusedResult = refused.answer?.result as ToolResult | undefined;
          assert.isTrue(refusedResult?.isError);
          assert.equal(refusedResult?.content?.[0]?.text, `Refused ${roleTools[0]}.`);

          const callsBefore = stub.calls.length;
          const outside = [
            ...registered.filter((name) => !roleTools.includes(name)),
            ...ALL_SQUIRE_TOOLS.filter((name) => !roleTools.includes(name)),
          ];
          for (const name of outside) {
            const { answer } = yield* promise(() => client.callTool(name, {}));
            assert.isTrue(isGateRefusal(answer), `${role} ${name}: ${JSON.stringify(answer)}`);
          }
          assert.equal(stub.calls.length, callsBefore);
        }),
      ),
  );

  it.live("ordinary thread and external client credentials see and reach no Squire tool", () =>
    withBound({ squireEnabled: true, withTools: true }, (bound, stub) =>
      Effect.gen(function* () {
        const normal = yield* bound.issueNormal(normalThreadId);
        for (const config of [normal, externalConfig(normal)]) {
          const client = yield* promise(() => connectMcp(config));
          const names = yield* promise(() => client.listToolNames());
          assert.include(names, "lecturn_thread_list");
          assert.isEmpty(names.filter((name) => name.startsWith("squire_")));
          for (const name of SQUIRE_ONLY_TOOLS) {
            const { answer } = yield* promise(() => client.callTool(name, {}));
            assert.isDefined(answer?.error, `${name}: ${JSON.stringify(answer)}`);
            assert.isUndefined(answer?.result);
          }
        }
        assert.deepEqual(stub.calls, []);
      }),
    ),
  );

  it.live.each([
    ["switch off, tools present", { squireEnabled: false, withTools: true }],
    ["switch off, tools absent", { squireEnabled: false, withTools: false }],
  ] as const)("with the %s, a Squire credential lists and calls nothing", ([, options]) =>
    withBound(options, (bound, stub) =>
      Effect.gen(function* () {
        for (const role of ["squire", "lead"] as const) {
          const config = yield* bound.issueSquire({ threadId: homeThreadId, squireId, role });
          const client = yield* promise(() => connectMcp(config));
          assert.deepEqual(yield* promise(() => client.listToolNames()), []);
          for (const name of ALL_SQUIRE_TOOLS) {
            const { answer } = yield* promise(() => client.callTool(name, {}));
            assert.isTrue(isGateRefusal(answer), `${role} ${name}: ${JSON.stringify(answer)}`);
          }
        }
        assert.deepEqual(stub.calls, []);
      }),
    ),
  );
});
