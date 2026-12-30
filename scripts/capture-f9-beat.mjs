// Capture-only (not for merge): watches a release build, which has no Metro and no debugger.
// usage: node capture-f9-beat.mjs <out dir>
// The app itself writes a sign of life twice a second (CaptureF9Beat.swift, the same on both sides): the age of the last
// tick of its UI thread and of its JavaScript, and its memory. This process only reads that file, the app's connections
// and the process list. "own" is how late the app's writer was: high there and here means that the whole Mac was held up.
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const out = resolve(process.argv[2]);
const TEST_CACHES = process.env.F9_TEST_CACHES;
const STALL_MS = 3_000;
mkdirSync(out, { recursive: true });
const stamp = (at) => new Date(at).toISOString().slice(11, 23);
const log = (text) => {
  const line = `F9 ${stamp(Date.now())} ${text}`;
  process.stdout.write(`${line}\n`);
  appendFileSync(join(out, "watch.txt"), `${line}\n`);
};
const run = (command, args, timeout = 30_000) =>
  new Promise((done) => execFile(command, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (_error, stdout) => done(String(stdout))));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let caches = TEST_CACHES ?? null;
async function findCaches() {
  if (TEST_CACHES) return;
  const path = (await run("xcrun", ["simctl", "get_app_container", "booted", "com.cloudgatherer.lecturn", "data"])).trim();
  const next = path.startsWith("/") ? `${path}/Library/Caches` : null;
  if (next && next !== caches) { caches = next; logged = 0; log(`app folder ${path}`); }
}

// The app's own lines: a sign of life every 5 s, each late one, and its messages about lost connections.
let logged = 0;
function copyAppLog() {
  if (!caches) return;
  try {
    const path = `${caches}/CaptureF9Log`;
    if (statSync(path).size < logged) logged = 0;
    const text = readFileSync(path).subarray(logged);
    if (text.length > 0) appendFileSync(join(out, "app-log.txt"), text);
    logged += text.length;
  } catch { /* the app has not written yet */ }
}

const mb = (kb) => `${Math.round(Number(kb) / 1024)}MB`;
async function machine() {
  const [load, swap, pages, list] = await Promise.all([
    run("sysctl", ["-n", "vm.loadavg"]), run("sysctl", ["-n", "vm.swapusage"]), run("vm_stat", []),
    run("ps", ["-Ao", "pid=,pcpu=,time=,rss=,command="]),
  ]);
  const rows = list.split("\n").map((line) => /^\s*(\d+)\s+([\d.]+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .map(([, pid, cpu, time, rss, command]) => ({ pid, cpu: Number(cpu), time, rss: Number(rss), command }));
  const app = rows.find((row) => /\/Lecturn\.app\/Lecturn( |$)/.test(row.command));
  const nodes = rows.filter((row) => /(^|\/)node /.test(row.command) && row.rss > 60_000);
  const top = [...rows].sort((a, b) => b.cpu - a.cpu).slice(0, 6);
  const name = (row) => row.command.split(" ")[0].split("/").at(-1).slice(0, 30);
  const args = (row) => row.command.split(" ").slice(1).map((part) => part.split("/").slice(-2).join("/")).join(" ").slice(0, 70);
  const read = (key) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(pages)?.[1] ?? 0) * Number(/page size of (\d+)/.exec(pages)?.[1] ?? 4096) / 1_048_576;
  if (app) log(`APP pid ${app.pid} cpu ${app.cpu} time ${app.time} rss ${mb(app.rss)}`);
  log(`machine load ${load.trim()} | swap ${swap.trim().replace(/\s+/g, " ")} | MB free ${read("Pages free").toFixed(0)} inactive ${read("Pages inactive").toFixed(0)} compressor ${read("Pages occupied by compressor").toFixed(0)}`
    + ` | cpu ${top.map((row) => `${row.pid} ${row.cpu} ${row.time} ${name(row)}`).join(" ; ")} | node ${nodes.map((row) => `${row.pid} ${mb(row.rss)} ${row.time} ${args(row)}`).join(" ; ")}`);
  return Number(app?.pid ?? process.env.F9_TEST_PID ?? 0) || null;
}

// A lost and renewed connection has a new local port, so a change here is a drop that needs no word from the app.
let connections = "";
async function network(pid) {
  if (!pid) return;
  const list = await run("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:ESTABLISHED", "-Fn"]);
  const now = [...new Set(list.split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1).replace(/^.*:(\d+)->.*:(\d+)$/, "$2 from $1")))].sort().join(", ");
  if (now !== connections) { connections = now; log(`connections: ${now || "none"}`); }
}

log(`start, processors and memory ${(await run("sysctl", ["-n", "hw.ncpu", "hw.memsize"])).trim().replace("\n", " ")}`);
let pid = null;
let lastMachine = 0;
let lastNetwork = 0;
let lastFind = 0;
let stall = null;
let count = 0;
let running = null;
for (;;) {
  const now = Date.now();
  if (now - lastFind > 20_000) { lastFind = now; await findCaches(); }
  if (!running && now - lastMachine > 10_000) { lastMachine = now; running = machine().then((found) => { pid = found; }).catch(() => undefined).finally(() => { running = null; }); }
  if (now - lastNetwork > 3_000) { lastNetwork = now; void network(pid).catch(() => undefined); copyAppLog(); }
  let beat = null;
  try {
    const found = /^(\d+) main=(-?\d+) js=(-?\d+) own=(-?\d+) mb=(-?\d+)/.exec(readFileSync(`${caches}/CaptureF9Beat`, "utf8"));
    if (found) beat = { at: Number(found[1]), main: Number(found[2]), js: Number(found[3]), own: Number(found[4]), mb: Number(found[5]) };
  } catch { /* the app has not written yet */ }
  // A beat of an app that has ended is not a stall; the process list says so within 10 s.
  if (beat && pid) {
    const file = Date.now() - beat.at;
    const late = { main: beat.main + file, js: beat.js + file, file };
    const worst = Math.max(late.main, late.js);
    if (worst > STALL_MS && !stall) {
      count += 1;
      stall = { name: `stall${String(count).padStart(2, "0")}`, from: Date.now() - worst, main: 0, js: 0, file: 0 };
      log(`${stall.name} BEGIN since ${stamp(stall.from)} main ${late.main} js ${late.js} file ${file} ms`);
    }
    if (stall) {
      for (const key of ["main", "js", "file"]) stall[key] = Math.max(stall[key], late[key]);
      if (worst < 1_500) {
        log(`${stall.name} END after ${((Date.now() - stall.from) / 1000).toFixed(1)} s, longest main ${(stall.main / 1000).toFixed(1)} js ${(stall.js / 1000).toFixed(1)} file ${(stall.file / 1000).toFixed(1)} s, app ${beat.mb} MB`);
        stall = null;
      }
    }
  } else if (stall && !pid) { log(`${stall.name} END the app is gone`); stall = null; }
  const slept = Date.now();
  await sleep(500);
  if (Date.now() - slept > 1_500) log(`watcher itself late by ${((Date.now() - slept - 500) / 1000).toFixed(1)} s`);
}
