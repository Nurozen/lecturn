// Capture-only (not for merge), F9 start job: starts the finished release apps of both sides in turn and counts the
// connections that are replaced. node scripts/capture-starts.mjs <out folder> <minutes>
// The connections come from the socket log of capture-tick.mjs: opened, bytes, the client's end, closed with its age.
// SIDES = [{ side, tree, source }], the branch first. Each side has its own servers and sources. There is ONE simulator: the two apps
// have the same identifier and are swapped in blocks (two simulators at once had a load of 301 in run 52903707421).
import { execFile, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";

const out = resolve(process.argv[2]);
const endAt = Date.now() + Number(process.argv[3]) * 60_000;
const bundle = "com.cloudgatherer.lecturn";
const sides = JSON.parse(process.env.SIDES);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const clock = (at = Date.now()) => new Date(at).toISOString().slice(11, 23);
const say = (line) => { console.log(`${clock()} ${line}`); appendFileSync(join(out, "starts.txt"), `${clock()} ${line}\n`); };
const run = (command, args, timeout = 120_000, env = process.env) =>
  new Promise((done) => execFile(command, args, { timeout, maxBuffer: 64 << 20, env }, (error, stdout, stderr) =>
    done({ ok: !error, text: String(stdout), why: error ? `${error.message} ${stderr}`.slice(0, 400) : "" })));
const simctl = (args, timeout) => run("xcrun", ["simctl", ...args], timeout);
const must = async (promise, what) => { const r = await promise; if (!r.ok) throw new Error(`${what}: ${r.why}`); return r.text.trim(); };
const children = [];

// The finished capture app deletes its stored credentials at each start, so it could never start "already paired". One byte
// of the copy changes the name of that call in the script file; the call is optional and then does nothing. Same on both sides.
function keepCredentials(side, app) {
  const file = join(app, "main.jsbundle");
  const data = readFileSync(file);
  const at = data.indexOf("prepareShowcaseCapture");
  if (at < 0 || data.indexOf("prepareShowcaseCapture", at + 1) >= 0) throw new Error(`the wipe call is not there once in ${file}`);
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const original = hash(data);
  const old = data[at + 7];
  data[at + 7] = "X".charCodeAt(0);
  writeFileSync(file, data);
  const written = readFileSync(file);
  say(`CHANGED COPY ${side} main.jsbundle: original sha256 ${original}, offset ${at + 7}, byte 0x${old.toString(16)} "${String.fromCharCode(old)}" -> 0x${written[at + 7].toString(16)} "${String.fromCharCode(written[at + 7])}", sha256 now ${hash(written)}`);
  written[at + 7] = old;
  if (hash(written) !== original) throw new Error(`${side}: the copy differs in more than this byte`);
  say(`CHANGED COPY ${side}: with that byte put back the hash is the original's, so nothing else differs`);
}

async function startSide(s) {
  s.dir = join(out, s.side); s.work = join(process.env.RUNNER_TEMP, `starts-${s.side}`);
  rmSync(s.work, { recursive: true, force: true });
  mkdirSync(s.dir, { recursive: true }); mkdirSync(s.work, { recursive: true });
  s.app = join(s.work, "Lecturn.app"); cpSync(s.source, s.app, { recursive: true, verbatimSymlinks: true }); keepCredentials(s.side, s.app);
  s.pairs = 0; s.starts = []; s.paired = false;
  const log = openSync(join(s.dir, "servers.txt"), "a");
  children.push(spawn("node", ["scripts/capture-servers.ts", s.work], {
    cwd: s.tree, stdio: ["ignore", log, log],
    env: { ...process.env, F9_DIR: s.dir, NODE_OPTIONS: `--import=${join(s.tree, "scripts/capture-tick.mjs")}` },
  }));
  for (let i = 0; !existsSync(join(s.work, "servers.json")); i += 1) { if (i > 1_200) throw new Error(`${s.side}: the servers did not come up`); await wait(1_000); }
  s.servers = JSON.parse(readFileSync(join(s.work, "servers.json"), "utf8"));
  say(`${s.side} servers ${s.servers.map((x) => `${x.label}:${x.port}`).join(", ")}`);
}

/** A second simulator took more than two minutes to boot in run 52903707421; bootstatus -b boots one that is not up yet. */
async function boot(s) {
  const r = await simctl(["boot", s.udid], 600_000);
  if (!r.ok) say(`${s.side} boot said: ${r.why}`);
  await must(simctl(["bootstatus", s.udid, "-b"], 900_000), "bootstatus");
}

async function startSimulator(like) {
  const sim = { side: "the", dir: out };
  sim.udid = await must(simctl(["create", "starts", like.type, like.runtime], 600_000), "create");
  for (const s of sides) s.udid = sim.udid;
  await boot(sim);
  for (const key of ["SBChamoisWindowingEnabled", "SBMedusaMultitaskingEnabled", "SBFlexibleWindowingPreviouslyEnabledAutomaticStageCreation"]) await simctl(["spawn", sim.udid, "defaults", "write", "com.apple.springboard", key, "-bool", "false"]);
  for (const domain of ["com.apple.keyboard.preferences", "com.apple.Preferences"]) await simctl(["spawn", sim.udid, "defaults", "write", domain, "AutomaticMinimizationEnabled", "-bool", "NO"]);
  await simctl(["shutdown", sim.udid], 600_000); await boot(sim);
  await simctl(["ui", sim.udid, "appearance", "light"]);
  const log = openSync(join(out, "app-active.txt"), "a");
  children.push(spawn("xcrun", ["simctl", "spawn", sim.udid, "log", "stream", "--style", "compact", "--level", "info", "--predicate",
    'process == "Lecturn" AND category != "PointerLockState" AND category != "UIPeripheralHost" AND (eventMessage CONTAINS[c] "deactivation reason" OR eventMessage CONTAINS "applicationState" OR eventMessage CONTAINS "activationState" OR eventMessage CONTAINS "lifecycle")'],
    { stdio: ["ignore", log, log] }));
  say(`simulator ${sim.udid} is ready`);
}

function keepAppLog(s) { try { appendFileSync(join(s.dir, "app-log.txt"), readFileSync(join(s.caches, "CaptureF9Log"))); } catch { /* none yet */ } }

let installed = null;
async function install(s) {
  if (installed) keepAppLog(installed); // the other side's app may be the one that goes now
  for (const side of sides) side.paired = false;
  installed = s;
  await simctl(["terminate", s.udid, bundle]); await simctl(["uninstall", s.udid, bundle]); await simctl(["keychain", s.udid, "reset"]);
  await must(simctl(["install", s.udid, s.app], 600_000), "install");
  s.caches = join(await must(simctl(["get_app_container", s.udid, bundle, "data"]), "container"), "Library/Caches");
  s.paired = false;
}

async function pairingUrls(s) {
  const name = join(s.work, `pair-${(s.pairs += 1)}`); writeFileSync(name, "");
  for (let i = 0; !existsSync(`${name}.json`); i += 1) { if (i > 1_200) throw new Error(`${s.side}: no pairing addresses`); await wait(250); }
  return readFileSync(`${name}.json`, "utf8");
}

/** Every WebSocket opened between two times, with its end if it has one. The log has the time of day only. */
function sockets(s, from, to = Infinity) {
  const list = [];
  for (const name of readdirSync(s.dir)) {
    const port = Number(/^server-sockets-(\d+)\.txt$/.exec(name)?.[1]);
    if (!port) continue;
    const live = new Map(); // by the client's port
    for (const line of readFileSync(join(s.dir, name), "utf8").split("\n")) {
      const time = /^\d\d:\d\d:\d\d\.\d{3}/.exec(line)?.[0];
      const client = Number(/from (\d+)/.exec(line)?.[1]);
      if (!time || !client) continue;
      let t = Date.parse(`${new Date(from).toISOString().slice(0, 10)}T${time}Z`);
      if (t < from - 43_200_000) t += 86_400_000;
      if (line.includes(" OPEN ")) {
        const it = { port, client, at: t, in: 0, out: 0 };
        live.set(client, it);
        if (t >= from && t <= to) list.push(it);
        continue;
      }
      const it = live.get(client);
      if (!it) continue;
      const bytes = /in (\d+) out (\d+)/.exec(line);
      if (bytes) { it.in = Number(bytes[1]); it.out = Number(bytes[2]); }
      if (line.includes("client's end arrived")) it.clientEnd = t;
      if (line.includes(" CLOSED ")) { it.closed = t; it.age = Number(/after ([\d.]+) s/.exec(line)?.[1]); live.delete(client); }
    }
  }
  return list.sort((a, b) => a.at - b.at);
}

const shot = (s, name) => simctl(["io", s.udid, "screenshot", "--type=jpeg", join(s.dir, `${name}.jpg`)], 60_000);
const footprint = (s) => { try { return Number(/mb=(\d+)/.exec(readFileSync(join(s.caches, "CaptureF9Beat"), "utf8"))?.[1]); } catch { return null; } };

async function launch(s, urls, scene = "threads") {
  mkdirSync(s.caches, { recursive: true }); writeFileSync(join(s.caches, "LecturnShowcaseScene"), scene);
  const at = Date.now();
  const r = await simctl(["launch", "--terminate-running-process", s.udid, bundle, ...(urls ? ["--showcasePairingUrl", urls] : []), "--showcaseScene", scene, "--showcaseTheme", "lecturn", "--showcaseOrientation", "landscape"], 300_000);
  if (!r.ok) say(`${s.side} launch failed: ${r.why}`);
  return at;
}

/** Until each server has had a WebSocket that sent data for 25 s, at most `limit` seconds after the launch. */
async function settled(s, at, limit) {
  for (;;) {
    const live = sockets(s, at).filter((x) => !x.closed && x.out > 1_000);
    const ports = new Set(live.map((x) => x.port));
    const ready = ports.size === s.servers.length;
    if (ready && live.every((x) => Date.now() - x.at > 25_000)) return true;
    if (Date.now() - at > limit * 1_000) return ready;
    await wait(1_000);
  }
}

const busy = [];
const load = (on) => { if (on) for (let i = 0; i < 8; i += 1) busy.push(spawn("yes", [], { stdio: ["ignore", openSync("/dev/null", "w"), "ignore"] })); else for (const child of busy.splice(0)) child.kill("SIGKILL"); };

/** The server's own list of the pairing requests of one start: time after the launch, step, answer. It holds no codes. */
function pairingAnswers(s, port, from, to) {
  const file = join(s.dir, `server-pairing-${port}.txt`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((line) => {
    const time = /^\d\d:\d\d:\d\d\.\d{3}/.exec(line)?.[0];
    if (!time) return [];
    let t = Date.parse(`${new Date(from).toISOString().slice(0, 10)}T${time}Z`);
    if (t < from - 43_200_000) t += 86_400_000;
    return t >= from && t <= to ? [`${((t - from) / 1000).toFixed(1)} s ${line.slice(time.length).trim()}`] : [];
  });
}

async function oneStart(s, kind, loaded) {
  const urls = kind === "stored" ? null : await pairingUrls(s);
  const n = s.starts.length + 1;
  if (loaded) load(true);
  const at = await launch(s, urls);
  const ready = await settled(s, at, kind === "stored" ? 120 : 240);
  if (loaded) load(false);
  const mb = footprint(s); const host = loadavg()[0];
  const list = sockets(s, at);
  const lost = list.filter((x) => x.closed);
  if (!ready || lost.length > 0 || n === 1 || n % 10 === 0) await shot(s, `start-${String(n).padStart(2, "0")}`);
  const stop = Date.now();
  await simctl(["terminate", s.udid, bundle]);
  await wait(1_500);
  const connected = s.servers.map((server) => { const x = list.find((y) => y.port === server.port && y.out > 1_000 && !y.closed); return x ? ((x.at - at) / 1000).toFixed(1) : "none"; });
  const record = { side: s.side, n, kind, loaded, at, stop, ready, connected, mb, host, sockets: list };
  s.starts.push(record); appendFileSync(join(out, "starts.jsonl"), `${JSON.stringify(record)}\n`);
  say(`${s.side} start ${n} ${kind}${loaded ? " loaded" : ""}: ${ready ? "all connected" : "NOT ALL CONNECTED"}, last socket at ${connected.join(" ")} s, sockets ${list.length}, replaced ${lost.length}, ${mb} MB, load ${host.toFixed(0)}`);
  for (const x of lost) say(`  REPLACED ${s.side} port ${x.port} opened ${clock(x.at)} (${((x.at - at) / 1000).toFixed(1)} s after the launch) closed ${clock(x.closed)} age ${x.age} s, in ${x.in} out ${x.out} bytes, ${x.clientEnd ? `the client's end was seen ${((x.closed - x.clientEnd) / 1000).toFixed(2)} s before` : "no end from the client seen"}, close code and closing side not known; next opened ${list.filter((y) => y.port === x.port && y.at >= x.closed - 50 && y !== x).map((y) => `${((y.at - x.closed) / 1000).toFixed(2)} s later`)[0] ?? "never"}`);
  if (!ready) for (const server of s.servers) if (!list.some((x) => x.port === server.port && x.out > 1_000)) {
    const answers = pairingAnswers(s, server.port, at, stop);
    say(`  PAIRING ${s.side} port ${server.port}: ${answers.length > 0 ? answers.join("; ") : "the app asked this server nothing"}`);
  }
  if (ready && kind !== "stored") s.paired = true;
  return ready;
}

function summary() {
  for (const s of sides) for (const [name, test] of [["paired starts", (r) => r.kind === "stored"], ["first pairings", (r) => r.kind === "first"], ["first pairings, idle", (r) => r.kind === "first" && !r.loaded], ["first pairings, loaded", (r) => r.kind === "first" && r.loaded], ["second and third tries", (r) => r.kind === "again"]]) {
    const all = (s.starts ?? []).filter(test); const lost = all.flatMap((r) => r.sockets.filter((x) => x.closed));
    if (all.length > 0) say(`SUMMARY (app copies with one changed byte, no wipe of the login) ${s.side} ${name}: ${all.length}, all connected ${all.filter((r) => r.ready).length}, INCOMPLETE ${all.filter((r) => !r.ready).length}, with a replaced socket ${all.filter((r) => r.sockets.some((x) => x.closed)).length}, sockets replaced ${lost.length} (under 1000 bytes sent ${lost.filter((x) => x.out < 1_000).length})`);
  }
}

try {
  const devices = JSON.parse(await must(simctl(["list", "devices", "available", "-j"]), "list")).devices;
  const [runtime, like] = Object.entries(devices).filter(([key]) => key.includes("iOS")).flatMap(([key, list]) => list.map((d) => [key, d])).filter(([, d]) => d.name === "iPad Pro 13-inch (M5)").at(-1);
  say(`simulators like ${like.name}, ${runtime}`);
  for (const s of sides) await startSide(s); // one after the other: six at once are too much for four processors
  await startSimulator({ type: like.deviceTypeIdentifier, runtime });
  // A block: install one side, pair it, then paired starts, every third with a loaded Mac. A round is one block of each side,
  // the order turns round. A new round starts only if the last one's time is still left, so both sides get as many starts.
  let longest = 0;
  for (let round = 1; Date.now() + longest < endAt; round += 1) {
    const began = Date.now();
    for (const s of round % 2 ? sides : [...sides].reverse()) {
      // Three first pairings, each with a new install and an empty keychain, the first of them with a loaded Mac; the last one stays.
      for (let turn = 0; turn < 3; turn += 1) {
        await install(s);
        for (let i = 0; i < 18 && loadavg()[0] > 8; i += 1) await wait(10_000);
        await oneStart(s, "first", turn === 0);
      }
      for (let i = 0; !s.paired && i < 2; i += 1) await oneStart(s, "again", false);
      if (!s.paired) { say(`${s.side}: could not be paired in this block`); continue; }
      for (let n = 1; n <= 6; n += 1) {
        const kept = await oneStart(s, "stored", n > 1 && n % 3 === 0);
        if (n > 1 || s.checked) continue;
        // The changed copy must keep its login over a restart, on both sides, or the count of paired starts means nothing.
        say(`CHECK ${s.side}: the changed copy starts and ${kept ? "keeps its login over a restart" : "DOES NOT keep its login over a restart"}`);
        if (!kept) throw new Error(`${s.side}: no login after a restart`);
        s.checked = true;
      }
    }
    longest = Math.max(longest, Date.now() - began);
    say(`ROUND ${round} took ${((Date.now() - began) / 60_000).toFixed(1)} min`); summary();
  }
} catch (error) { say(`FAILED ${error.stack}`); process.exitCode = 1; }
load(false); summary();
if (installed) keepAppLog(installed);
for (const s of sides) {
  if (s.work) writeFileSync(join(s.work, "stop"), "");
}
await wait(15_000);
for (const child of children) child.kill();
if (sides[0].udid) { await simctl(["shutdown", sides[0].udid]); await simctl(["delete", sides[0].udid]); }
process.exit();
