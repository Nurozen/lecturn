// watch.mjs <upgraded home> <label> <seconds> [NAME=value ...]: the head's server for some minutes with the given settings,
// so that its own cleanup runs (one minute after the start). Asks it for an answer five times a second all the while.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, countsOf, dbBytes, dbOf, homeOf, integrity, load, say, serve, sleep } from "./lib.mjs";
const [name, label, seconds, ...settings] = process.argv.slice(2);
const extra = Object.fromEntries(settings.map((text) => text.split("=")));
const path = dbOf(name), before = countsOf(path), size = dbBytes(path);
const server = await serve("head", name, { extra, label: `head-${label}` });
say(name, label, JSON.stringify(extra), "ready", server.ready, server.readyMs, "ms");
if (!server.ready) { say(server.log().slice(-3000)); process.exit(1); }
const api = await connect("head", name, server), ids = load(`${name}-ids.json`);
const waits = [], opens = [], stamp = join(homeOf(name), "lecturn/userdata/compacted-at-v2");
const stampBefore = existsSync(stamp) ? readFileSync(stamp, "utf8") : "";
const end = performance.now() + Number(seconds) * 1000;
let finished;
for (let i = 0; performance.now() < end; i++) {
  let started = performance.now();
  await fetch(`http://127.0.0.1:${server.port}/.well-known/lecturn/environment`, { signal: AbortSignal.timeout(60_000) }).catch(() => undefined);
  waits.push(performance.now() - started);
  if (i % 10 === 0) { started = performance.now(); const r = await api.call("orchestration.getThreadProjection", { threadId: ids.threads.live }); opens.push(performance.now() - started); if (!r.ok) say("  live thread did not open", JSON.stringify(r.error).slice(0, 300)); }
  if (!finished && existsSync(stamp) && readFileSync(stamp, "utf8") !== stampBefore) { finished = performance.now(); say("  cleanup finished"); }
  if (finished && performance.now() - finished > 5000) break;
  await sleep(200);
}
api.close();
say("  stopped", JSON.stringify(await server.stop()));
const after = countsOf(path);
const worst = (list) => Math.round(Math.max(...list));
say("  cleanup", finished ? "finished" : "NOT finished", "; slowest plain answer", worst(waits), "ms of", waits.length, "; slowest thread opening", worst(opens), "ms of", opens.length);
say("  size", Math.round(size / 1e6), "->", Math.round(dbBytes(path) / 1e6), "MB, peak", Math.round(server.peak() / 1e6), "MB; integrity", integrity(path));
say("  rows:", Object.keys(before).filter((table) => before[table] !== after[table]).map((table) => `${table} ${before[table]}->${after[table]}`).join("; ") || "none");
for (const line of server.log().split("\n").filter((text) => /compact|prun|purg|reclaim|vacuum/i.test(text)).slice(0, 12)) say("   ", line.slice(0, 220));
