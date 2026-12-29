// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- The SDK must load from disk beside its Webpack chunks. The guard runs in Node's unhandled-rejection callback, outside an Effect runtime. stderr must match Node's default unhandled-rejection print.
import * as NodeModule from "node:module";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@lecturn/shared/HostProcess";

export type CursorSdkModule = typeof import("@cursor/sdk");
export type CursorSqliteModule = typeof import("@cursor/sdk/sqlite");

export const CURSOR_SDK_NOT_INSTALLED_MESSAGE =
  "Cursor SDK (`@cursor/sdk`) is not installed with this Lecturn server.";

export class CursorSdkNotInstalledError extends Schema.TaggedError<CursorSdkNotInstalledError>()(
  "CursorSdkNotInstalledError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return CURSOR_SDK_NOT_INSTALLED_MESSAGE;
  }
}

export const isCursorSdkNotInstalledError = Schema.is(CursorSdkNotInstalledError);

/** A missing dependency inside an installed SDK is a broken install, not an omitted one. */
function isCursorSdkMissing(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    Reflect.get(cause, "code") === "MODULE_NOT_FOUND" &&
    cause.message.startsWith("Cannot find module '@cursor/sdk'")
  );
}

/** Loads `id` once; only text generation needs the SQLite store, so it loads separately. */
function makeLoad<A>(
  require: (id: string) => unknown,
  id: "@cursor/sdk" | "@cursor/sdk/sqlite",
  measure: string,
): Effect.Effect<A, CursorSdkNotInstalledError> {
  let loaded: A | undefined;
  return Effect.flatMap(HostProcess.Environment, (env) => {
    try {
      if (loaded === undefined) {
        const start = performance.now();
        loaded = require(id) as A;
        if (env.LECTURN_STARTUP_PROFILE_DIR) performance.measure(measure, { start });
      }
      return Effect.succeed(loaded);
    } catch (cause) {
      return isCursorSdkMissing(cause)
        ? Effect.fail(new CursorSdkNotInstalledError({ cause }))
        : Effect.die(cause);
    }
  });
}

// The SDK leaves a shell-error promise unhandled, which would exit the server.
const CURSOR_SHELL_SPAWN_MARKERS = [
  "dump_zsh_state",
  "dump_bash_state",
  "__CURSOR_SANDBOX_ENV_RESTORE",
] as const;

function isCursorShellSpawnFailure(reason: unknown): boolean {
  if (typeof reason !== "object" || reason === null) {
    return false;
  }
  const syscall = Reflect.get(reason, "syscall");
  const code = Reflect.get(reason, "code");
  const spawnargs = Reflect.get(reason, "spawnargs");
  if (typeof syscall !== "string" || !syscall.startsWith("spawn") || typeof code !== "string") {
    return false;
  }
  if (!Array.isArray(spawnargs)) {
    return false;
  }
  return spawnargs.some(
    (arg) =>
      typeof arg === "string" && CURSOR_SHELL_SPAWN_MARKERS.some((marker) => arg.includes(marker)),
  );
}

/**
 * The SDK writes final frames from promises nothing awaits. A closed stream rejects them
 * with WriteIterableClosedError; an ended request body rejects them with the Aborted
 * ConnectError its connect-node pump wraps around ERR_STREAM_WRITE_AFTER_END. The classes
 * are minified, so only `name` identifies them.
 */
function isCursorClosedStreamWrite(reason: unknown): boolean {
  if (!(reason instanceof Error)) {
    return false;
  }
  if (reason.name === "WriteIterableClosedError") {
    return true;
  }
  return (
    reason.name === "ConnectError" &&
    reason.cause instanceof Error &&
    Reflect.get(reason.cause, "code") === "ERR_STREAM_WRITE_AFTER_END"
  );
}

/**
 * When the SDK's stall detector fires it aborts the request, then rejects a promise
 * nothing awaits. The abort is the SDK's own recovery, so it must not stop the server.
 * Only an abort raised from `onStall` counts; any other AbortError is still unexpected.
 */
function isCursorStallAbort(reason: unknown): boolean {
  return (
    reason instanceof Error &&
    reason.name === "AbortError" &&
    typeof reason.stack === "string" &&
    /^\s+at (?:\S+\.)?onStall\b/m.test(reason.stack)
  );
}

function onUnhandledRejection(reason: unknown): void {
  if (isCursorShellSpawnFailure(reason)) {
    console.error("Cursor shell spawn failed. The server will keep running.", reason);
    return;
  }
  if (isCursorClosedStreamWrite(reason)) {
    console.error("Cursor SDK wrote to a closed stream. The server will keep running.");
    return;
  }
  if (isCursorStallAbort(reason)) {
    console.error("Cursor SDK aborted a stalled request. The server will keep running.");
    return;
  }
  if (process.listenerCount("unhandledRejection") > 1) {
    return;
  }
  console.error(reason);
  process.exit(1);
}

const decodeCursorCliConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      network: Schema.optionalKey(
        Schema.Struct({ useHttp1ForAgent: Schema.optionalKey(Schema.Boolean) }),
      ),
    }),
  ),
);

// Proxies without HTTP/2 need this Cursor CLI setting, which the SDK never reads itself.
const readCursorCliUseHttp1ForAgent = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { CURSOR_CONFIG_DIR, XDG_CONFIG_HOME } = yield* HostProcess.Environment;
  const configDirectory = CURSOR_CONFIG_DIR?.trim()
    ? CURSOR_CONFIG_DIR
    : XDG_CONFIG_HOME?.trim()
      ? path.join(XDG_CONFIG_HOME, "cursor")
      : path.join(yield* HostProcess.HomeDirectory, ".cursor");
  const configPath = path.join(configDirectory, "cli-config.json");
  const config = yield* fileSystem.readFileString(configPath).pipe(
    Effect.flatMap(decodeCursorCliConfig),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
    Effect.catch(() =>
      Effect.logWarning("Cursor CLI config could not be read; using the default agent transport", {
        path: configPath,
      }).pipe(Effect.as(undefined)),
    ),
  );
  return config?.network?.useHttp1ForAgent === true;
}).pipe(Effect.withSpan("CursorSdk.readCliUseHttp1ForAgent"));

/**
 * The proprietary SDK may be left out of apps that bundle this server, so it loads on first use.
 * Keeps the shell spawn guard armed while in-process agents run.
 */
export class CursorSdk extends Context.Service<
  CursorSdk,
  {
    readonly load: Effect.Effect<CursorSdkModule, CursorSdkNotInstalledError>;
    readonly loadSqlite: Effect.Effect<CursorSqliteModule, CursorSdkNotInstalledError>;
  }
>()("@lecturn/provider-cursor/server/CursorSdk") {}

/** Provide once per process: a second guard would defer to the first and swallow real rejections. */
export const layerFromRequire = (require: (id: string) => unknown) =>
  Layer.effect(
    CursorSdk,
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("unhandledRejection", onUnhandledRejection);
        }),
        () =>
          Effect.sync(() => {
            process.off("unhandledRejection", onUnhandledRejection);
          }),
      );
      // The SDK picks the agent transport per process, so no provider instance can own this.
      const useHttp1ForAgent = yield* readCursorCliUseHttp1ForAgent;
      let configured: CursorSdkModule | undefined;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          configured?.Cursor.configure({ local: { useHttp1ForAgent: null } });
        }),
      );
      const load = makeLoad<CursorSdkModule>(require, "@cursor/sdk", "provider.cursor.importSdk");
      return CursorSdk.of({
        load: useHttp1ForAgent
          ? Effect.map(load, (sdk) => {
              if (configured === undefined) {
                sdk.Cursor.configure({ local: { useHttp1ForAgent: true } });
                configured = sdk;
              }
              return sdk;
            })
          : load,
        loadSqlite: makeLoad(require, "@cursor/sdk/sqlite", "provider.cursor.importSqliteStore"),
      });
    }),
  );

// createRequire loads the disk-backed SDK and adjacent chunks even from a Node SEA executable.
export const layer = layerFromRequire(NodeModule.createRequire(import.meta.url));
