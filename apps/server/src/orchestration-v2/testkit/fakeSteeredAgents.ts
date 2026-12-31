import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunResult, SteerAckOutcome } from "@cursor/sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ClaudeSettings,
  CodexSettings,
  GithubCopilotSettings,
  ProviderInstanceId,
} from "@lecturn/contracts";
import { AcpRegistryCatalog } from "@lecturn/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@lecturn/provider-acp-registry/settings";
import { makeAcpRegistryAdapterV2 } from "@lecturn/provider-acp-registry/testing";
import * as AcpSessionRuntime from "@lecturn/provider-acp/server/AcpSessionRuntime";
import * as IdAllocator from "@lecturn/provider-core/server/IdAllocator";
import type * as McpProviderSessions from "@lecturn/provider-core/server/McpProviderSessions";
import type { ProviderAdapterV2 } from "@lecturn/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@lecturn/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@lecturn/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@lecturn/provider-core/server/ProviderHost";
import * as CursorAgentSdk from "@lecturn/provider-cursor/server/CursorAgentSdk";
import { makeCursorAdapterV2 } from "@lecturn/provider-cursor/testing";
import { FxSettings } from "@lecturn/provider-fx/settings";
import { makeFxAdapterV2 } from "@lecturn/provider-fx/testing";
import { GrokSettings } from "@lecturn/provider-grok/settings";
import { makeGrokAdapterV2 } from "@lecturn/provider-grok/testing";
import { KiroSettings } from "@lecturn/provider-kiro/settings";
import { makeKiroAdapterV2 } from "@lecturn/provider-kiro/testing";
import { makeMuseAdapterV2 } from "@lecturn/provider-muse/server";
import { MuseSettings } from "@lecturn/provider-muse/settings";
import { OpenCodeAdapterV2Driver } from "@lecturn/provider-opencode/server";
import * as OpenCodeRuntime from "@lecturn/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Adapter from "@lecturn/provider-opencode/server/v2/adapter";
import * as OpenCode2Client from "@lecturn/provider-opencode/server/v2/OpenCode2Client";
import * as OpenCode2Server from "@lecturn/provider-opencode/server/v2/OpenCode2Server";
import { PiAdapterV2Driver } from "@lecturn/provider-pi/server";
import { resolveSelfInvocation } from "@lecturn/shared/nodeRuntime";
import { MspError } from "@muse-code/sdk";
import * as Cause from "effect/Cause";
import type * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as PortScanner from "../../preview/PortScanner.ts";
import * as ServerConfig from "../../config.ts";
import { makeAntigravityAdapterV2 } from "../Adapters/AntigravityAdapterV2.ts";
import { makeClaudeAdapterV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as CodexAdapterV2 from "../Adapters/CodexAdapterV2.ts";
import { makeCopilotAdapterV2 } from "../Adapters/CopilotAdapterV2.ts";
import { makeReplayServerConfig } from "./ProviderReplayHarness.ts";

/** What a test tells a fake agent, and what the agent tells the test. */
export interface AgentDesk {
  readonly cwd: string;
  /** Records a message the agent was handed, whether it then takes or refuses it. */
  readonly hand: (text: string) => void;
  /** Until the test ends the turn, a prompt stays unanswered. Afterwards it is answered at once. */
  readonly holdsPrompts: () => boolean;
  readonly steer: "queued" | "refused" | "answer lost";
}

/** What a test provides. */
export type FakeAgentServices =
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | Path.Path
  | ProviderHost.ProviderHost
  | SecureRandom.SecureRandom;
type FakeAdapter = Effect.Effect<
  ProviderAdapterV2["Service"],
  never,
  FakeAgentServices | Scope.Scope
>;

/** The real adapter in front of an agent that lives in this process. */
export interface FakeAgent {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly adapter: FakeAdapter;
  readonly completes: () => void;
  readonly fails: () => void;
  readonly aborts: () => void;
  readonly exits: () => void;
  /** The model reads the steer. An agent whose answer already means that does nothing here. */
  readonly readsSteer: () => void;
}

type Json = Record<string, any>;
const parse = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Any)),
);
const stringify = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const instance = (id: string) => ProviderInstanceId.make(id);
const loggers = Layer.succeed(
  ProviderEventLoggers.ProviderEventLoggers,
  ProviderEventLoggers.NoOpProviderEventLoggers,
);

/** A command line agent that speaks one JSON record a line. */
const lineProcesses = (
  onStart: () => void,
  onRecord: (record: Json, emit: (record: Json) => void) => void,
) => {
  let exit = () => {};
  const spawner = ChildProcessSpawner.make(() =>
    Effect.gen(function* () {
      onStart();
      const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exitCode = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const end = (code: number) => {
        Deferred.doneUnsafe(exitCode, Effect.succeed(ChildProcessSpawner.ExitCode(code)));
        Queue.endUnsafe(stdout);
      };
      exit = () => end(1);
      const emit = (record: Json) =>
        void Queue.offerUnsafe(stdout, new TextEncoder().encode(`${stringify(record)}\n`));
      let buffer = "";
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(999_999_999),
        exitCode: Deferred.await(exitCode),
        isRunning: Effect.map(Deferred.isDone(exitCode), (done) => !done),
        kill: () => Effect.sync(() => end(0)),
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: Uint8Array) =>
          Effect.sync(() => {
            buffer += new TextDecoder().decode(chunk);
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) if (line.trim() !== "") onRecord(parse(line), emit);
          }),
        ),
        stdout: Stream.fromQueue(stdout),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { spawner, exits: () => exit() };
};

const claudeSettings = Schema.decodeSync(ClaudeSettings)({});
const codexSettings = Schema.decodeSync(CodexSettings)({});
const museSettings = Schema.decodeSync(MuseSettings)({ enabled: true });
const kiroSettings = Schema.decodeSync(KiroSettings)({ enabled: true });
const grokSettings = Schema.decodeSync(GrokSettings)({});
const copilotSettings = Schema.decodeSync(GithubCopilotSettings)({});
const fxSettings = Schema.decodeSync(FxSettings)({});
const acpRegistrySettings = Schema.decodeSync(AcpRegistrySettings)({
  agentId: "fake",
  authMethodId: "fake",
});
const claude = (desk: AgentDesk): FakeAgent => {
  const model = "claude-sonnet-4-6";
  const session = "fake-claude";
  let messages: Queue.Queue<SDKMessage, Cause.Done> | undefined;
  let prompt: SDKUserMessage | undefined;
  let steer: SDKUserMessage | undefined;
  let read = false;
  const say = (value: Json) =>
    void Queue.offerUnsafe(messages!, { session_id: session, ...value } as unknown as SDKMessage);
  const result = (fields: Json) =>
    say({
      type: "result",
      subtype: "success",
      uuid: `result-${prompt?.uuid}`,
      // An old Claude never says which prompt it answers.
      user_message_uuid: desk.steer === "answer lost" ? undefined : prompt?.uuid,
      is_error: false,
      num_turns: 1,
      result: "ok",
      stop_reason: "end_turn",
      terminal_reason: "completed",
      permission_denials: [],
      duration_ms: 1,
      duration_api_ms: 1,
      total_cost_usd: 0,
      usage: { input_tokens: 1, output_tokens: 1 },
      modelUsage: {},
      ...fields,
    });
  const steerIs = (state: string) =>
    say({
      type: "command_lifecycle",
      command_uuid: steer?.uuid,
      state,
      uuid: `${state}-${steer?.uuid}`,
    });
  const cut = (fields: Json) => result({ subtype: "error_during_execution", ...fields });
  return {
    instanceId: instance("claudeAgent"),
    model,
    adapter: Effect.gen(function* () {
      return yield* makeClaudeAdapterV2({
        instanceId: instance("claudeAgent"),
        settings: claudeSettings,
        environment: {},
        attachmentsDir: desk.cwd,
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
        queryRunner: {
          allocateSessionId: Effect.succeed(session),
          open: () =>
            Effect.gen(function* () {
              const opened = yield* Queue.unbounded<SDKMessage, Cause.Done>();
              messages = opened;
              prompt = undefined;
              return {
                messages: Stream.fromQueue(opened),
                offer: (message: SDKUserMessage) =>
                  Effect.sync(() => {
                    if (prompt !== undefined && desk.holdsPrompts()) {
                      steer = message;
                      desk.hand(stringify(message.message.content));
                      if (desk.steer === "refused") steerIs("discarded");
                      return;
                    }
                    prompt = message;
                    desk.hand(stringify(message.message.content));
                    if (!desk.holdsPrompts()) result({});
                  }),
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.die("unexpected permission rules read"),
                stopTask: () => Effect.void,
                interrupt: Effect.sync(() =>
                  cut({ terminal_reason: "aborted_streaming", errors: [] }),
                ),
                close: Effect.sync(() => void Queue.endUnsafe(opened)),
              };
            }),
          forkSession: () => Effect.die("unused"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
    }),
    // Claude answers a steer it has not read yet right after its result.
    completes: () => {
      result({});
      if (steer === undefined || read || desk.steer !== "queued") return;
      steerIs("started");
      result({ uuid: `result-${steer.uuid}`, user_message_uuid: steer.uuid });
    },
    fails: () =>
      result({
        is_error: true,
        api_error_status: 529,
        terminal_reason: "api_error",
        result: "API Error: 529 Overloaded",
      }),
    // After a steer, "aborted_streaming" would only cut the answer before it.
    aborts: () => cut({ terminal_reason: undefined, errors: ["The request was cancelled."] }),
    exits: () => void Queue.endUnsafe(messages!),
    readsSteer: () => {
      read = true;
      steerIs("started");
    },
  };
};

const codex = (desk: AgentDesk): FakeAgent => {
  const threadId = "fake-codex";
  let turns = 0;
  let send: (record: Json) => void = () => {};
  const ended = (status: string, error: Json | null = null) =>
    send({
      method: "turn/completed",
      params: {
        threadId,
        turn: {
          id: `turn-${turns}`,
          items: [],
          itemsView: "summary",
          status,
          error,
          startedAt: 1,
          completedAt: 2,
          durationMs: 1,
        },
      },
    });
  const thread = {
    id: threadId,
    sessionId: threadId,
    forkedFromId: null,
    parentThreadId: null,
    projectId: null,
    preview: "",
    ephemeral: false,
    modelProvider: "openai",
    createdAt: 1,
    updatedAt: 1,
    status: { type: "idle" },
    path: null,
    cwd: desk.cwd,
    cliVersion: "0.156.1",
    source: "appServer",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
  };
  const nothing = () => {};
  const agent = lineProcesses(nothing, (record, emit) => {
    send = emit;
    const reply = (result: Json) => emit({ id: record["id"], result });
    const texts = () => record["params"].input.map((part: Json) => part["text"]).join("\n");
    switch (record["method"]) {
      case "initialize":
        return reply({
          userAgent: "codex/0.156.1",
          codexHome: desk.cwd,
          platformFamily: "unix",
          platformOs: "linux",
        });
      case "config/read":
        return reply({ config: {}, origins: {} });
      case "thread/start":
      case "thread/resume":
        return reply({
          thread,
          model: "gpt-6-luna",
          modelProvider: "openai",
          serviceTier: null,
          cwd: desk.cwd,
          instructionSources: [],
          approvalPolicy: "never",
          approvalsReviewer: "user",
          sandbox: { type: "dangerFullAccess" },
          reasoningEffort: null,
        });
      case "thread/read":
        return reply({ thread });
      case "turn/start":
        turns += 1;
        reply({
          turn: {
            id: `turn-${turns}`,
            items: [],
            itemsView: "notLoaded",
            status: "inProgress",
            error: null,
            startedAt: null,
            completedAt: null,
            durationMs: null,
          },
        });
        desk.hand(texts());
        if (!desk.holdsPrompts()) ended("completed");
        return;
      case "turn/steer":
        if (desk.steer === "refused") {
          emit({
            id: record["id"],
            error: { code: -32600, message: "no active turn to steer" },
          });
        } else if (desk.steer === "queued") {
          reply({ turnId: `turn-${turns}` });
        }
        return desk.hand(texts());
      case "turn/interrupt":
        reply({});
        return ended("interrupted");
      default:
        if (record["id"] !== undefined) reply({});
    }
  });
  return {
    instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
    model: "gpt-6-luna",
    adapter: CodexAdapterV2.createCodexAdapterV2({
      instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
      displayName: undefined,
      environment: [],
      enabled: true,
      config: codexSettings,
    }).pipe(
      Effect.provide(
        CodexAdapterV2.layerAppServerClientFactory.pipe(
          Layer.provideMerge(Layer.merge(loggers, PortScanner.layerTest)),
          Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, agent.spawner)),
        ),
      ),
      Effect.provideServiceEffect(ServerConfig.ServerConfig, makeReplayServerConfig("fake-codex")),
      Effect.orDie,
    ),
    completes: () => ended("completed"),
    fails: () => ended("failed", { message: "The model is overloaded.", codexErrorInfo: null }),
    aborts: () => ended("interrupted"),
    exits: agent.exits,
    readsSteer: () => {},
  };
};

/** A slow Pi answers the first prompt only when the test goes on; it can still refuse it then. */
const pi =
  (speed: "quick" | "slow") =>
  (desk: AgentDesk): FakeAgent => {
    let send: (record: Json) => void = () => {};
    let running = false;
    let firstAnswer: Json | undefined;
    // A Pi that still runs gives every answer in the end.
    let lateAnswer: Json | undefined;
    const userMessage = () => send({ type: "message_start", message: { role: "user" } });
    const begin = () => {
      if (firstAnswer === undefined) return;
      send({ ...firstAnswer, data: { disposition: "started" } });
      firstAnswer = undefined;
      send({ type: "agent_start" });
      userMessage();
    };
    const settle = (aborted: boolean) => {
      begin();
      running = false;
      if (lateAnswer !== undefined) send(lateAnswer);
      lateAnswer = undefined;
      send({ type: "agent_settled", aborted });
    };
    const readsSteer = () => {
      begin();
      userMessage();
    };
    const starts = () => {
      running = false;
      firstAnswer = undefined;
      lateAnswer = undefined;
    };
    const agent = lineProcesses(starts, (record, emit) => {
      send = emit;
      const answer = { type: "response", id: record["id"], command: record["type"], success: true };
      const text = String(record["message"] ?? "");
      if (record["type"] === "prompt" && !text.startsWith("/")) {
        desk.hand(text);
        if (!running) {
          running = true;
          firstAnswer = answer;
          if (speed === "quick") begin();
          if (!desk.holdsPrompts()) settle(false);
        } else if (desk.steer === "refused") {
          emit({ ...answer, success: false, error: "Token refresh failed" });
        } else {
          const queued = { ...answer, data: { disposition: "queued" } };
          if (desk.steer === "queued") emit(queued);
          else lateAnswer = queued;
        }
        return;
      }
      const data = {
        get_state: {
          sessionFile: "/fake/pi/session.jsonl",
          sessionId: "fake-pi",
          isStreaming: running,
          isCompacting: false,
          pendingMessageCount: 0,
          thinkingLevel: "high",
          model: null,
        },
        get_entries: { entries: [], leafId: null },
        get_available_models: { models: [] },
        get_messages: { messages: [] },
        prompt: { disposition: "handled" },
        new_session: { cancelled: false },
        switch_session: { cancelled: false },
        clear_queue: { steering: running ? ["Message steer"] : [], followUp: [] },
      }[String(record["type"])];
      if (typeof record["id"] === "string") emit({ ...answer, data: data ?? {} });
      if (record["type"] === "abort" && running) settle(true);
    });
    return {
      instanceId: instance("pi"),
      model: "default",
      adapter: PiAdapterV2Driver.create({
        instanceId: instance("pi"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: PiAdapterV2Driver.defaultConfig(),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, agent.spawner),
        Effect.provide(loggers),
        Effect.orDie,
      ),
      // Pi reads its queue before it completes.
      completes: () => {
        readsSteer();
        settle(false);
      },
      fails: () => {
        if (firstAnswer !== undefined) {
          send({ ...firstAnswer, success: false, error: "Token refresh failed" });
          firstAnswer = undefined;
        } else {
          const message = { role: "assistant", stopReason: "error", errorMessage: "Overloaded" };
          send({ type: "message_end", message: { ...message, content: [] } });
        }
        settle(false);
      },
      aborts: () => settle(true),
      exits: agent.exits,
      readsSteer,
    };
  };

/** Every ACP agent: one JSON-RPC process, and each provider's own way to steer. */
const acpProcess = (desk: AgentDesk) => {
  const sessionId = "fake-acp";
  let send: (record: Json) => void = () => {};
  let prompts: Json[] = [];
  const update = (update: Json) =>
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  const answerPrompts = (fields: Json) => {
    for (const { id } of prompts.splice(0)) send({ jsonrpc: "2.0", id, ...fields });
  };
  const steered = (text: string, id: unknown, result: Json) => {
    if (desk.steer === "refused") {
      send({ jsonrpc: "2.0", id, error: { code: -32602, message: "No prompt is running." } });
    } else if (desk.steer === "queued") {
      send({ jsonrpc: "2.0", id, result });
    }
    desk.hand(text);
  };
  const starts = () => {
    prompts = [];
  };
  const agent = lineProcesses(starts, (record, emit) => {
    send = emit;
    const { id, method, params } = record;
    const reply = (result: Json) => emit({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize":
        return reply({
          protocolVersion: 1,
          agentInfo: { name: "fake", version: "1.5.0" },
          agentCapabilities: { loadSession: true },
          authMethods: [{ id: "fake", name: "Fake" }],
        });
      case "session/new":
      case "session/load":
        return reply({
          sessionId,
          modes: {
            currentModeId: "default",
            availableModes: ["default", "full-access"].map((id) => ({ id, name: id })),
          },
        });
      case "session/prompt": {
        const text = params.prompt.map((block: Json) => block["text"] ?? "").join("\n");
        const steer = prompts.length > 0;
        if (steer && desk.steer === "refused") {
          emit({ jsonrpc: "2.0", id, error: { code: -32602, message: "A prompt is running." } });
        } else {
          prompts = [...prompts, { id }];
          // Kiro takes no steer before its prompt shows a sign of life.
          const content = { type: "text", text: "Working." };
          update({ sessionUpdate: "agent_thought_chunk", content });
        }
        desk.hand(text);
        if (!desk.holdsPrompts()) answerPrompts({ result: { stopReason: "end_turn" } });
        return;
      }
      case "session/cancel":
        return answerPrompts({ result: { stopReason: "cancelled" } });
      case "_session/steer":
        return steered(params.message, id, { queued: true, messageId: "fake-steer" });
      case "_x.ai/interject":
        return steered(params.text, id, { result: { status: "queued" } });
      default:
        if (id !== undefined) reply({});
    }
  });
  const makeRuntime = (
    input: Omit<AcpSessionRuntime.AcpSessionRuntimeOptions, "clientInfo" | "mcpServers" | "spawn">,
  ) =>
    Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        // The fake process has no real process id to signal.
        ownDetachedProcessGroup: false,
        ownDescendantProcessGroups: false,
        mcpServers: [],
        clientInfo: { name: "lecturn", version: "0.0.0" },
        spawn: { command: "fake-agent", args: [], cwd: desk.cwd },
        authMethodId: "fake",
      }).pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, agent.spawner),
            NodeCrypto.layer,
          ),
        ),
      ),
    ).pipe(
      Effect.flatMap((context) =>
        Effect.provide(Effect.service(AcpSessionRuntime.AcpSessionRuntime), context),
      ),
      Effect.map((runtime) => ({ ...runtime, terminateProcessGroup: Effect.sync(agent.exits) })),
    );
  return {
    makeRuntime,
    completes: () => answerPrompts({ result: { stopReason: "end_turn" } }),
    fails: () => answerPrompts({ error: { code: -32603, message: "The model is overloaded." } }),
    aborts: () => answerPrompts({ result: { stopReason: "cancelled" } }),
    exits: agent.exits,
    readsSteer: () =>
      update({
        sessionUpdate: "session_info_update",
        _meta: { kiro: { kind: "steering_injected", messageId: "fake-steer" } },
      }),
  };
};

const acp =
  (
    id: string,
    make: (common: {
      readonly instanceId: ProviderInstanceId;
      readonly environment: {};
      readonly selfInvocation: Effect.Success<ReturnType<typeof resolveSelfInvocation>>;
      readonly makeRuntime: ReturnType<typeof acpProcess>["makeRuntime"];
    }) => FakeAdapter,
    model = "default",
  ) =>
  (desk: AgentDesk): FakeAgent => {
    const { makeRuntime, ...acts } = acpProcess(desk);
    return {
      ...acts,
      instanceId: instance(id),
      model,
      adapter: resolveSelfInvocation().pipe(
        Effect.flatMap((selfInvocation) =>
          make({ instanceId: instance(id), environment: {}, selfInvocation, makeRuntime }),
        ),
      ),
    };
  };

const cursor = (desk: AgentDesk): FakeAgent => {
  const agentId = "fake-cursor";
  let runs = 0;
  let finish = (_result: Effect.Effect<RunResult, CursorAgentSdk.CursorAgentSdkRunnerError>) => {};
  let answer = (
    _outcome: Effect.Effect<SteerAckOutcome, CursorAgentSdk.CursorAgentSdkRunnerError>,
  ) => {};
  const lost = (method: string) =>
    Effect.fail(new CursorAgentSdk.CursorAgentSdkRunnerError({ method, cause: "connection lost" }));
  const ended = (status: RunResult["status"]) =>
    finish(
      Effect.succeed({
        id: `run-${runs}`,
        requestId: `request-${runs}`,
        status,
        result: status === "error" ? "The model is overloaded." : "ok",
        model: { id: "composer-2.5" },
        durationMs: 1,
      }),
    );
  return {
    instanceId: instance("cursor"),
    model: "composer-2.5",
    adapter: makeCursorAdapterV2({
      instanceId: instance("cursor"),
      environment: { HOME: desk.cwd },
    }).pipe(
      Effect.provideService(CursorAgentSdk.CursorAgentSdkRunner, {
        assertComplete: Effect.void,
        open: () =>
          Effect.succeed({
            agentId,
            listMessages: Effect.succeed([]),
            close: Effect.void,
            send: ({ message }) =>
              Effect.gen(function* () {
                runs += 1;
                const result = yield* Deferred.make<
                  RunResult,
                  CursorAgentSdk.CursorAgentSdkRunnerError
                >();
                const answered = yield* Deferred.make<
                  SteerAckOutcome,
                  CursorAgentSdk.CursorAgentSdkRunnerError
                >();
                finish = (exit) => void Deferred.doneUnsafe(result, exit);
                answer = (exit) => void Deferred.doneUnsafe(answered, exit);
                desk.hand(typeof message === "string" ? message : message.text);
                if (!desk.holdsPrompts()) ended("finished");
                return {
                  agentId,
                  runId: `run-${runs}`,
                  wait: Deferred.await(result),
                  cancel: Effect.sync(() => ended("cancelled")),
                  steer: (text: string) =>
                    Effect.suspend(() => {
                      desk.hand(text);
                      if (desk.steer === "refused") answer(Effect.succeed("revert_to_followup"));
                      if (desk.steer === "answer lost") answer(lost("run.steer"));
                      return Deferred.await(answered);
                    }),
                };
              }),
          }),
      }),
    ),
    // At its normal end Cursor gives back what its run did not read.
    completes: () => {
      answer(Effect.succeed("revert_to_followup"));
      ended("finished");
    },
    fails: () => ended("error"),
    aborts: () => ended("cancelled"),
    exits: () => {
      answer(lost("run.steer"));
      finish(lost("run.wait"));
    },
    readsSteer: () => answer(Effect.succeed("complete_delivered")),
  };
};

const muse = (desk: AgentDesk): FakeAgent => {
  const model = "muse-spark-1.3-contributor";
  let sessionId = "";
  let ids = 0;
  let turnId = "";
  let notify: (notification: any) => void = () => {};
  let exits = () => {};
  const ended = (terminal: string, fields: Json = {}) =>
    notify({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: { sessionId, turnId, terminal, ...fields },
    });
  return {
    instanceId: instance("muse"),
    model,
    adapter: makeMuseAdapterV2({
      instanceId: instance("muse"),
      settings: museSettings,
      environment: {},
      createHost: async () => {
        let close = () => {};
        const closed = new Promise<void>((done) => {
          close = done;
        });
        const respond = async (method: string, params: Json, commandId?: string): Promise<Json> => {
          const text = () => params["input"].map((part: Json) => part["text"] ?? "").join("\n");
          switch (method) {
            case "session/start":
            case "session/resume":
            case "session/read":
              sessionId = String(params["sessionId"]);
              return {
                session: { sessionId, modelId: model, activeTurnId: null },
                history: { items: [] },
              };
            case "turn/start":
              turnId = String(commandId);
              desk.hand(text());
              if (!desk.holdsPrompts()) queueMicrotask(() => ended("completed"));
              return { turnId };
            case "turn/steer":
              desk.hand(text());
              if (desk.steer === "answer lost") throw new Error("The connection closed.");
              if (desk.steer === "refused") {
                throw new MspError({
                  code: -32000,
                  message: "The turn is over.",
                  data: { kind: "commandRejected" },
                });
              }
              return { turnId };
            case "turn/interrupt":
              queueMicrotask(() => ended("cancelled"));
              return {};
            default:
              return {};
          }
        };
        exits = close;
        return {
          connection: {
            mintCommandId: () => `fake-muse-${(ids += 1)}`,
            command: (method, params, options) => respond(method, params, options?.commandId),
            request: (method, params = {}) => respond(method, params),
            onNotification: (handler) => {
              notify = handler;
            },
            onProtocolError: () => {},
            onServerRequest: () => {},
            closed,
          },
          initializeResult: { grantedCapabilities: [] },
          exited: closed.then(() => ({ code: 1, signal: null })),
          close: async () => close(),
        };
      },
    }),
    completes: () => ended("completed"),
    fails: () =>
      ended("failed", { error: { kind: "modelError", message: "Overloaded", retryable: false } }),
    aborts: () => ended("cancelled"),
    exits: () => exits(),
    readsSteer: () => {},
  };
};

const openCode = (desk: AgentDesk): FakeAgent => {
  const sessionID = "ses_fake";
  let events: Queue.Queue<Json, Cause.Done> | undefined;
  let busy = false;
  let exits = () => {};
  const say = (type: string, properties: Json) =>
    void Queue.offerUnsafe(events!, { type, properties: { sessionID, ...properties } });
  const idle = () => {
    busy = false;
    say("session.status", { status: { type: "idle" } });
  };
  const error = (name: string) => {
    say("session.error", { error: { name, data: { message: "The model is overloaded." } } });
    idle();
  };
  const session = { id: sessionID, title: "Fake", time: { created: 1, updated: 1 } };
  const client = {
    event: {
      subscribe: async () => {
        events = Effect.runSync(Queue.unbounded<Json, Cause.Done>());
        return { stream: Stream.toAsyncIterable(Stream.fromQueue(events)) };
      },
    },
    session: {
      create: async () => ({ data: session }),
      get: async () => ({ data: session }),
      status: async () => ({ data: { [sessionID]: { type: busy ? "busy" : "idle" } } }),
      children: async () => ({ data: [] }),
      update: async () => ({ data: session }),
      messages: async () => ({ data: [] }),
      promptAsync: async (input: Json) => {
        desk.hand(input["parts"].map((part: Json) => part["text"] ?? "").join("\n"));
        if (busy && desk.steer === "refused") {
          throw new Error("Bad request", { cause: { status: 400 } });
        }
        const time = { created: 1 };
        say("message.updated", {
          info: { id: input["messageID"], role: "user", sessionID, time, agent: "build" },
        });
        if (busy && desk.steer === "answer lost") throw new TypeError("fetch failed");
        busy = true;
        say("session.status", { status: { type: "busy" } });
        if (!desk.holdsPrompts()) idle();
        return { data: null };
      },
      abort: async () => {
        if (busy) error("MessageAbortedError");
        return { data: true };
      },
    },
    mcp: { status: async () => ({ data: {} }), add: async () => ({ data: {} }) },
  };
  const unused = (operation: string) => () =>
    Effect.fail(new OpenCodeRuntime.OpenCodeRuntimeError({ operation, detail: "unused" }));
  const runtime = {
    startOpenCodeServerProcess: unused("startOpenCodeServerProcess"),
    connectToOpenCodeServer: () =>
      Effect.gen(function* () {
        const exitCode = yield* Deferred.make<number>();
        busy = false;
        exits = () => {
          Deferred.doneUnsafe(exitCode, Effect.succeed(1));
          Queue.endUnsafe(events!);
        };
        return {
          url: "fake://opencode",
          version: "1.14.39",
          exitCode: Deferred.await(exitCode),
          external: false,
        };
      }),
    runOpenCodeCommand: unused("runOpenCodeCommand"),
    createOpenCodeSdkClient: () => client,
    loadOpenCodeInventory: unused("loadOpenCodeInventory"),
    loadOpenCodeSkills: unused("loadOpenCodeSkills"),
  } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"];
  return {
    instanceId: instance("opencode"),
    model: "openai/gpt-5.4-mini",
    adapter: OpenCodeAdapterV2Driver.create({
      instanceId: instance("opencode"),
      displayName: undefined,
      environment: [],
      enabled: true,
      config: OpenCodeAdapterV2Driver.defaultConfig(),
    }).pipe(
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, runtime),
      Effect.provide(loggers),
      Effect.orDie,
    ),
    completes: idle,
    fails: () => error("APIError"),
    aborts: () => error("MessageAbortedError"),
    exits: () => exits(),
    readsSteer: () => {},
  };
};

const openCode2 = (desk: AgentDesk): FakeAgent => {
  const sessionID = "ses_fake";
  const location = { directory: desk.cwd };
  let events: Queue.Queue<Uint8Array, Cause.Done> | undefined;
  let seq = 0;
  let steerId: string | undefined;
  let running = false;
  let exits = () => {};
  const say = (type: string, data: Json) => {
    seq += 1;
    const durable = { aggregateID: sessionID, seq, version: 1 };
    const event = { id: `evt_fake${seq}`, created: seq, type, location, durable };
    const frame = JSON.stringify({ ...event, data: { sessionID, ...data } });
    Queue.offerUnsafe(events!, new TextEncoder().encode(`data: ${frame}\n\n`));
  };
  const ended = (type: string, data: Json = {}) => {
    running = false;
    say(`session.execution.${type}`, data);
  };
  const readsSteer = () => {
    say("session.inbox.delivered", { inboxID: steerId });
    steerId = undefined;
  };
  const session = {
    id: sessionID,
    title: "Fake",
    projectID: "global",
    model: { id: "big-pickle", providerID: "opencode", variant: "default" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
    location,
  };
  const answer = (body: unknown, status = 200) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status: body === null ? 204 : status,
      headers: { "content-type": "application/json" },
    });
  const prompt = (body: Json) => {
    const text = String(body["text"]);
    const inboxID = String(body["id"] ?? `msg_fake${seq}`);
    const item = { type: "user", payload: { text }, delivery: "steer" };
    desk.hand(text);
    if (running && desk.steer === "answer lost") return answer({ message: "Bad gateway" }, 502);
    say("session.inbox.enqueued", { inboxID, item });
    if (running && desk.steer === "refused") {
      say("session.inbox.cancelled", { inboxID });
    } else if (running) {
      steerId = inboxID;
    } else {
      running = true;
      say("session.execution.started", {});
      say("session.inbox.delivered", { inboxID });
      if (!desk.holdsPrompts()) ended("succeeded");
    }
    return answer({ data: { id: inboxID, sessionID, time: { created: 1 }, ...item } });
  };
  const respond = (method: string, path: string, body: Json) => {
    if (path === "/api/event") {
      events = Effect.runSync(Queue.unbounded<Uint8Array, Cause.Done>());
      return new Response(Stream.toReadableStream(Stream.fromQueue(events)), {
        headers: { "content-type": "text/event-stream" },
      });
    }
    if (path.endsWith("/prompt")) return prompt(body);
    if (path.endsWith("/interrupt")) {
      if (running) ended("interrupted", { reason: "user" });
      return answer(null);
    }
    if (`${method} ${path}` === "POST /api/session") return answer({ data: session });
    if (`${method} ${path}` === `GET /api/session/${sessionID}`) return answer({ data: session });
    if (path === "/api/session/active") {
      return answer({ data: running ? { [sessionID]: { type: "running" } } : {} });
    }
    return method === "GET" ? answer({ location, data: [] }) : answer(null);
  };
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const raw = request.body._tag === "Uint8Array" ? request.body.body : undefined;
      const body = raw === undefined ? {} : parse(new TextDecoder().decode(raw));
      return HttpClientResponse.fromWeb(request, respond(request.method, url.pathname, body));
    }),
  );
  return {
    instanceId: instance("opencode"),
    model: "opencode/big-pickle",
    adapter: Effect.gen(function* () {
      const opencode = yield* OpenCode2Client.make.pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      yield* Effect.sync(() => {
        if (events) Queue.offerUnsafe(events, new TextEncoder().encode(": heartbeat\n\n"));
      }).pipe(Effect.delay("10 seconds"), Effect.forever, Effect.forkScoped);
      const url = "http://fake.opencode";
      const connected = yield* opencode.connect({ baseUrl: url, password: "fake" });
      const server = OpenCode2Server.OpenCode2Server.of({
        withConnection: (use) =>
          Effect.gen(function* () {
            const exit = yield* Deferred.make<void>();
            running = false;
            steerId = undefined;
            exits = () => {
              Deferred.doneUnsafe(exit, Effect.void);
              Queue.endUnsafe(events!);
            };
            const processExit = Deferred.await(exit);
            return yield* use({
              ...connected,
              url,
              version: "2.0.18",
              external: false,
              processExit,
            });
          }),
        forget: Effect.void,
        connections: Stream.never,
      });
      return yield* OpenCode2Adapter.make(instance("opencode")).pipe(
        Effect.provideService(OpenCode2Server.OpenCode2Server, server),
      );
    }),
    // OpenCode runs a steer it has not read yet right after its turn.
    completes: () => {
      ended("succeeded");
      if (steerId === undefined) return;
      say("session.execution.started", {});
      readsSteer();
      ended("succeeded");
    },
    fails: () => ended("failed", { error: { type: "api", message: "The model is overloaded." } }),
    aborts: () => ended("interrupted", { reason: "budget" }),
    exits: () => exits(),
    readsSteer,
  };
};

/** An entry for each provider; OpenCode has one for each of its two servers. */
export const FAKE_STEERED_AGENTS = {
  claudeAgent: { claude },
  codex: { codex },
  cursor: { cursor },
  pi: { pi: pi("quick"), slowPi: pi("slow") },
  muse: { muse },
  opencode: { openCode, openCode2 },
  kiro: {
    kiro: acp("kiro", (common) =>
      makeKiroAdapterV2({
        ...common,
        settings: kiroSettings,
      }),
    ),
  },
  grok: {
    grok: acp("grok", (common) =>
      makeGrokAdapterV2({
        ...common,
        settings: grokSettings,
        hostPlatform: "linux",
      }),
    ),
  },
  antigravity: {
    antigravity: acp(
      "antigravity",
      (common) =>
        makeAntigravityAdapterV2({
          ...common,
          withProcess: (_stop, task) => task,
          defaultModel: Effect.undefined,
        }),
      ANTIGRAVITY_DEFAULT_MODEL,
    ),
  },
  githubCopilot: {
    copilot: acp("githubCopilot", (common) =>
      makeCopilotAdapterV2({ ...common, settings: copilotSettings }),
    ),
  },
  fx: {
    fx: acp("fx", (common) => makeFxAdapterV2({ ...common, settings: fxSettings })),
  },
  acpRegistry: {
    acpRegistry: acp("acpRegistry", (common) =>
      makeAcpRegistryAdapterV2({
        ...common,
        settings: acpRegistrySettings,
      }).pipe(
        Effect.provide(
          Layer.mock(AcpRegistryCatalog)({
            resolve: () => Effect.die("unexpected registry lookup"),
          }),
        ),
      ),
    ),
  },
} satisfies Record<string, Record<string, (desk: AgentDesk) => FakeAgent>>;
