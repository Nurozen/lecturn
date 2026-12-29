import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AppId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@lecturn/contracts";
import {
  claimServedAppToolResult,
  resetServedAppToolResults,
} from "@lecturn/shared/appToolResults";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter, HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as AppToolInterceptor from "./AppToolInterceptor.ts";

const app = { appId: AppId.make("dev.lecturn.counter"), projectId: ProjectId.make("project-app") };
const appThreadId = ThreadId.make("thread-app");
const plainThreadId = ThreadId.make("thread-plain");

const incrementTool: AppToolInterceptor.AppToolDefinition = {
  name: "ex_increment",
  description: "Adds to the counter.",
  inputSchema: { type: "object", properties: { by: { type: "number" } } },
};

const probe = <const Name extends string>(name: Name) =>
  Tool.make(name, {
    description: "A built-in Lecturn tool.",
    success: Schema.Struct({ ok: Schema.Boolean }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  });
/** One that app threads may use, and one that `APP_THREAD_TOOLS` does not name. */
const ProbeToolkit = Toolkit.make(probe("send_to_user"), probe("undecided"));

interface FakeApp {
  tools: ReadonlyArray<AppToolInterceptor.AppToolDefinition>;
  listFails: boolean;
  readonly calls: Array<{
    readonly threadId: ThreadId;
    readonly appId: string;
    readonly name: string;
    readonly args: unknown;
    readonly meta: unknown;
  }>;
}

const makeFakeApp = (): FakeApp => ({ tools: [incrementTool], listFails: false, calls: [] });

const fakeAppSource = (fake: FakeApp) =>
  AppToolInterceptor.AppToolSource.of({
    listFor: (scope) =>
      fake.listFails
        ? Effect.die("app process crashed")
        : Effect.succeed(scope.app.appId === app.appId ? fake.tools : []),
    call: (scope, name, args, meta) =>
      Effect.sync(() => {
        fake.calls.push({
          threadId: scope.thread.threadId,
          appId: scope.app.appId,
          name,
          args,
          meta,
        });
        const by = (args as { readonly by?: number }).by ?? 1;
        return {
          content: [{ type: "text", text: `count ${by}` }],
          structuredContent: { count: by },
        };
      }),
  });

const makeRegistry = McpSessionRegistry.__testing.make().pipe(
  Effect.provideService(
    HttpServer.HttpServer,
    HttpServer.HttpServer.of({
      address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43124),
      serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
    }),
  ),
  Effect.provideService(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-app-test")),
      getDescriptor: Effect.die("unused"),
    }),
  ),
  Effect.provide(NodeServices.layer),
);

const JsonRpcAnswer = Schema.Struct({
  id: Schema.Number,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const decodeAnswer = Schema.decodeUnknownEffect(JsonRpcAnswer);

/** Serves `/mcp` with one built-in tool and the fake app behind the interceptor. */
const serveMcp = (fake: FakeApp) =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry;
    const issue = (threadId: ThreadId, withApp: boolean) =>
      registry
        .issue({
          threadId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          ...(withApp ? { app } : {}),
        })
        .pipe(Effect.map(({ config }) => config.authorizationHeader));
    const credentials = {
      app: yield* issue(appThreadId, true),
      plain: yield* issue(plainThreadId, false),
    };
    const builtInCalls: Array<string> = [];
    const recordCall = McpToolAccess.reads(() =>
      McpInvocationContext.McpInvocationContext.pipe(
        Effect.tap((scope) => Effect.sync(() => builtInCalls.push(scope.requestNamespace))),
        Effect.as({ ok: true }),
      ),
    );
    const serverLayer = McpHttpServer.layerMcpTransport(
      Layer.merge(
        McpHttpServer.toolkitRegistration(
          ProbeToolkit,
          McpToolAccess.toLayer(ProbeToolkit, {
            send_to_user: recordCall,
            undecided: recordCall,
          }),
        ),
        McpHttpServer.layerToolSearch,
      ),
    ).pipe(
      Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(Layer.succeed(McpSessionRegistry.McpSessionRegistry, registry)),
      Layer.provide(Layer.succeed(AppToolInterceptor.AppToolSource, fakeAppSource(fake))),
    );
    yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.build,
    );
    const httpClient = yield* HttpClient.HttpClient;

    const connect = (authorization: string) =>
      Effect.gen(function* () {
        const headers = { accept: "application/json, text/event-stream", authorization };
        const initialize = yield* httpClient.post("/mcp", {
          headers,
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"app-test","version":"1.0.0"}}}`,
            "application/json",
          ),
        });
        expect(initialize.status).toBe(200);
        const sessionHeaders = {
          ...headers,
          "mcp-session-id": initialize.headers["mcp-session-id"]!,
          "mcp-protocol-version": "2025-06-18",
        };
        let nextId = 2;
        const send = (method: string, params: unknown) =>
          Effect.gen(function* () {
            const response = yield* httpClient.post("/mcp", {
              headers: sessionHeaders,
              body: HttpBody.text(
                JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
                "application/json",
              ),
            });
            expect(response.status).toBe(200);
            // `tool_search` answers as an event stream, after its list_changed notification.
            const body = yield* response.text;
            const [, answer = body] = [...body.matchAll(/^data: (.*)$/gm)].at(-1) ?? [];
            return yield* decodeAnswer(JSON.parse(answer));
          });
        return {
          listToolNames: send("tools/list", {}).pipe(
            Effect.map(({ result }) =>
              (result as { readonly tools: ReadonlyArray<{ readonly name: string }> }).tools.map(
                (tool) => tool.name,
              ),
            ),
          ),
          callTool: (name: string, args: unknown, meta?: Record<string, unknown>) =>
            send("tools/call", {
              name,
              arguments: args,
              ...(meta === undefined ? {} : { _meta: meta }),
            }),
        };
      });

    /** One request of the 2026-07-28 protocol, which has no session. */
    const callStateless = (name: string, args: unknown) =>
      Effect.gen(function* () {
        const response = yield* httpClient.post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            authorization: credentials.app,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": name,
          },
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name,
                arguments: args,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
            }),
            "application/json",
          ),
        });
        return yield* decodeAnswer(yield* response.json);
      });

    return {
      callStateless,
      app: yield* connect(credentials.app),
      plain: yield* connect(credentials.plain),
      builtInCalls,
    };
  });

it.effect("lists an app's tools only to credentials issued for that app's threads", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = makeFakeApp();
      const { app: appThread, plain } = yield* serveMcp(fake);

      expect(yield* appThread.listToolNames).toEqual(["send_to_user", "ex_increment"]);
      expect(yield* plain.listToolNames).toEqual(["send_to_user", "undecided"]);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeCrypto.layer))),
);

it.effect("routes app tool calls to the app with the caller's scope and meta", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = makeFakeApp();
      const { app: appThread, plain, builtInCalls } = yield* serveMcp(fake);
      const meta = { "lecturn/approval": { approved: true, requestId: "request-1" } };

      const answer = yield* appThread.callTool("ex_increment", { by: 2 }, meta);
      expect(answer.result).toEqual({
        content: [{ type: "text", text: "count 2" }],
        structuredContent: { count: 2 },
      });
      expect(fake.calls).toEqual([
        { threadId: appThreadId, appId: app.appId, name: "ex_increment", args: { by: 2 }, meta },
      ]);
      // An ACP agent that reports no result for the call gets the one served here.
      expect(
        claimServedAppToolResult(
          {
            threadId: appThreadId,
            tool: "ex_increment",
            args: { by: 2 },
            callId: "acp-call",
            startedAt: 0,
          },
          yield* Clock.currentTimeMillis,
        ),
      ).toEqual(answer.result);
      resetServedAppToolResults();

      // A plain thread's credential never reaches the app, even by guessing the name.
      const refused = yield* plain.callTool("ex_increment", { by: 3 });
      expect(refused.error?.message).toBe("Tool 'ex_increment' not found");
      expect(fake.calls).toHaveLength(1);

      // Built-in tools still run for app threads.
      const builtIn = yield* appThread.callTool("send_to_user", {});
      expect(builtIn.error).toBeUndefined();
      expect(builtInCalls).toHaveLength(1);
      expect(fake.calls).toHaveLength(1);

      // An app tool the app no longer lists is unknown.
      fake.tools = [];
      const gone = yield* appThread.callTool("ex_increment", {});
      expect(gone.error?.message).toBe("Tool 'ex_increment' not found");
      expect(fake.calls).toHaveLength(1);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeCrypto.layer))),
);

it.effect("refuses an app thread a built-in tool that nobody decided on", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = makeFakeApp();
      const { app: appThread, plain, builtInCalls } = yield* serveMcp(fake);

      const refused = yield* appThread.callTool("undecided", {});
      expect(refused.error?.message).toBe("Tool 'undecided' not found");
      expect(builtInCalls).toEqual([]);
      expect((yield* plain.callTool("undecided", {})).error).toBeUndefined();
      expect(builtInCalls).toHaveLength(1);

      const search = (thread: typeof plain) =>
        thread.callTool("tool_search", { query: "built-in" });
      const names = ({ result }: { readonly result?: unknown }) =>
        (
          result as {
            readonly structuredContent: { readonly tools: ReadonlyArray<{ name: string }> };
          }
        ).structuredContent.tools.map(({ name }) => name);
      expect(names(yield* search(appThread))).toEqual(["send_to_user"]);
      expect(names(yield* search(plain))).toEqual(["send_to_user", "undecided"]);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeCrypto.layer))),
);

it.effect("marks an app's result complete for the protocol version that requires it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { callStateless } = yield* serveMcp(makeFakeApp());

      const builtIn = yield* callStateless("send_to_user", {});
      expect(builtIn.result).toMatchObject({ resultType: "complete" });
      const answer = yield* callStateless("ex_increment", { by: 2 });
      expect(answer.result).toEqual({
        content: [{ type: "text", text: "count 2" }],
        structuredContent: { count: 2 },
        resultType: "complete",
      });
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeCrypto.layer))),
);

it.effect("keeps built-in tools when the app clashes with one or fails to list", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = makeFakeApp();
      const { app: appThread, builtInCalls } = yield* serveMcp(fake);

      fake.tools = [incrementTool, { ...incrementTool, name: "send_to_user" }];
      expect(yield* appThread.listToolNames).toEqual(["send_to_user", "ex_increment"]);
      yield* appThread.callTool("send_to_user", {});
      expect(builtInCalls).toHaveLength(1);
      expect(fake.calls).toEqual([]);

      fake.listFails = true;
      expect(yield* appThread.listToolNames).toEqual(["send_to_user"]);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeCrypto.layer))),
);
