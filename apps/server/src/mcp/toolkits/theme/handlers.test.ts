import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type EnvironmentThemeFile,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ServerEnvironment } from "../../../environment/ServerEnvironment.ts";
import {
  EnvironmentThemeRefusedError,
  EnvironmentThemeService,
} from "../../../environmentTheme.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ThemeHandlers from "./handlers.ts";
import { ThemeToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:theme");
const threadId = ThreadId.make("thread:theme");
const AGENT_THEME = {
  name: "Agent Look",
  appearance: "dark",
  canvas: "#101010",
  accent: "#7aa2f7",
  css: "[data-chat-header] { border-bottom: 1px solid red; }",
} satisfies EnvironmentThemeFile;

const themeDescriptor = Layer.mock(ServerEnvironment)({
  getDescriptor: Effect.succeed({ environmentId } as ExecutionEnvironmentDescriptor),
});

it.effect("applies the theme through the service and reports a refusal as an invalid request", () =>
  Effect.gen(function* () {
    const layerDependencies = Layer.mergeAll(
      ThreadCommandExecutor.layer,
      themeDescriptor,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:theme",
        thread: {
          threadId,
          providerSessionId: "provider:theme",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
      }),
      Layer.mock(EnvironmentThemeService)({
        apply: (input) =>
          "themeId" in input && input.themeId === "missing"
            ? Effect.fail(
                new EnvironmentThemeRefusedError({
                  themeId: input.themeId,
                  problem: "is not a built-in or published theme.",
                }),
              )
            : Effect.void,
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* ThemeToolkit;
      const call = (params: Parameters<typeof toolkit.handle<"lecturn_theme_set">>[1]) =>
        toolkit.handle("lecturn_theme_set", params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );

      expect(yield* call({ themeId: "agent-look", theme: AGENT_THEME })).toEqual({
        themeId: "agent-look",
        published: true,
      });
      expect(yield* call({ themeId: "grove" })).toEqual({ themeId: "grove", published: false });
      expect(yield* call({ appearance: "dark" })).toEqual({
        appearance: "dark",
        published: false,
      });
      expect(yield* call({ theme: AGENT_THEME })).toMatchObject({ code: "invalid_request" });
      expect(yield* call({})).toMatchObject({ code: "invalid_request" });
      expect(yield* call({ themeId: "missing" })).toMatchObject({
        code: "invalid_request",
        message: 'Theme "missing" is not a built-in or published theme.',
      });
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ThemeHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

// Lecturn: the look of the owner's machine is a setting, so every caller that may not change
// settings may not change it either. A Squire's credential never lists the tool at all.
const REFUSED: ReadonlyArray<
  readonly [
    string,
    Partial<McpInvocationContext.McpInvocationScope>,
    Partial<OrchestrationV2ThreadShell>,
  ]
> = [
  [
    "a connected app's thread",
    {
      app: { appId: "dev.example.app", projectId: ProjectId.make("project:mcp-test") } as never,
      capabilities: new Set(["orchestration" as const, "app" as const]),
    },
    {},
  ],
  ["a thread that needs approvals", {}, { runtimeMode: "approval-required" }],
  ["a thread in plan mode", {}, { interactionMode: "plan" }],
  ["a thread whose turn ended", {}, { activeRunId: null }],
  [
    "work a linked environment started",
    {},
    { linkOrigin: { sessionId: "link", access: "approval-required" } as never },
  ],
  [
    "a read-only client",
    {
      thread: undefined,
      client: { sessionId: "client" as never, label: "Reader", access: "read-only" },
    },
    {},
  ],
];

it.effect.each(REFUSED)("refuses to restyle Lecturn for %s", ([, scope, shell]) =>
  Effect.gen(function* () {
    let applied = 0;
    const layerDependencies = Layer.mergeAll(
      ThreadCommandExecutor.layer,
      themeDescriptor,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:theme",
        thread: {
          threadId,
          providerSessionId: "provider:theme",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
        ...scope,
      } as McpInvocationContext.McpInvocationScope),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed({ ...liveThreadShell(threadId), ...shell }),
      }),
      Layer.mock(EnvironmentThemeService)({
        apply: () =>
          Effect.sync(() => {
            applied++;
          }),
      }),
    );
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* ThemeToolkit;
      const parts = yield* toolkit
        .handle("lecturn_theme_set", { themeId: "agent-look", theme: AGENT_THEME })
        .pipe(Stream.unwrap, Stream.runCollect);
      return parts.at(-1)?.result;
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ThemeHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
    expect(result).toMatchObject({ code: expect.stringMatching(/denied|not_active/) });
    expect(applied).toBe(0);
  }),
);

it.effect.each<
  readonly [string, Partial<McpInvocationContext.McpInvocationScope>, "the CSS" | "a refusal"]
>([
  ["a normal thread", {}, "the CSS"],
  [
    "a connected app's thread",
    {
      app: { appId: "dev.example.app", projectId: ProjectId.make("project:mcp-test") } as never,
      capabilities: new Set(["orchestration" as const, "app" as const]),
    },
    "a refusal",
  ],
  [
    "a Squire",
    { squire: { squireId: "squire" } as never, capabilities: new Set(["squire" as const]) },
    "a refusal",
  ],
  [
    "another environment's credential",
    { environmentId: EnvironmentId.make("environment:other") },
    "a refusal",
  ],
])("reading a theme from %s", ([, scope, expected]) =>
  Effect.gen(function* () {
    const toolkit = yield* ThemeToolkit;
    const parts = yield* toolkit
      .handle("lecturn_theme_read", { themeId: "agent-look" })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(parts.at(-1)?.result).toMatchObject(
      expected === "the CSS" ? { theme: { css: AGENT_THEME.css } } : { code: "capability_denied" },
    );
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ThemeHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            ThreadCommandExecutor.layer,
            themeDescriptor,
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId,
              requestNamespace: "provider:theme",
              thread: {
                threadId,
                providerSessionId: "provider:theme",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
              ...scope,
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            }),
            Layer.mock(EnvironmentThemeService)({
              read: () =>
                Effect.succeed({
                  current: "agent-look",
                  themesDir: "/themes",
                  themes: [{ ...AGENT_THEME, id: "agent-look" }],
                  theme: { ...AGENT_THEME, id: "agent-look" },
                } as never),
            }),
          ),
        ),
      ),
    ),
  ),
);
