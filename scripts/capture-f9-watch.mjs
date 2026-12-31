// Capture-only (not for merge): notices when the app stops answering and records why.
// usage: node capture-f9-watch.mjs <out dir> <metro port> <profile 0|1>
// A small question goes to the app's JavaScript over Metro's debugger port twice a second. No timer tick for 3 s is a
// stall: per-thread CPU, the busiest processes and native samples are taken while it lasts, the system log and
// (profile 1) a Hermes CPU profile at 100 Hz when it ends. The app itself is not changed.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { DRAWS_READ, DRAWS_START } from "./capture-draws.mjs";

const [out, port, profile] = [resolve(process.argv[2]), Number(process.argv[3]), process.argv[4] === "1"];
// "page": no running profile, but one of the first 25 s of each timed step (capture-openings.mjs names it in a file).
// "draws": how often each component is drawn in the same 25 s.
const DRAWS = process.argv[4] === "draws";
const PAGE_PROFILE = process.argv[4] === "page" || DRAWS;
const TEST = process.env.F9_TEST === "1";
const STALL_MS = 3_000;
const MAX_STALLS = 14;
mkdirSync(out, { recursive: true });
const store = join(process.cwd(), "node_modules/.pnpm");
const wsDir = readdirSync(store).filter((name) => name.startsWith("ws@8")).at(-1);
const WebSocket = createRequire(join(store, wsDir, "node_modules/ws/package.json"))("ws");

const clock = () => new Date().toISOString().slice(11, 23);
const log = (text) => {
  const line = `F9 ${clock()} ${text}`;
  process.stdout.write(`${line}\n`);
  appendFileSync(join(out, "watch.txt"), `${line}\n`);
};
const run = (command, args, timeout = 20_000) =>
  new Promise((done) => {
    execFile(command, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      done(`${stdout}${error ? `\n[${command}: ${String(error.message).slice(0, 200)} ${String(stderr).slice(0, 200)}]` : ""}`),
    );
  });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function appPid() {
  if (TEST) return Number(process.env.F9_TEST_PID);
  const rows = (await run("ps", ["-Ao", "pid=,comm="])).split("\n");
  const row = rows.find((line) => line.endsWith("/Lecturn.app/Lecturn"));
  return row ? Number.parseInt(row, 10) : null;
}
let pagesBefore = null;
const machine = async () => {
  const [load, swap, pages, busy, large] = await Promise.all([
    run("sysctl", ["-n", "vm.loadavg"]), run("sysctl", ["-n", "vm.swapusage"]), run("vm_stat", []),
    run("ps", ["-Aro", "pid=,pcpu=,time=,comm="]), run("ps", ["-Amo", "pid=,rss=,comm="]),
  ]);
  const short = (line) => line.trim().replace(/\/\S*\//, "").slice(0, 60);
  const top = busy.split("\n").slice(0, 10).map(short);
  const big = large.split("\n").slice(0, 8).map((line) => short(line).replace(/^(\d+)\s+(\d+)/, (_, pid, kb) => `${pid} ${Math.round(kb / 1024)}MB`));
  // vm_stat counts 16 KB pages; the counters are shown as MB per second since the reading before.
  const at = Date.now();
  const read = (name) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(pages)?.[1] ?? 0) / 64;
  const counters = Object.fromEntries(["Pageins", "Pageouts", "Swapins", "Swapouts", "Decompressions", "Compressions"].map((name) => [name, read(name)]));
  const rates = pagesBefore && at > pagesBefore.at
    ? Object.entries(counters).map(([name, value]) => `${name} ${(((value - pagesBefore.counters[name]) * 1000) / (at - pagesBefore.at)).toFixed(0)}`).join(" ") : "";
  pagesBefore = { at, counters };
  return `load ${load.trim()} | swap ${swap.trim().replace(/\s+/g, " ")} | MB free ${read("Pages free").toFixed(0)} compressor ${read("Pages occupied by compressor").toFixed(0)} | MB/s ${rates} | cpu ${top.join(" ; ")} | rss ${big.join(" ; ")}`;
};

// Installed in the app once: a timer that writes down each pause of more than a second as JavaScript saw it.
const INSTALL = `(() => { const g = globalThis; if (!g.__f9) { const s = { gaps: [], last: Date.now() }; g.__f9 = s;
  setInterval(() => { const n = Date.now(); if (n - s.last > 1000) s.gaps.push([s.last, n]); s.last = n; }, 200); }
  return typeof g.__r + "," + typeof g.HermesInternal; })()`;
// The debugger may interrupt running JavaScript to answer, so an answer alone does not mean that the app is free: the age
// of the last tick does. The stack of such an interruption names what is running.
const ASK = `(() => { const s = globalThis.__f9; if (!s) return "none"; const g = s.gaps; s.gaps = []; const age = Date.now() - s.last;
  return JSON.stringify({ g, age, stack: age > 1000 ? String(new Error("f9").stack).slice(0, 6000) : "" }); })()`;

let socket = null;
let nextId = 0;
const waiting = new Map();
let answeredAt = 0;
let stalls = 0;
let profiling = null;

function send(method, params, timeout = 120_000) {
  const id = ++nextId;
  return new Promise((done, fail) => {
    if (!socket || socket.readyState !== 1) return fail(new Error("not connected"));
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error(`${method} got no answer`)); }, timeout);
    waiting.set(id, (reply) => { clearTimeout(timer); reply.error ? fail(new Error(`${method}: ${reply.error.message}`)) : done(reply.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
const evaluate = async (expression, timeout) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true }, timeout))?.result?.value;

function open(url, origin) {
  return new Promise((done) => {
    const candidate = new WebSocket(url, { headers: { origin }, handshakeTimeout: 10_000, maxPayload: 0 });
    const give = (value) => { clearTimeout(timer); done(value); };
    const timer = setTimeout(() => { candidate.terminate(); give(null); }, 12_000);
    candidate.on("open", () => give(candidate));
    candidate.on("error", () => give(null));
  });
}

async function connect() {
  // The simulator reaches Metro over the Mac's own network address; Expo closes sockets with any other Origin.
  const lan = Object.values(networkInterfaces()).flat().filter((entry) => entry && entry.family === "IPv4" && !entry.internal).map((entry) => entry.address);
  const hosts = [...lan, "127.0.0.1"];
  let list = [];
  for (const host of hosts) {
    list = await fetch(`http://${host}:${port}/json/list`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).catch(() => []);
    if (list.length > 0) break;
  }
  const targets = list.filter((entry) => TEST || String(entry.appId).startsWith("com.cloudgatherer.lecturn"));
  for (const target of targets) {
    for (const origin of [...hosts, "localhost"].map((host) => `http://${host}:${port}`)) {
      const candidate = await open(target.webSocketDebuggerUrl, origin);
      if (!candidate) continue;
      socket = candidate;
      candidate.on("message", (data) => {
        const reply = JSON.parse(String(data));
        if (reply.id && waiting.has(reply.id)) { const answer = waiting.get(reply.id); waiting.delete(reply.id); answer(reply); }
      });
      candidate.on("close", (code, reason) => {
        if (socket !== candidate) return;
        socket = null; profiling = null; log(`debugger closed ${code} ${String(reason).slice(0, 120)}`);
        for (const [id, answer] of waiting) { waiting.delete(id); answer({ error: { message: "socket closed" } }); }
      });
      const kind = await evaluate(INSTALL, 60_000).catch((error) => `no: ${error.message}`);
      log(`connected "${target.title ?? ""}" "${target.description ?? ""}" origin ${origin}: ${kind}`);
      if (TEST || String(kind).startsWith("function")) { answeredAt = Date.now(); return true; }
      const closed = socket === null;
      candidate.terminate(); socket = null;
      if (!closed) break; // it answered, but it is another JavaScript world of the app

    }
  }
  return false;
}

async function startProfile() {
  if (!profile || profiling) return;
  if (TEST) await send("Profiler.enable", {}).catch(() => undefined);
  await send("Profiler.start", {}).then(() => { profiling = Date.now(); }, (error) => { log(`profile not started: ${error.message}`); profiling = Number.POSITIVE_INFINITY; });
}
async function stopProfile(name) {
  if (!profile || !profiling || profiling === Number.POSITIVE_INFINITY) return;
  const since = profiling;
  const result = await send("Profiler.stop", {}).catch((error) => { log(`profile not stopped: ${error.message}`); return null; });
  profiling = null;
  if (name && result) {
    writeFileSync(join(out, `${name}.cpuprofile`), JSON.stringify(result.profile ?? result));
    log(`${name}: profile of ${((Date.now() - since) / 1000).toFixed(1)} s saved`);
  }
}

let openingSeen = "";
async function pageProfile(shot) {
  const from = Date.now();
  if (DRAWS) { // counting costs time too, so a part has either this or the profile
    log(`draws of ${shot}: ${await evaluate(DRAWS_START)} after ${Date.now() - from} ms`);
    await sleep(25_000);
    writeFileSync(join(out, `draws-${shot}.json`), String(await evaluate(DRAWS_READ)));
    log(`draws of ${shot}: ${((Date.now() - from) / 1000).toFixed(1)} s saved`);
    return;
  }
  await send("Profiler.start", {});
  log(`page profile of ${shot} started after ${Date.now() - from} ms`);
  await sleep(25_000); // each timed step lasts 30 s longer than the app needs to call it ready
  const result = await send("Profiler.stop", {});
  writeFileSync(join(out, `page-${shot}.cpuprofile`), JSON.stringify(result.profile ?? result));
  log(`page profile of ${shot}: ${((Date.now() - from) / 1000).toFixed(1)} s saved`);
}

// JavaScript's own memory, read without a collection. Every minute is enough to see whether it grows.
async function heap() {
  const use = await send("Runtime.getHeapUsage", {}, 60_000);
  log(`heap used ${Math.round(use.usedSize / 1_048_576)} MB of ${Math.round(use.totalSize / 1_048_576)} MB`);
}

// Native stacks of the app. Off: "sample" stops the app while it works, on a full Mac for many seconds, and so makes
// the very stall that this script looks for.
async function sample(pid, file) {
  if (process.env.F9_SAMPLE !== "1") return "[off: it stops the app]";
  const said = await run("sudo", ["-n", "/usr/bin/sample", String(pid), "2", "10", "-file", file], 40_000);
  return existsSync(file) ? "saved" : said.trim().slice(0, 300);
}

async function threads(pid) {
  // Two readings one second apart: the CPU time that each thread used in between.
  const read = async () => (await run("ps", ["-M", String(pid)])).split("\n");
  const [first, at] = [await read(), Date.now()];
  await sleep(1_000);
  return { ms: Date.now() - at, first, second: await read() };
}

async function stall(pid) {
  stalls += 1;
  const name = `stall${String(stalls).padStart(2, "0")}`;
  const from = answeredAt;
  log(`${name} BEGIN no answer since ${new Date(from).toISOString().slice(11, 23)} pid ${pid}`);
  log(`${name} machine ${await machine()}`);
  const before = await threads(pid);
  writeFileSync(join(out, `${name}-threads.txt`), `one second apart (${before.ms} ms)\n${before.first.join("\n")}\n----\n${before.second.join("\n")}\n`);
  for (let i = 1; i <= 3 && answeredAt === from && socket; i++) {
    const file = join(out, `${name}-sample${i}.txt`);
    const began = clock();
    const said = await sample(pid, file);
    log(`${name} sample ${i} began ${began}, answered since: ${answeredAt !== from}, ${said}`);
    if (answeredAt === from) await sleep(1_500);
  }
  while (answeredAt === from && socket && Date.now() - from < 180_000) await sleep(200);
  log(`${name} END ${answeredAt === from ? "without an answer" : `after ${((answeredAt - from) / 1000).toFixed(1)} s`}`);
  log(`${name} machine ${await machine()}`);
  await stopProfile(name);
  await startProfile();
  if (!TEST) {
    const seconds = Math.ceil((Date.now() - from) / 1000) + 5;
    const system = await run("xcrun", ["simctl", "spawn", "booted", "log", "show", "--last", `${Math.min(seconds, 90)}s`, "--style", "compact", "--predicate", 'process == "Lecturn"'], 90_000);
    writeFileSync(join(out, `${name}-system.txt`), system.split("\n").slice(-3_000).join("\n"));
  }
}

log(`start, profile ${profile}, out ${out}, processors and memory ${(await run("sysctl", ["-n", "hw.ncpu", "hw.memsize"])).trim().replace("\n", " ")}`);
let lastMachine = 0;
let lastHeap = 0;
let asked = false;
let busy = null;
let proved = false;
for (;;) {
  const now = Date.now();
  if (now - lastMachine > 15_000) { lastMachine = now; void machine().then((text) => log(`machine ${text}`)); }
  if (!socket) {
    asked = false;
    if (await connect().catch((error) => { log(`connect: ${error.message}`); return false; })) {
      await startProfile().catch(() => undefined);
      if (!proved) { // one sample of the healthy app, to compare with and to know that sampling works at all
        proved = true;
        const pid = await appPid();
        void sample(pid, join(out, "sample-healthy.txt")).then((said) => log(`healthy sample of ${pid}: ${said}`));
      }
    } else await sleep(2_000);
    continue;
  }
  if (PAGE_PROFILE) {
    let shot = "";
    try { shot = readFileSync(join(out, "opening-now"), "utf8"); } catch { /* no opening yet */ }
    if (shot && shot !== openingSeen) { openingSeen = shot; void pageProfile(shot).catch((error) => log(`page profile of ${shot} failed: ${error.message}`)); }
  }
  if (now - lastHeap > 60_000) { lastHeap = now; void heap().catch((error) => log(`heap: ${error.message}`)); }
  if (!asked) {
    asked = true;
    evaluate(ASK).then(async (value) => {
      if (value === "none") { await evaluate(INSTALL).catch(() => undefined); answeredAt = Date.now(); }
      else {
        const { g, age, stack } = JSON.parse(value);
        for (const [a, b] of g) log(`js pause ${((b - a) / 1000).toFixed(1)} s from ${new Date(a).toISOString().slice(11, 23)}`);
        if (age <= 1_000) answeredAt = Date.now();
        else {
          log(`js interrupted, last tick ${(age / 1000).toFixed(1)} s ago`);
          appendFileSync(join(out, "stacks.txt"), `${clock()} last tick ${age} ms ago\n${stack}\n\n`);
        }
      }
    }).catch((error) => {
      if (!socket) return;
      log(`ask: ${error.message}`);
      if (!error.message.includes("got no answer")) socket.terminate(); // the app was started anew: connect again
    }).finally(() => { asked = false; });
  }
  if (!busy && Date.now() - answeredAt > STALL_MS && stalls < MAX_STALLS) {
    const pid = await appPid();
    if (pid) busy = stall(pid).catch((error) => log(`stall: ${error.message}`)).finally(() => { busy = null; });
  }
  // Keeps the running profile short, so a stall's profile holds little else.
  if (!busy && profiling && now - profiling > 45_000) { busy = stopProfile(null).then(startProfile).catch(() => undefined).finally(() => { busy = null; }); }
  // This process needs almost nothing. When it wakes up late itself, the whole Mac was held up, not the app.
  const slept = Date.now();
  await sleep(500);
  if (Date.now() - slept > 1_500) log(`watcher itself late by ${((Date.now() - slept - 500) / 1000).toFixed(1)} s`);
}
