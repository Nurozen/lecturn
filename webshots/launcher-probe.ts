// node launcher-probe.ts <source tree> <stave stand-in>: runs short commands through the server's process launcher,
// with and without stdin, and says what comes back. Starts no server.
import * as util from "node:util";
const [tree, stave] = process.argv.slice(2);
const mod = (p: string) => import(`${tree}/${p}`);
const Effect = await mod("apps/server/node_modules/effect/dist/Effect.js");
const Layer = await mod("apps/server/node_modules/effect/dist/Layer.js");
const Exit = await mod("apps/server/node_modules/effect/dist/Exit.js");
const NodeServices = await mod("apps/server/node_modules/@effect/platform-node/dist/NodeServices.js");
const ProcessLauncher = await mod("apps/server/src/process/ProcessLauncher.ts");
const NonBlockingSpawner = await mod("apps/server/src/process/NonBlockingSpawner.ts");
const ProcessRunner = await mod("apps/server/src/processRunner.ts");

const cases: Array<[string, string, string[], string | undefined]> = [
  ["stave help, no stdin", stave!, ["space", "status", "--help"], undefined],
  ["stave help, empty stdin", stave!, ["space", "status", "--help"], ""],
  ["sh, no stdin", "/bin/sh", ["-c", "echo hello"], undefined],
  ["sh, empty stdin", "/bin/sh", ["-c", "echo hello"], ""],
  ["sh slow, empty stdin", "/bin/sh", ["-c", "sleep 0.3; echo hello"], ""],
  ["cat, empty stdin", "/bin/cat", [], ""],
  ["cat, stdin with text", "/bin/cat", [], "text"],
  ["sh that ignores its stdin text", "/bin/sh", ["-c", "sleep 0.2; echo hello"], "text"],
  ["git, no stdin", "git", ["--version"], undefined],
];
const program = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const launcher = yield* ProcessLauncher.ProcessLauncher;
  for (const [name, command, args, stdin] of cases) {
    const runs = yield* Effect.forEach(
      Array.from({ length: 24 }),
      () =>
        Effect.exit(
          runner.run({ command, args, ...(stdin === undefined ? {} : { stdin }), timeout: "10 seconds", timeoutBehavior: "timedOutResult" }),
        ),
      { concurrency: 4 },
    );
    const seen = new Map<string, number>();
    for (const run of runs) {
      const text = Exit.isSuccess(run)
        ? `ok ${JSON.stringify({ out: run.value.stdout.slice(0, 30), code: run.value.code, timedOut: run.value.timedOut })}`
        : `FAILED ${util.inspect(run.cause, { depth: 6 }).replace(/\s+/g, " ").slice(0, 900)}`;
      seen.set(text, (seen.get(text) ?? 0) + 1);
    }
    for (const [text, count] of seen) console.log(`  ${name}: ${count} x ${text}`);
  }
  console.log("  launcher running:", (yield* launcher.currentPid) !== undefined);
});
const modes = {
  "plain Node spawner": NodeServices.layer,
  "with the env trampoline": NonBlockingSpawner.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  "with the process launcher": ProcessLauncher.layerServer.pipe(Layer.provideMerge(NodeServices.layer)),
};
for (const [name, layer] of Object.entries(modes)) {
  console.log(`== ${name}`);
  await Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(layer))))));
}
