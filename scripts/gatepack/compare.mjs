// Two builds against each other in alternating blocks: how often does a start with terminals crash?
// compare.mjs --exe <this> --resources <dir> --other-exe <nightly> --other-resources <dir> [--minutes 38] [--scale 1]
// Counts only. A crash is a result here, not a failed step.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { envOf, here, homeOf, say, win, WORK } from "./lib.mjs";

const { values } = parseArgs({ options: {
  exe: { type: "string" }, resources: { type: "string" }, "other-exe": { type: "string" }, "other-resources": { type: "string" },
  minutes: { type: "string", default: "38" }, scale: { type: "string", default: "1" },
} });
const sides = [
  { name: "this build", exe: values.exe, resources: values.resources },
  { name: "nightly 190", exe: values["other-exe"], resources: values["other-resources"] },
];
const AT_ONCE = 4;
const BLOCK = 20;
const stopAt = Date.now() + Number(values.minutes) * 60_000;
const home = homeOf("compare");
mkdirSync(join(home, "lecturn", "userdata"), { recursive: true });

const terminals = (stay, mode) => (side) => [join(here, "terminals.cjs"), side.resources, String(stay), mode];
const natives = (side) => [join(here, "natives.cjs"), side.resources, "server pty", "500"];
// "times" is for each side.
const groups = [
  { part: "a", what: "as in the app, no report, stay 0.5 s", args: terminals(500, "plain"), times: 160 },
  { part: "a", what: "as in the app, no report, stay 2 s", args: terminals(2000, "plain"), times: 160 },
  { part: "b", what: "the earlier test, with report", args: natives, times: 200 },
  { part: "c", what: "as in the app, then the report", args: terminals(500, "report"), times: 40 },
  { part: "d", what: "no terminal, two idle threads, then the report", args: terminals(0, "threads"), times: 60 },
];

const start = (side, args, before = []) => new Promise((resolve) => {
  const [file, ...rest] = [...before, side.exe, ...args];
  const child = spawn(file, rest, { cwd: home, env: envOf("compare", { ELECTRON_RUN_AS_NODE: "1", _NO_DEBUG_HEAP: "1" }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let errors = "";
  let late = false;
  const timer = setTimeout(() => { late = true; child.kill(); }, 90_000);
  child.stdout.on("data", (data) => { out += data; });
  child.stderr.on("data", (data) => { errors += data; });
  child.on("error", (error) => { clearTimeout(timer); resolve({ kind: "other", end: String(error.code), out, errors }); });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    const last = out.trim().split(/\r?\n/).at(-1)?.slice(0, 160);
    if (code === 0) return resolve({ kind: "good", end: "good", out, errors });
    // Windows gives a crash as a status from 0xC0000000 up; elsewhere it is a signal.
    const crash = !late && (code === null || code >= 0xc0000000);
    resolve({ kind: crash ? "crash" : "other", end: `${late ? "no end in 90 s" : code === null ? signal : `0x${code.toString(16)}`} after "${last}"`, out, errors });
  });
});
const many = async (count, run) => {
  let left = count;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left > 0) { left -= 1; await run(); } }));
};

const logs = Array.from({ length: 2001 }, () => 0);
for (let i = 2; i < logs.length; i += 1) logs[i] = logs[i - 1] + Math.log(i);
const choose = (n, k) => logs[n] - logs[k] - logs[n - k];
/** Fisher's exact test: a of n here, b of m there. */
const fisher = (a, n, b, m) => {
  const total = a + b;
  const chance = (k) => Math.exp(choose(n, k) + choose(m, total - k) - choose(n + m, total));
  let more = 0;
  let both = 0;
  for (let k = Math.max(0, total - m); k <= Math.min(n, total); k += 1) {
    if (k >= a) more += chance(k);
    if (chance(k) <= chance(a) * (1 + 1e-9)) both += chance(k);
  }
  return `p ${Math.min(1, both).toFixed(3)}, p for more here ${Math.min(1, more).toFixed(3)}`;
};

for (const group of groups) {
  group.times = Math.ceil(group.times * Number(values.scale));
  group.counts = sides.map(() => ({ starts: 0, crash: 0, other: 0, ms: 0, ends: {} }));
}
let turn = 0;
let example;
const runBlock = async (group) => {
  const order = turn % 2 === 0 ? [0, 1] : [1, 0];
  turn += 1;
  const size = Math.min(BLOCK, group.times - group.counts[0].starts);
  for (const index of order) {
    const count = group.counts[index];
    const began = Date.now();
    await many(size, async () => {
      const result = await start(sides[index], group.args(sides[index]));
      example ??= result.out;
      count.starts += 1;
      if (result.kind !== "good") {
        count[result.kind] += 1;
        const words = result.errors.split(/\r?\n/).filter((line) => line.trim() !== "" && !/Warning|trace-warnings/.test(line)).slice(0, 12).join("\n");
        if (count[result.kind] <= 2) say(`${group.part} ${sides[index].name}: ${result.end}; error stream: ${words.slice(0, 1200) || "nothing"}`);
      }
      count.ends[result.end] = (count.ends[result.end] ?? 0) + 1;
    });
    count.ms += Date.now() - began;
  }
  say(`${group.part} | ${group.what} |`, group.counts.map((count, i) => `${sides[i].name}: ${count.crash} crashed, ${count.other} other of ${count.starts}`).join(" | "));
};
// The two halves of a) in turns, then the rest one after the other.
const queue = [];
const halves = groups.filter(({ part }) => part === "a");
for (let done = 0; done < halves[0].times; done += BLOCK) queue.push(...halves);
for (const group of groups.filter(({ part }) => part !== "a")) for (let done = 0; done < group.times; done += BLOCK) queue.push(group);
let skipped = 0;
for (const group of queue) {
  if (Date.now() > stopAt) { skipped += 1; continue; }
  await runBlock(group);
}

say("one start as an example:", JSON.stringify(example?.slice(0, 400)));
if (skipped > 0) say(`time limit: ${skipped} blocks of ${BLOCK} a side not run`);
say("RESULT");
for (const part of ["a", "b", "c", "d"]) {
  const sum = (index, key) => groups.filter((group) => group.part === part).reduce((all, group) => all + group.counts[index][key], 0);
  const [n, m] = [sum(0, "starts"), sum(1, "starts")];
  say(`${part} crashed: ${sum(0, "crash")} of ${n} here, ${sum(1, "crash")} of ${m} in the nightly, ${fisher(sum(0, "crash"), n, sum(1, "crash"), m)}`);
  say(`${part} other bad ends: ${sum(0, "other")} of ${n} here, ${sum(1, "other")} of ${m} in the nightly, ${fisher(sum(0, "other"), n, sum(1, "other"), m)}`);
}
for (const group of groups) for (const [i, count] of group.counts.entries())
  say(`${group.part} | ${group.what} | ${sides[i].name} | ${Math.round(count.ms / 1000)} s |`, JSON.stringify(count.ends));

// Which module? Only after the counting, because a debugger changes the timing. Names and offsets only.
if (win) {
  const debuggerExe = "C:\\Program Files (x86)\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe";
  const dumps = join(WORK, "dumps");
  const files = existsSync(dumps) ? readdirSync(dumps) : [];
  say(`dumps kept by Windows: ${files.length}; debugger on this runner: ${existsSync(debuggerExe) ? "yes" : "no"}`);
  const show = (text) => text.split(/\r?\n/).filter((line) => /ExceptionAddress|ExceptionCode|Last event|^\s*[0-9a-f]{2} [0-9a-f`]+ [0-9a-f`]+ /i.test(line)).map((line) => line.slice(0, 160)).join("\n");
  const commands = ".lastevent; .exr -1; kn 14; q";
  if (existsSync(debuggerExe)) {
    for (const file of files.slice(0, 4)) {
      const result = spawnSync(debuggerExe, ["-z", join(dumps, file), "-c", commands], { encoding: "utf8", timeout: 60_000 });
      say(`dump ${file.replace(/\.\d+\.dmp$/, "")}\n${show(result.stdout ?? "")}`);
    }
    for (const side of sides) {
      let caught = 0;
      let tried = 0;
      const until = Date.now() + 150_000;
      await many(60, async () => {
        if (caught >= 2 || Date.now() > until) return;
        tried += 1;
        const { out } = await start(side, natives(side), [debuggerExe, "-g", "-c", commands]);
        if (caught >= 2 || !/ExceptionCode: c0000(?!005)/i.test(out)) return;
        caught += 1;
        say(`${side.name}, crash under the debugger\n${show(out)}`);
      });
      say(`${side.name}: ${caught} crashes caught in ${tried} starts under the debugger`);
    }
  }
}
