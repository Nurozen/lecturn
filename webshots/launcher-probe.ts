// node launcher-probe.ts <source tree> <stave stand-in>: runs short commands through the way the server starts
// commands, with and without stdin, and says what comes back. Works on main and on head. Starts no server.
import * as util from "node:util";
const RUNS = 96;
const [tree, stave] = process.argv.slice(2);
const mod = (p: string) => import(`${tree}/${p}`);
const Effect = await mod("apps/server/node_modules/effect/dist/Effect.js");
const Layer = await mod("apps/server/node_modules/effect/dist/Layer.js");
const Exit = await mod("apps/server/node_modules/effect/dist/Exit.js");
const NodeServices = await mod("apps/server/node_modules/@effect/platform-node/dist/NodeServices.js");
const NonBlockingSpawner = await mod("apps/server/src/process/NonBlockingSpawner.ts");
const ProcessRunner = await mod("apps/server/src/processRunner.ts");

const cases: Array<[string, string, string[], string | undefined]> = [
  ["stave help, no stdin", stave!, ["space", "status", "--help"], undefined],
  ["stave help, empty stdin", stave!, ["space", "status", "--help"], ""],
  ["stave help, stdin with text", stave!, ["space", "status", "--help"], "text"],
  ["sh, no stdin", "/bin/sh", ["-c", "echo hello"], undefined],
  ["sh, empty stdin", "/bin/sh", ["-c", "echo hello"], ""],
  ["sh, stdin with text it never reads", "/bin/sh", ["-c", "echo hello"], "text"],
  ["true, no stdin", "true", [], undefined],
  ["true, empty stdin", "true", [], ""],
  ["true, stdin with text", "true", [], "text"],
  ["wc, 1 MB of stdin", "wc", ["-c"], "x".repeat(1_000_000)],
  ["sh slow, empty stdin", "/bin/sh", ["-c", "sleep 0.3; echo hello"], ""],
  ["cat, empty stdin", "/bin/cat", [], ""],
  ["cat, stdin with text", "/bin/cat", [], "text"],
  ["sh that ignores its stdin text", "/bin/sh", ["-c", "sleep 0.2; echo hello"], "text"],
  ["git, no stdin", "git", ["--version"], undefined],
];
const program = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  for (const concurrency of [4, 24])
  for (const [title, command, args, stdin] of cases) {
    const name = `${concurrency} at once, ${title}`;
    const runs = yield* Effect.forEach(
      Array.from({ length: RUNS }),
      () =>
        Effect.exit(
          runner.run({ command, args, ...(stdin === undefined ? {} : { stdin }), timeout: "10 seconds", timeoutBehavior: "timedOutResult" }),
        ),
      { concurrency },
    );
    const seen = new Map<string, number>();
    for (const run of runs) {
      const text = Exit.isSuccess(run)
        ? `ok ${JSON.stringify({ out: run.value.stdout.slice(0, 30), code: run.value.code, timedOut: run.value.timedOut })}`
        : `FAILED ${util.inspect(run.cause, { depth: 6 }).replace(/\s+/g, " ").slice(0, 900)}`;
      seen.set(text, (seen.get(text) ?? 0) + 1);
    }
    for (const [text, count] of seen) console.log(`  ${name}: ${count} x ${text}`);
    console.log(`TALLY | ${name} | ${runs.filter((run) => Exit.isSuccess(run)).length} of ${RUNS} ended well`);
  }
});
const modes = {
  "the server's way (env trampoline)": NonBlockingSpawner.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  "plain Node spawner, for comparison": NodeServices.layer,
};
for (const [name, layer] of Object.entries(modes)) {
  console.log(`== ${name}`);
  await Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(layer))))));
}
