// @effect-diagnostics nodeBuiltinImport:off - A test kills the helper mid-handoff and watches its child through a FIFO.
import { isWindowsCommandNotFound } from "@lecturn/provider-core/server/snapshotProbe";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@lecturn/shared/HostProcess";
import { SpawnExecutableResolution } from "@lecturn/shared/shell";

import * as NonBlockingSpawner from "./process/NonBlockingSpawner.ts";
import * as ProcessLauncher from "./process/ProcessLauncher.ts";
import * as ProcessRunner from "./processRunner.ts";

type ChildProcessCommand = {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly options: {
    readonly shell?: boolean | string;
    readonly stdin?: unknown;
    readonly env?: NodeJS.ProcessEnv;
    readonly extendEnv?: boolean;
  };
};

const encodeChunks = (...chunks: ReadonlyArray<string>) =>
  Stream.fromIterable(chunks.map((chunk) => new TextEncoder().encode(chunk)));

// Completes `ended` only when the sink is run and its upstream finishes (EOF).
const eofTrackingStdin = (ended: Deferred.Deferred<void>) =>
  Sink.drain.pipe(Sink.mapEffect(() => Deferred.succeed(ended, undefined).pipe(Effect.asVoid)));

function asChildProcessCommand(command: unknown): ChildProcessCommand {
  return command as ChildProcessCommand;
}

function makeHandle(input: {
  readonly stdout?: string | Stream.Stream<Uint8Array>;
  readonly stderr?: string | Stream.Stream<Uint8Array>;
  readonly code?: number;
  readonly stdin?: ChildProcessSpawner.ChildProcessHandle["stdin"];
  readonly exitCode?: Effect.Effect<ChildProcessSpawner.ExitCode>;
}) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: input.exitCode ?? Effect.succeed(ChildProcessSpawner.ExitCode(input.code ?? 0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: input.stdin ?? Sink.drain,
    stdout:
      typeof input.stdout === "string"
        ? Stream.encodeText(Stream.make(input.stdout))
        : (input.stdout ?? Stream.empty),
    stderr:
      typeof input.stderr === "string"
        ? Stream.encodeText(Stream.make(input.stderr))
        : (input.stderr ?? Stream.empty),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function makeSpawner(
  f: (
    command: ChildProcessCommand,
  ) => Effect.Effect<ChildProcessSpawner.ChildProcessHandle, PlatformError.PlatformError>,
) {
  return ChildProcessSpawner.make((command) => f(asChildProcessCommand(command)));
}

const runWith =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  (input: ProcessRunner.ProcessRunInput) =>
    Effect.service(ProcessRunner.ProcessRunner).pipe(
      Effect.flatMap((runner) =>
        runner.run({
          ...input,
        }),
      ),
      Effect.provide(
        ProcessRunner.layer.pipe(
          Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        ),
      ),
    );

describe("runProcess", () => {
  it.effect("resolves and escapes Windows command shims before spawning", () => {
    const spawner = makeSpawner((command) =>
      Effect.sync(() => {
        expect(command.command).toBe(
          [
            '^"C:\\Users\\tester\\AppData\\Roaming\\npm\\az.cmd^"',
            '^"repos^"',
            '^"pr^"',
            '^"list^"',
            '^"--source-branch^"',
            '^"feature^ ^&^ release^"',
          ].join(" "),
        );
        expect(command.args).toEqual([]);
        expect(command.options.shell).toBe(true);
        return makeHandle({ stdout: "[]" });
      }),
    );

    return runWith(spawner)({
      command: "az",
      args: ["repos", "pr", "list", "--source-branch", "feature & release"],
      env: { AZURE_CONFIG_DIR: "C:\\Users\\tester\\.azure" },
    }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, {
        PATH: "C:\\Users\\tester\\AppData\\Roaming\\npm",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
      }),
      Effect.provideService(SpawnExecutableResolution, (_command, _platform, env) =>
        env.PATH === "C:\\Users\\tester\\AppData\\Roaming\\npm" &&
        env.AZURE_CONFIG_DIR === "C:\\Users\\tester\\.azure"
          ? "C:\\Users\\tester\\AppData\\Roaming\\npm\\az.cmd"
          : undefined,
      ),
      Effect.map((result) => {
        expect(result.stdout).toBe("[]");
      }),
    );
  });

  it.effect("types spawn failures that the platform spawner throws synchronously", () =>
    Effect.gen(function* () {
      // File-valued PATH entries make spawn throw ENOTDIR synchronously, arriving through Effect.callback as a defect.
      const defect = Object.assign(new Error("spawn jj ENOTDIR"), { code: "ENOTDIR" });
      const spawner = makeSpawner(() =>
        Effect.callback<never, never>(() => {
          throw defect;
        }),
      );

      const error = yield* runWith(spawner)({
        command: "jj",
        args: ["--version"],
        cwd: "/repo",
      }).pipe(Effect.flip);

      expect(error._tag).toBe("ProcessSpawnError");
      if (error._tag !== "ProcessSpawnError") {
        return expect.fail("Expected ProcessSpawnError");
      }
      expect(error).toMatchObject({ command: "jj", argumentCount: 1, cwd: "/repo" });
      expect(error.cause).toBe(defect);
    }),
  );

  it.effect("reports child startup before delivering cancellation during acquisition", () =>
    Effect.gen(function* () {
      let started = false;
      const spawner = makeSpawner(() =>
        Effect.withFiber((fiber) =>
          Effect.sync(() => {
            fiber.interruptUnsafe();
            return makeHandle({});
          }),
        ),
      );
      const result = yield* runWith(spawner)({
        command: "git",
        args: ["restore"],
        onSpawn: () => {
          started = true;
        },
      }).pipe(Effect.exit);
      expect(Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause)).toBe(true);
      expect(started).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("fails when output exceeds max buffer in default mode", () =>
    Effect.gen(function* () {
      const spawner = makeSpawner(() => Effect.succeed(makeHandle({ stdout: "x".repeat(2048) })));

      const error = yield* runWith(spawner)({
        command: "fake",
        args: ["stdout-bytes", "2048"],
        maxOutputBytes: 128,
      }).pipe(Effect.flip);

      expect(error._tag).toBe("ProcessOutputLimitError");
      if (error._tag !== "ProcessOutputLimitError") {
        return expect.fail("Expected ProcessOutputLimitError");
      }
      expect(error).toMatchObject({
        stream: "stdout",
        maxBytes: 128,
        observedBytes: 2048,
      });
      expect(error.message).toBe(
        "Process 'fake' stdout produced 2048 bytes, exceeding the 128 byte limit",
      );
    }),
  );

  it.effect("accepts output at the byte limit followed by an empty chunk", () =>
    Effect.gen(function* () {
      const output = new TextEncoder().encode("exactly");
      const spawner = makeSpawner(() =>
        Effect.succeed(
          makeHandle({
            stdout: Stream.make(output, new Uint8Array()),
          }),
        ),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["exact-limit"],
        maxOutputBytes: output.byteLength,
      });

      expect(result.stdout).toBe("exactly");
    }),
  );

  it.effect("fails fast on output limit before timeout for long-running output", () =>
    Effect.gen(function* () {
      const textChunk = "x".repeat(64);
      const spawner = makeSpawner(() =>
        Effect.succeed(
          makeHandle({
            stdout: Stream.fromIterable(Array.from({ length: 10 }, () => textChunk)).pipe(
              Stream.encodeText,
            ),
            exitCode: Effect.never,
          }),
        ),
      );

      const error = yield* runWith(spawner)({
        command: "fake",
        args: ["spam-stdout"],
        maxOutputBytes: 128,
        timeout: "2 seconds",
      }).pipe(Effect.flip);

      expect(error).toBeInstanceOf(ProcessRunner.ProcessOutputLimitError);
    }),
  );

  it.effect("truncates output when outputMode is truncate", () =>
    Effect.gen(function* () {
      const spawner = makeSpawner(() => Effect.succeed(makeHandle({ stdout: "x".repeat(2048) })));

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["stdout-bytes", "2048"],
        maxOutputBytes: 128,
        outputMode: "truncate",
      });

      expect(result.code).toBe(0);
      expect(result.stdout.length).toBeLessThanOrEqual(128);
      expect(result.stdoutTruncated).toBe(true);
      expect(result.stderrTruncated).toBe(false);
    }),
  );

  it.effect("writes stdin before waiting for exit", () =>
    Effect.gen(function* () {
      const stdinWritten = yield* Deferred.make<void>();
      const decoder = new TextDecoder();
      const spawner = makeSpawner(() =>
        Effect.succeed(
          makeHandle({
            stdout: "stdin payload",
            stdin: Sink.forEach((chunk: Uint8Array) => {
              const text = decoder.decode(chunk, { stream: true });
              return text.includes("stdin payload")
                ? Deferred.succeed(stdinWritten, undefined)
                : Effect.void;
            }),
            exitCode: Deferred.await(stdinWritten).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
          }),
        ),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["stdin-echo"],
        stdin: "stdin payload",
      });

      expect(result.stdout).toBe("stdin payload");
      expect(result.code).toBe(0);
    }),
  );

  // A pipe would break when the child ends before the server gets to close it.
  it.effect("opens no stdin pipe for an empty string", () =>
    Effect.gen(function* () {
      const spawner = makeSpawner((command) =>
        Effect.sync(() => {
          expect(command.options.stdin).toBe("ignore");
          return makeHandle({ stdout: "ok" });
        }),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["stdin-eof"],
        stdin: "",
      });

      expect(result.stdout).toBe("ok");
    }),
  );

  it.effect("leaves the stdin pipe open when stdin is undefined", () =>
    Effect.gen(function* () {
      const ended = yield* Deferred.make<void>();
      const spawner = makeSpawner(() =>
        Effect.succeed(makeHandle({ stdout: "ok", stdin: eofTrackingStdin(ended) })),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["stdin-open"],
      });

      expect(result.stdout).toBe("ok");
      expect(yield* Deferred.isDone(ended)).toBe(false);
    }),
  );
});

describe("runProcess line callbacks", () => {
  it.effect("delivers complete lines across chunk boundaries and strips CRLF", () =>
    Effect.gen(function* () {
      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const spawner = makeSpawner(() =>
        Effect.succeed(
          makeHandle({
            stdout: encodeChunks("alpha\nbe", "ta\r\n\ngam", "ma"),
            stderr: encodeChunks("warn: one\r\nwarn: tw", "o\n"),
          }),
        ),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["lines"],
        onStdoutLine: (line) => Effect.sync(() => void stdoutLines.push(line)),
        onStderrLine: (line) => Effect.sync(() => void stderrLines.push(line)),
      });

      expect(stdoutLines).toEqual(["alpha", "beta", "gamma"]);
      expect(stderrLines).toEqual(["warn: one", "warn: two"]);
      expect(result.stdout).toBe("alpha\nbeta\r\n\ngamma");
      expect(result.stderr).toBe("warn: one\r\nwarn: two\n");
    }),
  );

  it.effect("flushes a trailing partial line split mid-UTF-8 at end of stream", () =>
    Effect.gen(function* () {
      const bytes = new TextEncoder().encode("done ✓");
      const lines: string[] = [];
      const spawner = makeSpawner(() =>
        Effect.succeed(
          makeHandle({
            stdout: Stream.make(bytes.subarray(0, 6), bytes.subarray(6)),
          }),
        ),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["partial"],
        onStdoutLine: (line) => Effect.sync(() => void lines.push(line)),
      });

      expect(lines).toEqual(["done ✓"]);
      expect(result.stdout).toBe("done ✓");
    }),
  );

  it.effect("produces identical buffered output with and without callbacks", () =>
    Effect.gen(function* () {
      const makeChunkedSpawner = () =>
        makeSpawner(() =>
          Effect.succeed(
            makeHandle({
              stdout: encodeChunks("x".repeat(100), "\r\n", "y".repeat(100), "\ntail"),
              stderr: encodeChunks("err\n", "more"),
            }),
          ),
        );
      const input = {
        command: "fake",
        args: ["compare"],
        maxOutputBytes: 128,
        outputMode: "truncate",
        truncatedMarker: "[truncated]",
      } satisfies ProcessRunner.ProcessRunInput;

      const plain = yield* runWith(makeChunkedSpawner())(input);
      const withCallbacks = yield* runWith(makeChunkedSpawner())({
        ...input,
        onStdoutLine: () => Effect.void,
        onStderrLine: () => Effect.void,
      });

      expect(withCallbacks).toEqual(plain);
      expect(plain.stdoutTruncated).toBe(true);
    }),
  );
});

describe("runProcess unsetEnv", () => {
  it.effect.each([
    { unsetEnv: undefined, label: "undefined" },
    { unsetEnv: ["DROP"], label: "DROP" },
  ])("uses only explicit env with extendEnv=false and unsetEnv=$label", ({ unsetEnv }) =>
    Effect.gen(function* () {
      const spawner = makeSpawner((command) =>
        Effect.sync(() => {
          expect(command.options.extendEnv).toBe(false);
          expect(command.options.env).toEqual(
            unsetEnv ? { KEEP: "yes" } : { KEEP: "yes", DROP: "value" },
          );
          return makeHandle({ stdout: "ok" });
        }),
      );
      yield* runWith(spawner)({
        command: "fake",
        args: [],
        env: { KEEP: "yes", DROP: "value" },
        extendEnv: false,
        unsetEnv,
      }).pipe(Effect.provideService(HostProcess.Environment, { HOST_SECRET: "absent" }));
    }),
  );

  it.effect("removes merged-in variables and passes a fully resolved environment", () =>
    Effect.gen(function* () {
      const spawner = makeSpawner((command) =>
        Effect.sync(() => {
          expect(command.options.extendEnv).toBe(false);
          expect(command.options.env).toEqual({ PATH: "/usr/bin", FOO: "from-input" });
          return makeHandle({ stdout: "ok" });
        }),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["env"],
        env: { FOO: "from-input", STAVE_CD_FD: "3" },
        unsetEnv: ["STAVE_CD_FD", "INHERITED_SECRET"],
      }).pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: "/usr/bin",
          INHERITED_SECRET: "host-only",
          FOO: "from-host",
        }),
      );

      expect(result.stdout).toBe("ok");
    }),
  );

  it.effect("leaves env passthrough untouched when unsetEnv is absent", () =>
    Effect.gen(function* () {
      const spawner = makeSpawner((command) =>
        Effect.sync(() => {
          expect(command.options.extendEnv).toBe(true);
          expect(command.options.env).toEqual({ FOO: "1" });
          return makeHandle({ stdout: "ok" });
        }),
      );

      const result = yield* runWith(spawner)({
        command: "fake",
        args: ["env"],
        env: { FOO: "1" },
      });

      expect(result.stdout).toBe("ok");
    }),
  );
});

// The process launcher, which server.ts does not use.
const layerLaunched = ProcessRunner.layer.pipe(Layer.provide(ProcessLauncher.layerServer));

// A command's $PPID, required to be the helper: signalling a fallback's parent would hit the test runner.
const expectHelperPid = (stdout: string) => {
  expect(stdout.trim()).toMatch(/^[1-9]\d*$/);
  const pid = Number(stdout.trim());
  expect(pid, "the command's parent process is the server process itself").not.toBe(process.pid);
  return pid;
};

describe("ProcessRunner.layer", () => {
  it.live("keeps git's own exit code and output through the server's spawner", () =>
    Effect.gen(function* () {
      const runner = yield* ProcessRunner.ProcessRunner;
      const git = (args: ReadonlyArray<string>, stdin: string) =>
        runner.run({ command: "git", args, stdin });

      expect(yield* git(["hash-object", "--stdin"], "text")).toMatchObject({
        code: 0,
        stdout: "f3a34851d44d6b97c90fbb99dd3d18c261b9a237\n",
      });
      expect(yield* git(["hash-object", "--stdin"], "")).toMatchObject({
        code: 0,
        stdout: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\n",
      });

      const unknownOption = yield* git(["hash-object", "--lecturn-unknown"], "");
      expect(unknownOption.code).toBe(129);
      expect(unknownOption.stderr).toContain("lecturn-unknown");

      const brokenPatch = yield* git(["apply", "--check", "-"], "diff --git a/x b/x\n@@ broken\n");
      expect(brokenPatch.code).toBe(128);
      expect(brokenPatch.stderr).not.toBe("");
    }).pipe(
      Effect.provide(
        ProcessRunner.layer.pipe(
          Layer.provide(NonBlockingSpawner.layer),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "returns the result of 24 commands at once that end without reading an empty stdin",
    () =>
      Effect.gen(function* () {
        const runner = yield* ProcessRunner.ProcessRunner;
        const results = yield* Effect.all(
          Array.from({ length: 24 }, () =>
            runner.run({ command: "/bin/sh", args: ["-c", "echo $PPID; exit 3"], stdin: "" }),
          ),
          { concurrency: "unbounded" },
        );

        expect(results.map(({ stdout, code }) => ({ stdout, code }))).toEqual(
          Array.from({ length: 24 }, () => ({ stdout: `${process.pid}\n`, code: 3 })),
        );
      }).pipe(
        Effect.provide(
          ProcessRunner.layer.pipe(
            Layer.provide(NonBlockingSpawner.layer),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
  );

  // Forking the server for every git call stalls its event loop in proportion to its RSS.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "launches commands from a helper process instead of forking the server",
    () =>
      Effect.gen(function* () {
        const runner = yield* ProcessRunner.ProcessRunner;
        const result = yield* runner.run({ command: "sh", args: ["-c", "echo $PPID"] });

        expectHelperPid(result.stdout);
      }).pipe(Effect.provide(layerLaunched.pipe(Layer.provide(NodeServices.layer)))),
  );

  // The helper's stdin and stdout are /dev/null, so inherited stdio must come from the server.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "forks the server for a command that inherits its stdio",
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawner.spawn(
          ChildProcess.make("sh", ["-c", "echo $PPID >&2"], { stdin: "inherit" }),
        );
        const parent = yield* handle.stderr.pipe(Stream.decodeText(), Stream.mkString);

        expect(Number(parent.trim())).toBe(process.pid);
      }).pipe(
        Effect.scoped,
        Effect.provide(ProcessLauncher.layerServer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
  );

  // Node throws some spawn errnos, such as ENOMEM, instead of emitting "error".
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "runs commands natively when starting the helper throws",
    () =>
      Effect.gen(function* () {
        const childProcess: typeof NodeChildProcess = NodeModule.createRequire(import.meta.url)(
          "node:child_process",
        );
        const spawn = childProcess.spawn;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
              const launcherArgs = args[1];
              if (
                Array.isArray(launcherArgs) &&
                launcherArgs.some((arg) => String(arg).includes("process-launcher"))
              ) {
                throw Object.assign(new Error("spawn ENOMEM"), { code: "ENOMEM" });
              }
              return spawn(...args);
            }) as typeof spawn;
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = spawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );
        const runner = Context.get(yield* Layer.build(layerLaunched), ProcessRunner.ProcessRunner);
        const result = yield* runner.run({ command: "sh", args: ["-c", "echo $PPID"] });

        expect(Number(result.stdout.trim())).toBe(process.pid);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Callers report a missing CLI from the NotFound reason.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "reports a missing command as a NotFound spawn failure",
    () =>
      Effect.gen(function* () {
        const runner = yield* ProcessRunner.ProcessRunner;
        const error = yield* runner
          .run({ command: "lecturn-missing-command", args: [] })
          .pipe(Effect.flip);

        expect(error._tag).toBe("ProcessSpawnError");
        expect(error.cause).toBeInstanceOf(PlatformError.PlatformError);
        expect((error.cause as PlatformError.PlatformError).reason._tag).toBe("NotFound");
      }).pipe(Effect.provide(layerLaunched.pipe(Layer.provide(NodeServices.layer)))),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "kills descendants that ignore SIGTERM when a run is interrupted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const runner = yield* ProcessRunner.ProcessRunner;
        const started = yield* Deferred.make<number>();
        const run = yield* runner
          .run({
            command: "sh",
            // The descendant prints its pid only once it ignores SIGTERM.
            args: ["-c", `sh -c 'trap "" TERM; echo $$; exec sleep 1000' & wait`],
            onStdoutChunk: (chunk) =>
              Deferred.doneUnsafe(started, Exit.succeed(Number(new TextDecoder().decode(chunk)))),
          })
          .pipe(Effect.forkChild);
        const descendant = yield* Deferred.await(started);
        const ignored = (yield* fs.readFileString(`/proc/${descendant}/status`)).match(
          /^SigIgn:\s*([0-9a-f]+)$/m,
        )?.[1];
        expect(
          BigInt(`0x${ignored ?? "0"}`) & (1n << 14n),
          "the descendant ignores SIGTERM",
        ).not.toBe(0n);
        yield* Fiber.interrupt(run);
        // A killed process stays a zombie until reaped, and a PID namespace's init may never reap it.
        const state = yield* fs.readFileString(`/proc/${descendant}/stat`).pipe(
          Effect.map((stat) => stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0]),
          Effect.orElseSucceed(() => "gone"),
        );

        expect(["gone", "Z"]).toContain(state);
      }).pipe(Effect.provide(layerLaunched.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "runs in the server's working directory and fails stdin a command never reads",
    () =>
      Effect.gen(function* () {
        const runner = yield* ProcessRunner.ProcessRunner;
        const result = yield* runner.run({ command: "pwd", args: [] });
        const error = yield* runner
          .run({ command: "true", args: [], stdin: "x".repeat(16 * 1024 * 1024) })
          .pipe(Effect.flip);

        expect(result.stdout.trim()).toBe(process.cwd());
        expect(error._tag).toBe("ProcessStdinError");
      }).pipe(Effect.provide(layerLaunched.pipe(Layer.provide(NodeServices.layer)))),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "rejects a NUL byte in an environment value without echoing the value",
    () =>
      Effect.gen(function* () {
        const runner = yield* ProcessRunner.ProcessRunner;
        const error = yield* runner
          .run({ command: "true", args: [], env: { LECTURN_TOKEN: "secret\0value" } })
          .pipe(Effect.flip);

        expect(error._tag).toBe("ProcessSpawnError");
        expect((error.cause as PlatformError.PlatformError).reason._tag).toBe("BadArgument");
        expect(String(error.cause)).toContain("LECTURN_TOKEN");
        expect(String(error.cause)).not.toContain("secret");
      }).pipe(Effect.provide(layerLaunched.pipe(Layer.provide(NodeServices.layer)))),
  );

  // Descendants keep writing after the leader exits; losing the helper must not truncate that.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "delivers output written after the helper process dies",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawner.spawn(
          ChildProcess.make("sh", [
            "-c",
            `d=$(mktemp -d); mkfifo "$d/f"; (cat "$d/f"; rm -r "$d") & echo "$PPID $d/f"`,
          ]),
        );
        expect(yield* handle.exitCode).toBe(0);
        const output = yield* handle.stdout.pipe(
          Stream.tap((chunk) => {
            const [helper = "", fifo] = new TextDecoder().decode(chunk).trim().split(" ");
            if (fifo === undefined) return Effect.void;
            process.kill(expectHelperPid(helper), "SIGKILL");
            return fs.writeFileString(fifo, "complete\n");
          }),
          Stream.decodeText(),
          Stream.mkString,
        );

        expect(output).toMatch(/ \S+\ncomplete\n$/);
      }).pipe(
        Effect.scoped,
        Effect.provide(ProcessLauncher.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "kills a command whose helper dies while handing over its pipes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fifo = `${yield* fs.makeTempDirectoryScoped()}/alive`;
        NodeChildProcess.execFileSync("mkfifo", [fifo]);
        // Reaches EOF once the command, its only writer, is gone.
        const alive = new NodeNet.Socket({
          fd: NodeFS.openSync(fifo, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK),
          readable: true,
          writable: false,
        });
        const commandReady = Deferred.makeUnsafe<void>();
        const commandGone = Deferred.makeUnsafe<void>();
        alive.once("data", () => Deferred.doneUnsafe(commandReady, Exit.void));
        alive.once("end", () => Deferred.doneUnsafe(commandGone, Exit.void));

        const helperPaused = Deferred.makeUnsafe<number>();
        const childProcess: typeof NodeChildProcess = NodeModule.createRequire(import.meta.url)(
          "node:child_process",
        );
        const spawn = childProcess.spawn;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
              const helper = spawn(...args);
              helper.on("message", (event: { readonly type: string }) => {
                if (event.type !== "stdio" || Deferred.isDoneUnsafe(helperPaused)) return;
                process.kill(helper.pid!, "SIGSTOP");
                Deferred.doneUnsafe(helperPaused, Exit.succeed(helper.pid!));
              });
              return helper;
            }) as typeof spawn;
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = spawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );
        const runner = Context.get(yield* Layer.build(layerLaunched), ProcessRunner.ProcessRunner);
        const run = yield* runner
          .run({
            command: "sh",
            args: ["-c", `exec 3>"$0"; echo ready >&3; exec sleep 1000`, fifo],
          })
          .pipe(Effect.forkChild);
        const helper = yield* Deferred.await(helperPaused);
        yield* Deferred.await(commandReady);
        process.kill(helper, "SIGKILL");

        expect((yield* Effect.flip(Fiber.join(run)))._tag).toBe("ProcessSpawnError");
        yield* Deferred.await(commandGone);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "fails a command whose output pipe never arrives instead of returning no output",
    () =>
      Effect.gen(function* () {
        const childProcess: typeof NodeChildProcess = NodeModule.createRequire(import.meta.url)(
          "node:child_process",
        );
        const spawn = childProcess.spawn;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
              const helper = spawn(...args);
              const emit = helper.emit.bind(helper);
              helper.emit = ((event: string, ...rest: Array<unknown>) => {
                const [message, socket] = rest as [{ type?: string; fd?: number }, NodeNet.Socket?];
                if (event !== "message" || message.type !== "stdio" || message.fd !== 1) {
                  return emit(event, ...rest);
                }
                socket?.destroy();
                return emit(event, message, undefined);
              }) as typeof helper.emit;
              return helper;
            }) as typeof spawn;
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = spawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );
        const runner = Context.get(yield* Layer.build(layerLaunched), ProcessRunner.ProcessRunner);

        const error = yield* runner.run({ command: "echo", args: ["output"] }).pipe(Effect.flip);

        expect(error._tag).toBe("ProcessSpawnError");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "replaces a helper that stops answering",
    () =>
      Effect.gen(function* () {
        const runner = yield* ProcessRunner.ProcessRunner;
        const launcher = yield* ProcessLauncher.ProcessLauncher;
        const parentPid = runner
          .run({ command: "sh", args: ["-c", "echo $PPID"] })
          .pipe(Effect.map((result) => expectHelperPid(result.stdout)));
        const helper = yield* parentPid;
        expect(yield* launcher.currentPid).toBe(helper);
        process.kill(helper, "SIGSTOP");
        const error = yield* runner.run({ command: "true", args: [] }).pipe(Effect.flip);
        const replacement = yield* parentPid;

        expect(error._tag).toBe("ProcessSpawnError");
        expect(replacement).not.toBe(helper);
        expect(replacement).not.toBe(process.pid);
        expect(yield* launcher.currentPid).toBe(replacement);
      }).pipe(
        Effect.provide(
          ProcessRunner.layer.pipe(
            Layer.provideMerge(Layer.effectContext(ProcessLauncher.make("1 second"))),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
  );

  // Under load the server reads the helper's replies late; that is not a hung helper.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "keeps a helper whose replies wait behind a busy server",
    () =>
      Effect.gen(function* () {
        const childProcess: typeof NodeChildProcess = NodeModule.createRequire(import.meta.url)(
          "node:child_process",
        );
        const spawn = childProcess.spawn;
        let blocked = false;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
              const helper = spawn(...args);
              helper.on("message", (event: { readonly type: string }) => {
                if (event.type !== "pid" || blocked) return;
                blocked = true;
                // Holds the server's event loop past the reply deadline, as a loaded server does.
                NodeChildProcess.execFileSync("sleep", ["1.5"]);
              });
              return helper;
            }) as typeof spawn;
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = spawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );
        const runner = Context.get(
          yield* Layer.build(
            ProcessRunner.layer.pipe(
              Layer.provide(Layer.effectContext(ProcessLauncher.make("1 second"))),
            ),
          ),
          ProcessRunner.ProcessRunner,
        );
        const parentPid = runner
          .run({ command: "sh", args: ["-c", "echo $PPID"] })
          .pipe(Effect.map((result) => expectHelperPid(result.stdout)));
        const first = yield* parentPid;
        const second = yield* parentPid;

        expect(blocked).toBe(true);
        expect(second).toBe(first);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("isWindowsCommandNotFound", () => {
  it.effect("matches the localized German cmd.exe error text", () =>
    Effect.gen(function* () {
      const isCommandNotFound = yield* isWindowsCommandNotFound(
        1,
        "wird nicht als interner oder externer Befehl, betriebsfahiges Programm oder Batch-Datei erkannt",
      ).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      expect(isCommandNotFound).toBe(true);
    }),
  );
});
