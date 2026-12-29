// @effect-diagnostics nodeBuiltinImport:off -- The probe is a plain Node child.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { CursorConfigureOptions } from "@cursor/sdk";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import { describe, expect, vi } from "vite-plus/test";

import * as CursorSdk from "./CursorSdk.ts";

const withHost = (environment: NodeJS.ProcessEnv, home: string) =>
  Effect.provide(
    Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(HostProcess.Environment, environment),
      Layer.succeed(HostProcess.HomeDirectory, home),
    ),
  );

const cursorSdkUrl = new URL("./CursorSdk.ts", import.meta.url).href;

/** Node's error when `missing` cannot be resolved while requiring the SDK. */
const requireWithMissingModule = (missing: string) => () => {
  throw Object.assign(
    new Error(
      `Cannot find module '${missing}'\nRequire stack:\n- /app/node_modules/@cursor/sdk/dist/cjs/index.js`,
    ),
    { code: "MODULE_NOT_FOUND" },
  );
};

const loadWith = (require: (id: string) => unknown) =>
  Effect.flatMap(CursorSdk.CursorSdk, (cursorSdk) => cursorSdk.load).pipe(
    Effect.provide(CursorSdk.layerFromRequire(require)),
    withHost({}, "/nonexistent-home"),
  );

const providerServerUrl = new URL("../server.ts", import.meta.url).href;
// Absolute, so the child does not resolve Effect from the test runner's cwd.
const effectUrl = NodeURL.pathToFileURL(
  NodeModule.createRequire(import.meta.url).resolve("effect/Effect"),
).href;
const nodeServicesUrl = NodeURL.pathToFileURL(
  NodeModule.createRequire(import.meta.url).resolve("@effect/platform-node/NodeServices"),
).href;

// The hook is registered before anything from this package loads, so an eager
// SDK import or require anywhere in the provider makes the first import throw.
const sdkOmittedProgram = `
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@cursor/sdk")) {
      throw Object.assign(new Error("Cannot find module '" + specifier + "'"), {
        code: "MODULE_NOT_FOUND",
      });
    }
    return next(specifier, context);
  },
});
await import(${JSON.stringify(providerServerUrl)});
const CursorSdk = await import(${JSON.stringify(cursorSdkUrl)});
const Effect = await import(${JSON.stringify(effectUrl)});
const NodeServices = await import(${JSON.stringify(nodeServicesUrl)});
const error = await Effect.runPromise(
  Effect.flatMap(CursorSdk.CursorSdk, (cursorSdk) => cursorSdk.load).pipe(
    Effect.provide(CursorSdk.layer),
    Effect.provide(NodeServices.layer),
    Effect.flip,
  ),
);
process.stdout.write(error._tag);
`;

describe("CursorSdk.load", () => {
  it("lets the provider load and report not installed when @cursor/sdk cannot resolve", async () => {
    const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(process.execPath, [
      "--experimental-strip-types",
      "--disable-warning=ExperimentalWarning",
      "--input-type=module",
      "-e",
      sdkOmittedProgram,
    ]);
    expect(stdout).toBe("CursorSdkNotInstalledError");
  });

  it.effect("treats only a missing @cursor/sdk as not installed", () =>
    Effect.gen(function* () {
      const omitted = yield* loadWith(requireWithMissingModule("@cursor/sdk")).pipe(Effect.flip);
      expect(omitted._tag).toBe("CursorSdkNotInstalledError");

      const broken = yield* loadWith(requireWithMissingModule("@connectrpc/connect")).pipe(
        Effect.exit,
      );
      expect(Exit.isFailure(broken) && Cause.hasDies(broken.cause)).toBe(true);
    }),
  );

  it.effect("loads each module once and leaves the SQLite store unloaded until asked", () => {
    const require = vi.fn((id: string) => ({ id }));
    return Effect.gen(function* () {
      const cursorSdk = yield* CursorSdk.CursorSdk;
      expect(require).not.toHaveBeenCalled();
      const [first, second] = yield* Effect.all([cursorSdk.load, cursorSdk.load]);
      expect(first).toBe(second);
      expect(require.mock.calls).toEqual([["@cursor/sdk"]]);
      yield* cursorSdk.loadSqlite;
      yield* cursorSdk.loadSqlite;
      expect(require.mock.calls).toEqual([["@cursor/sdk"], ["@cursor/sdk/sqlite"]]);
    }).pipe(Effect.provide(CursorSdk.layerFromRequire(require)), withHost({}, "/nonexistent-home"));
  });
});

// Shaped like the SDK's minified class: the constructor is not named after the error.
// @effect-diagnostics-next-line extendsNativeError:off - mimics the Cursor SDK's own native Error class.
class o extends Error {
  override name = "WriteIterableClosedError";
}

// Calls the guard directly, with Vitest's own listener detached so the guard does not defer to it.
const rejectThroughGuard = (reason: unknown) =>
  Effect.gen(function* () {
    const others = process.listeners("unhandledRejection");
    yield* Layer.build(CursorSdk.layer);
    const guard = process.listeners("unhandledRejection").find((l) => !others.includes(l));
    assert.isDefined(guard);
    using exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    using _log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const listener of others) process.off("unhandledRejection", listener);
    try {
      guard(reason, Promise.resolve());
    } finally {
      for (const listener of others) process.on("unhandledRejection", listener);
    }
    return exit.mock.calls;
  }).pipe(Effect.scoped, withHost({}, "/nonexistent-home"));

describe("CursorSdk unhandled rejection guard", () => {
  it.effect("keeps the server running when the SDK writes to a closed stream", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* rejectThroughGuard(new o("WritableIterable is closed")), []);
    }),
  );

  it.effect("keeps the server running when the SDK aborts a stalled request", () =>
    Effect.gen(function* () {
      const stall = new DOMException("This operation was aborted", "AbortError");
      stall.stack = "AbortError: This operation was aborted\n    at Is.onStall (689.js:1:111536)";
      assert.deepStrictEqual(yield* rejectThroughGuard(stall), []);
    }),
  );

  it.effect("still exits on an abort that was not raised from onStall", () =>
    Effect.gen(function* () {
      const abort = new DOMException("onStall was aborted", "AbortError");
      abort.stack = "AbortError: onStall was aborted\n    at somewhereElse (app.js:1:1)";
      assert.deepStrictEqual(yield* rejectThroughGuard(abort), [[1]]);
    }),
  );

  it.effect("keeps the server running when the SDK writes after its request stream ended", () =>
    Effect.gen(function* () {
      // Shaped like `ConnectError.from(e, Code.Aborted)` from the SDK's connect-node body pump.
      const cause = Object.assign(new Error("write after end"), {
        code: "ERR_STREAM_WRITE_AFTER_END",
      });
      const reason = Object.assign(new Error("[aborted] write after end", { cause }), {
        name: "ConnectError",
        code: 10,
        rawMessage: "write after end",
      });
      assert.deepStrictEqual(yield* rejectThroughGuard(reason), []);
    }),
  );

  it.effect("still exits on other rejections", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* rejectThroughGuard(new Error("WritableIterable is closed")), [
        [1],
      ]);
    }),
  );

  it.effect("still exits on aborted requests other than a write after end", () =>
    Effect.gen(function* () {
      const cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      const reason = Object.assign(new Error("[aborted] socket hang up", { cause }), {
        name: "ConnectError",
        code: 10,
      });
      assert.deepStrictEqual(yield* rejectThroughGuard(reason), [[1]]);
    }),
  );
});

const http1 = JSON.stringify({ network: { useHttp1ForAgent: true } });

describe("CursorSdk agent transport", () => {
  // Holds the SDK's process-wide default the way it does: only keys present change, null clears.
  const sdkDefaults: { useHttp1ForAgent: boolean | undefined } = { useHttp1ForAgent: undefined };
  const requireSdk = () => ({
    Cursor: {
      configure: ({ local }: CursorConfigureOptions) => {
        if (local !== undefined && "useHttp1ForAgent" in local) {
          sdkDefaults.useHttp1ForAgent = local.useHttp1ForAgent ?? undefined;
        }
      },
    },
  });

  it.effect.each([
    {
      name: "when set in CURSOR_CONFIG_DIR over XDG_CONFIG_HOME",
      env: { CURSOR_CONFIG_DIR: "config", XDG_CONFIG_HOME: "xdg" },
      file: "config/cli-config.json",
      text: http1,
      expected: true,
    },
    {
      name: "when set in XDG_CONFIG_HOME",
      env: { XDG_CONFIG_HOME: "xdg" },
      file: "xdg/cursor/cli-config.json",
      text: http1,
      expected: true,
    },
    {
      name: "when set in the home directory",
      env: {},
      file: "home/.cursor/cli-config.json",
      text: http1,
      expected: true,
    },
    {
      name: "when it is off",
      env: {},
      file: "home/.cursor/cli-config.json",
      text: JSON.stringify({ network: { useHttp1ForAgent: false } }),
      expected: undefined,
    },
    {
      name: "when the file is damaged",
      env: {},
      file: "home/.cursor/cli-config.json",
      text: "{",
      expected: undefined,
      warns: true,
    },
    { name: "when there is no file", env: {}, file: undefined, text: "", expected: undefined },
  ])("follows the Cursor CLI's HTTP/1.1 setting $name", ({ env, file, text, expected, warns }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "lecturn-cursor-cli-config-",
      });
      if (file !== undefined) {
        yield* fileSystem.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
        yield* fileSystem.writeFileString(path.join(root, file), text);
      }
      const environment = Object.fromEntries(
        Object.entries(env).map(([key, directory]) => [key, path.join(root, directory)]),
      );
      const warnings: Array<unknown> = [];
      const captureWarnings = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") warnings.push(message);
      });
      yield* Effect.gen(function* () {
        const sdk = Context.get(
          yield* Layer.build(CursorSdk.layerFromRequire(requireSdk)),
          CursorSdk.CursorSdk,
        );
        assert.isUndefined(sdkDefaults.useHttp1ForAgent);
        yield* sdk.load;
        assert.strictEqual(sdkDefaults.useHttp1ForAgent, expected);
      }).pipe(
        Effect.scoped,
        withHost(environment, path.join(root, "home")),
        Effect.provide(Logger.layer([captureWarnings], { mergeWithExisting: false })),
      );
      assert.isUndefined(sdkDefaults.useHttp1ForAgent);
      assert.lengthOf(warnings, warns ? 1 : 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
