// Capture-only (not for merge), the same file on all sides (F9): how long the changes page of a pull request takes from
// the request to its finished picture, what that costs the app, and where the app's memory goes.
// Used by mobile-showcase.ts while the app runs; afterwards "node capture-openings.mjs <out dir>" compares the pictures.
// F9_DIR names the folder of the part; without it nothing here does anything.
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const APP = "com.cloudgatherer.lecturn";
const AFTER_READY_MS = 30_000;
const LONGEST_MS = 240_000;
const EVERY_MS = 1_000;
// A picture counts as finished when it and all later ones differ from the last one in fewer than this share of points.
const SAME = 0.001;
const out = () => (process.env.F9_DIR ? resolve(process.env.F9_DIR) : null);
const stamp = (at) => new Date(at).toISOString().slice(11, 23);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (command, args, timeout = 30_000) =>
  new Promise((done) => execFile(command, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
    done(`${stdout}${error ? `\n[${command}: ${String(error.message).slice(0, 200)} ${String(stderr).slice(0, 200)}]` : ""}`)));
const note = (text) => appendFileSync(join(out(), "openings.txt"), `${stamp(Date.now())} ${text}\n`);
const seconds = (time) => time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);

/** CPU seconds and resident memory of the app, from one reading of the process list. */
async function app() {
  const row = (await run("ps", ["-Ao", "pid=,time=,rss=,comm="])).split("\n").find((line) => line.trimEnd().endsWith("/Lecturn.app/Lecturn"));
  const [pid, time, rss] = row?.trim().split(/\s+/) ?? [];
  return pid ? { pid, cpu: seconds(time), rss: Math.round(Number(rss) / 1024) } : { pid: null, cpu: -1, rss: -1 };
}

/** Starts the pictures of one opening; call it right before the page is requested. */
export function watchOpening(udid, shot) {
  if (!out()) return null;
  const from = Date.now();
  const folder = join(out(), "frames", shot);
  mkdirSync(folder, { recursive: true });
  note(`OPEN ${shot} request ${from}`);
  writeFileSync(join(out(), "opening-now"), shot); // the watcher of a debug run starts its profile on this
  let readyAt = 0;
  const loop = (async () => {
    for (let k = 0; Date.now() - from < LONGEST_MS && !(readyAt && Date.now() - readyAt > AFTER_READY_MS); k += 1) {
      const at = Date.now();
      const file = join(folder, `${String(k).padStart(3, "0")}.jpg`);
      const [, used] = await Promise.all([run("xcrun", ["simctl", "io", udid, "screenshot", "--type=jpeg", file]), app()]);
      note(`OPEN ${shot} frame ${k} at ${at - from} took ${Date.now() - at} pid ${used.pid} cpu ${used.cpu.toFixed(2)} rss ${used.rss}`);
      await sleep(Math.max(100, EVERY_MS - (Date.now() - at)));
    }
  })().catch((error) => note(`OPEN ${shot} failed: ${String(error)}`));
  return {
    ready() {
      if (readyAt) return;
      readyAt = Date.now();
      note(`OPEN ${shot} ready ${readyAt - from}`);
    },
    finish: () => loop,
  };
}

/** The app's memory after a scene: resident, and (release) the footprint that the app itself writes down. */
export async function noteMemory(udid, shot) {
  if (!out()) return;
  const used = await app();
  let footprint = -1;
  try {
    const folder = (await run("xcrun", ["simctl", "get_app_container", udid, APP, "data"])).trim();
    footprint = Number(/ mb=(-?\d+)/.exec(readFileSync(`${folder}/Library/Caches/CaptureF9Beat`, "utf8"))?.[1] ?? -1);
  } catch { /* a debug app writes no such file */ }
  note(`MEMORY ${shot} pid ${used.pid} rss ${used.rss} footprint ${footprint} cpu ${used.cpu.toFixed(2)}`);
}

/** What the memory is made of. These tools may hold the app, so this comes last, when nothing is measured any more. */
export async function noteKinds(when = "end") {
  if (!out()) return;
  const { pid, rss } = await app();
  note(`KINDS ${when} rss ${rss}`);
  if (!pid) return note("KINDS no app");
  for (const [name, args] of [["footprint", ["/usr/bin/footprint", "-p", pid]], ["vmmap", ["/usr/bin/vmmap", "--summary", pid]]]) {
    const at = Date.now();
    const said = await run("sudo", ["-n", ...args], 180_000);
    writeFileSync(join(out(), `memory-${when}-${name}.txt`), said);
    note(`KINDS ${when} ${name} of ${pid} took ${Date.now() - at} ms ${/(?:Physical footprint|Footprint|phys_footprint):\s*[\d.]+ ?\w+/.exec(said)?.[0] ?? ""}`);
  }
}

/** The page's own part of a picture, 688 points wide: no status bar, and beside a pull request no thread list. */
export function pane(file, whole = false) {
  const small = `${file}.bmp`;
  const size = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8" });
  const [width, height] = [/pixelWidth: (\d+)/, /pixelHeight: (\d+)/].map((pattern) => Number(pattern.exec(size)?.[1]));
  // A headless simulator keeps its display portrait and draws the turned app sideways.
  execFileSync("sips", [...(height > width ? ["--rotate", "270"] : []), "-Z", "688", "-s", "format", "bmp", file, "--out", small], { stdio: "ignore" });
  const data = readFileSync(small);
  rmSync(small);
  const [start, w, signed, bits] = [data.readUInt32LE(10), data.readInt32LE(18), data.readInt32LE(22), data.readUInt16LE(28)];
  const h = Math.abs(signed);
  const step = bits / 8;
  const line = Math.ceil((w * step) / 4) * 4;
  const points = [];
  for (let y = Math.round(h * 0.04); y < h; y += 1) {
    const row = start + (signed < 0 ? y : h - 1 - y) * line;
    for (let x = whole ? 0 : Math.round(w * 0.285); x < w; x += 1) points.push(data[row + x * step], data[row + x * step + 1], data[row + x * step + 2]);
  }
  return points;
}
export function difference(a, b) {
  if (a.length !== b.length) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i += 3) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) changed += 1;
  return changed / (a.length / 3);
}

function analyse(folder) {
  const lines = existsSync(join(folder, "openings.txt")) ? readFileSync(join(folder, "openings.txt"), "utf8").split("\n") : [];
  const result = [];
  for (const shot of existsSync(join(folder, "frames")) ? readdirSync(join(folder, "frames")).sort() : []) {
    const frames = [];
    for (const line of lines) {
      const m = new RegExp(`OPEN ${shot} frame (\\d+) at (\\d+) took (\\d+) pid \\S+ cpu (\\S+) rss (\\S+)`).exec(line);
      const file = m && join(folder, "frames", shot, `${m[1].padStart(3, "0")}.jpg`);
      if (file && existsSync(file)) frames.push({ file, k: Number(m[1]), at: Number(m[2]), took: Number(m[3]), cpu: Number(m[4]), rss: Number(m[5]) });
    }
    if (frames.length < 2) { result.push(`RESULT ${shot} too few pictures (${frames.length})`); continue; }
    const whole = !shot.startsWith("pr-diff");
    const last = pane(frames.at(-1).file, whole);
    for (const frame of frames) frame.off = difference(pane(frame.file, whole), last);
    let first = frames.length - 1;
    while (first > 0 && frames[first - 1].off < SAME) first -= 1;
    const done = frames[first];
    const ready = Number(new RegExp(`OPEN ${shot} ready (\\d+)`).exec(lines.join("\n"))?.[1] ?? -1);
    // The page may have changed up to one picture earlier, so the time before it is given too.
    result.push(`RESULT ${shot} ready ${(ready / 1000).toFixed(1)} s, finished picture ${(done.at / 1000).toFixed(1)} s (not yet at ${first > 0 ? (frames[first - 1].at / 1000).toFixed(1) : "-"} s), app CPU to then ${(done.cpu - frames[0].cpu).toFixed(1)} s, CPU in all ${(frames.at(-1).cpu - frames[0].cpu).toFixed(1)} s in ${((frames.at(-1).at - frames[0].at) / 1000).toFixed(0)} s, rss ${frames[0].rss} -> ${frames.at(-1).rss} MB, still changing at the end: ${first === frames.length - 1 ? "YES" : "no"}`);
    result.push(`  steps ${frames.map((frame) => `${(frame.at / 1000).toFixed(1)}:${(frame.off * 100).toFixed(1)}%`).join(" ")}`);
    for (const frame of frames) {
      if (frame.k <= done.k + 1 || frame === frames.at(-1)) execFileSync("sips", ["-Z", "800", "-s", "formatOptions", "45", frame.file], { stdio: "ignore" });
      else rmSync(frame.file);
    }
  }
  writeFileSync(join(folder, "openings-result.txt"), `${result.join("\n")}\n`);
  process.stdout.write(`${result.join("\n")}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) analyse(resolve(process.argv[2]));
