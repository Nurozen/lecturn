import * as NodeServices from "@effect/platform-node/NodeServices";
import type { SDKModel } from "@cursor/sdk";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import type { CursorSettings } from "../settings.ts";
import { CursorSettings as CursorSettingsSchema } from "../settings.ts";
import { createModelCapabilities } from "@lecturn/shared/model";
import { COMPACT_SLASH_COMMAND } from "@lecturn/provider-core/server/snapshotProbe";

import {
  buildCursorCapabilitiesFromSdkModel,
  buildCursorDiscoveredModelsFromSdk,
  buildCursorProviderSnapshot,
  buildInitialCursorProviderSnapshot,
  checkCursorProviderStatus,
} from "./status.ts";
import * as CursorSdk from "./CursorSdk.ts";
import * as CursorSdkCatalog from "./CursorSdkCatalog.ts";

const decodeCursorSettings = Schema.decodeSync(CursorSettingsSchema);
const layerCursorSdkInstalled = CursorSdk.layerFromRequire(() => ({})).pipe(
  Layer.provide(NodeServices.layer),
);

/** The shape of the SDK's CursorSdkError, which loads lazily. */
const cursorSdkError = (message: string, fields: { code?: string; status: number }) =>
  Object.assign(new Error(message), fields);

function selectDescriptor(
  id: string,
  label: string,
  options: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>,
) {
  return {
    id,
    label,
    type: "select" as const,
    options: [...options],
    ...(options.find((option) => option.isDefault)?.id
      ? { currentValue: options.find((option) => option.isDefault)?.id }
      : {}),
  };
}

function booleanDescriptor(id: string, label: string, currentValue?: boolean) {
  return {
    id,
    label,
    type: "boolean" as const,
    ...(typeof currentValue === "boolean" ? { currentValue } : {}),
  };
}

const baseCursorSettings: CursorSettings = decodeCursorSettings({
  enabled: true,
  customModels: [],
});

const sdkParameterizedModel = {
  id: "claude-opus-4-8",
  displayName: "Opus 4.8",
  parameters: [
    {
      id: "thinking",
      displayName: "Thinking",
      values: [{ value: "false" }, { value: "true" }],
    },
    {
      id: "context",
      displayName: "Context",
      values: [
        { value: "300k", displayName: "300K" },
        { value: "1m", displayName: "1M" },
      ],
    },
    {
      id: "effort",
      displayName: "Effort",
      values: [
        { value: "low", displayName: "Low" },
        { value: "high", displayName: "High" },
      ],
    },
    {
      id: "fast",
      displayName: "Fast",
      values: [{ value: "false" }, { value: "true", displayName: "Fast" }],
    },
  ],
  variants: [
    {
      displayName: "Opus 4.8",
      isDefault: true,
      params: [
        { id: "thinking", value: "true" },
        { id: "context", value: "1m" },
        { id: "effort", value: "high" },
        { id: "fast", value: "false" },
      ],
    },
  ],
} satisfies SDKModel;

describe("buildInitialCursorProviderSnapshot", () => {
  it.effect.each([true, false])("advertises manual compaction only when enabled (%s)", (enabled) =>
    Effect.gen(function* () {
      const provider = yield* buildInitialCursorProviderSnapshot({
        ...baseCursorSettings,
        enabled,
      });

      expect(provider.slashCommands).toEqual(enabled ? [COMPACT_SLASH_COMMAND] : []);
    }),
  );
});

describe("buildCursorProviderSnapshot", () => {
  it("downgrades ready status to warning when SDK model discovery returns no models", () => {
    expect(
      buildCursorProviderSnapshot({
        checkedAt: "2026-01-01T00:00:00.000Z",
        cursorSettings: baseCursorSettings,
        parsed: {
          version: null,
          status: "ready",
          auth: { status: "authenticated", type: "api-key", label: "Cursor API key" },
        },
        discoveryWarning: "Cursor SDK model discovery returned no built-in models.",
      }),
    ).toMatchObject({
      status: "warning",
      message: "Cursor SDK model discovery returned no built-in models.",
      models: [],
      slashCommands: [COMPACT_SLASH_COMMAND],
      supportsConversationRollback: true,
    });
  });
});

describe("Cursor SDK model discovery", () => {
  it("maps native SDK parameter ids and default variant values to model capabilities", () => {
    expect(buildCursorCapabilitiesFromSdkModel(sdkParameterizedModel)).toEqual(
      createModelCapabilities({
        optionDescriptors: [
          selectDescriptor("effort", "Effort", [
            { id: "low", label: "Low" },
            { id: "high", label: "High", isDefault: true },
          ]),
          selectDescriptor("contextWindow", "Context", [
            { id: "300k", label: "300K" },
            { id: "1m", label: "1M", isDefault: true },
          ]),
          booleanDescriptor("fastMode", "Fast", false),
          booleanDescriptor("thinking", "Thinking", true),
        ],
      }),
    );
  });

  it("keeps catalog aliases and filters invalid and duplicate SDK model entries", () => {
    const composer = {
      id: "composer-2",
      displayName: "Composer 2",
      aliases: [" composer-latest ", "", "composer"],
    } satisfies SDKModel;
    expect(
      buildCursorDiscoveredModelsFromSdk([
        sdkParameterizedModel,
        { ...sdkParameterizedModel, displayName: "Duplicate" },
        { id: "", displayName: "Invalid" },
        composer,
      ]),
    ).toStrictEqual([
      {
        slug: "claude-opus-4-8",
        name: "Opus 4.8",
        isCustom: false,
        capabilities: buildCursorCapabilitiesFromSdkModel(sdkParameterizedModel),
      },
      {
        slug: "composer-2",
        name: "Composer 2",
        aliases: ["composer-latest", "composer"],
        isCustom: false,
        capabilities: buildCursorCapabilitiesFromSdkModel(composer),
      },
    ]);
  });
});

describe("checkCursorProviderStatus", () => {
  it.effect("uses the SDK catalog when CURSOR_API_KEY is configured", () =>
    Effect.gen(function* () {
      const provider = yield* checkCursorProviderStatus(
        {
          ...baseCursorSettings,
          customModels: ["internal/cursor-model"],
        },
        { CURSOR_API_KEY: "test-cursor-key" },
      ).pipe(
        Effect.provide(
          Layer.merge(
            layerCursorSdkInstalled,
            CursorSdkCatalog.layerTest((apiKey) => {
              expect(apiKey).toBe("test-cursor-key");
              return Effect.succeed({
                user: {
                  apiKeyName: "test-key",
                  userEmail: "cursor@example.com",
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
                models: [sdkParameterizedModel],
              });
            }),
          ),
        ),
      );

      expect(provider).toMatchObject({
        status: "ready",
        slashCommands: [COMPACT_SLASH_COMMAND],
        auth: {
          status: "authenticated",
          type: "api-key",
          label: "Cursor API key (test-key)",
          email: "cursor@example.com",
        },
        models: [
          { slug: "claude-opus-4-8", isCustom: false },
          { slug: "internal/cursor-model", isCustom: true },
        ],
      });
    }),
  );

  it.effect("allows slow SDK discovery with a configured readiness timeout", () =>
    Effect.gen(function* () {
      const fiber = yield* checkCursorProviderStatus(baseCursorSettings, {
        CURSOR_API_KEY: "test-key",
        LECTURN_CURSOR_PROBE_TIMEOUT_MS: "30000",
      }).pipe(
        Effect.provide(
          CursorSdkCatalog.layerTest(() =>
            Effect.sleep("20 seconds").pipe(
              Effect.as({
                user: {
                  apiKeyName: "test",
                  userEmail: "cursor@example.com",
                  createdAt: "2026-01-01",
                },
                models: [sdkParameterizedModel],
              }),
            ),
          ),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("20 seconds");
      expect((yield* Fiber.join(fiber)).status).toBe("ready");
      // Provided outside the fork: building it reads a file, which TestClock does not wait for.
    }).pipe(Effect.provide(layerCursorSdkInstalled)),
  );

  it.effect("surfaces SDK authentication failures", () =>
    Effect.gen(function* () {
      const provider = yield* checkCursorProviderStatus(baseCursorSettings, {
        CURSOR_API_KEY: "invalid-test-key",
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerCursorSdkInstalled,
            CursorSdkCatalog.layerTest(() =>
              Effect.fail(
                new CursorSdkCatalog.CursorSdkCatalogError({
                  authenticationFailure: true,
                  cause: new Error("unauthorized"),
                }),
              ),
            ),
          ),
        ),
      );

      expect(provider).toMatchObject({
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Cursor SDK authentication failed. Check CURSOR_API_KEY.",
      });
    }),
  );

  it.effect.each([
    {
      authenticationType: "browser" as const,
      message:
        "Cursor needs a paid plan to run in Lecturn. Upgrade this account or sign in with a different one.",
    },
    {
      authenticationType: "api-key" as const,
      message:
        "Cursor needs a paid plan to run in Lecturn. Upgrade the account that owns CURSOR_API_KEY or use a key from a paid account.",
    },
  ])(
    "explains a rejected plan for $authenticationType authentication",
    ({ authenticationType, message }) =>
      Effect.gen(function* () {
        const provider = yield* checkCursorProviderStatus(
          baseCursorSettings,
          { CURSOR_API_KEY: "free-plan-key" },
          authenticationType,
        ).pipe(
          Effect.provide(
            Layer.merge(
              layerCursorSdkInstalled,
              CursorSdkCatalog.layerTest(() =>
                Effect.fail(
                  new CursorSdkCatalog.CursorSdkCatalogError({
                    authenticationFailure: false,
                    status: 403,
                    code: "plan_required",
                    // The shape of the SDK's CursorSdkError; the SDK itself loads lazily.
                    cause: Object.assign(
                      new Error(
                        "[plan_required] Cloud Agent is not available for free users. Please upgrade to Pro.",
                      ),
                      { code: "plan_required", status: 403 },
                    ),
                  }),
                ),
              ),
            ),
          ),
        );

        expect(provider).toMatchObject({
          status: "error",
          auth: { status: "unknown" },
          message,
        });
      }),
  );

  it.effect.each([
    {
      name: "keeps models when /v1/me is blocked",
      meFailure: cursorSdkError("[feature_unavailable] Not available for this team.", {
        code: "feature_unavailable",
        status: 403,
      }),
      expected: {
        status: "ready",
        auth: { status: "authenticated", type: "api-key", label: "Cursor API key" },
        models: [{ slug: "claude-opus-4-8", isCustom: false }],
      },
    },
    {
      name: "keeps models when /v1/me returns a 403 without a code",
      meFailure: cursorSdkError("[unknown] Forbidden", { code: "unknown", status: 403 }),
      expected: {
        status: "ready",
        auth: { status: "authenticated", type: "api-key", label: "Cursor API key" },
        models: [{ slug: "claude-opus-4-8", isCustom: false }],
      },
    },
    {
      name: "keeps the paid-plan message when /v1/me returns plan_required",
      meFailure: cursorSdkError("[plan_required] Not available for free users.", {
        code: "plan_required",
        status: 403,
      }),
      expected: {
        status: "error",
        auth: { status: "unknown" },
        message:
          "Cursor needs a paid plan to run in Lecturn. Upgrade the account that owns CURSOR_API_KEY or use a key from a paid account.",
      },
    },
    {
      name: "fails when /v1/me has a server error",
      meFailure: cursorSdkError("[unknown] Service unavailable", {
        code: "unknown",
        status: 503,
      }),
      expected: {
        status: "error",
        auth: { status: "unknown" },
        message: "Cursor SDK catalog request failed. Check server logs for details.",
      },
    },
    {
      name: "rejects a 401 even when its code is feature_unavailable",
      meFailure: cursorSdkError("Unauthorized", {
        code: "feature_unavailable",
        status: 401,
      }),
      expected: {
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Cursor SDK authentication failed. Check CURSOR_API_KEY.",
      },
    },
    {
      name: "fails a key that /v1/me rejects",
      meFailure: cursorSdkError("Unauthorized", { status: 401 }),
      expected: {
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Cursor SDK authentication failed. Check CURSOR_API_KEY.",
      },
    },
  ])("$name", ({ meFailure, expected }) =>
    Effect.gen(function* () {
      const catalog = yield* CursorSdkCatalog.makeCursorSdkCatalog({
        readUser: () =>
          Effect.fail(
            new CursorSdkCatalog.CursorSdkCatalogError({
              authenticationFailure: meFailure.status === 401,
              ...(meFailure.status === undefined ? {} : { status: meFailure.status }),
              ...(meFailure.code === undefined ? {} : { code: meFailure.code }),
              cause: meFailure,
            }),
          ),
        readModels: () => Effect.succeed([sdkParameterizedModel]),
      });
      const provider = yield* checkCursorProviderStatus(baseCursorSettings, {
        CURSOR_API_KEY: "enterprise-key",
      }).pipe(
        Effect.provideService(CursorSdkCatalog.CursorSdkCatalog, catalog),
        Effect.provide(layerCursorSdkInstalled),
      );

      expect(provider).toMatchObject(expected);
    }),
  );

  it.effect("does not report a single slow catalog read as a provider error", () =>
    Effect.gen(function* () {
      let reads = 0;
      const firstRead = yield* Deferred.make<void>();
      const fiber = yield* checkCursorProviderStatus(baseCursorSettings, {
        CURSOR_API_KEY: "test-cursor-key",
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerCursorSdkInstalled,
            CursorSdkCatalog.layerTest(() => {
              reads += 1;
              return reads === 1
                ? Effect.andThen(Deferred.succeed(firstRead, undefined), Effect.never)
                : Effect.succeed({
                    user: {
                      apiKeyName: "test-key",
                      userEmail: "cursor@example.com",
                      createdAt: "2026-01-01T00:00:00.000Z",
                    },
                    models: [sdkParameterizedModel],
                  });
            }),
          ),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      // Moving the clock before the read has started would leave its timeout waiting forever.
      yield* Deferred.await(firstRead);
      yield* TestClock.adjust("1 minute");
      const provider = yield* Fiber.join(fiber);

      expect(provider.status).not.toBe("error");
    }),
  );

  it.effect("requires a Cursor API key without probing any external Cursor binary", () =>
    Effect.gen(function* () {
      const provider = yield* checkCursorProviderStatus(baseCursorSettings).pipe(
        Effect.provide(
          Layer.merge(
            layerCursorSdkInstalled,
            CursorSdkCatalog.layerTest(() =>
              Effect.die("SDK catalog must not be used without CURSOR_API_KEY"),
            ),
          ),
        ),
      );

      expect(provider).toMatchObject({
        installed: true,
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Sign in with Cursor or add CURSOR_API_KEY in provider settings.",
      });
    }),
  );

  it.effect("reports Cursor as not installed when the server ships without its SDK", () =>
    Effect.gen(function* () {
      const provider = yield* checkCursorProviderStatus(baseCursorSettings, {
        CURSOR_API_KEY: "test-cursor-key",
      }).pipe(
        Effect.provide(
          Layer.merge(
            CursorSdk.layerFromRequire((id) => {
              throw Object.assign(new Error(`Cannot find module '${id}'`), {
                code: "MODULE_NOT_FOUND",
              });
            }).pipe(Layer.provide(NodeServices.layer)),
            CursorSdkCatalog.layerTest(() =>
              Effect.die("SDK catalog must not be used without the SDK"),
            ),
          ),
        ),
      );

      expect(provider).toMatchObject({
        enabled: true,
        installed: false,
        status: "error",
        message: "Cursor SDK (`@cursor/sdk`) is not installed with this Lecturn server.",
      });
    }),
  );
});
