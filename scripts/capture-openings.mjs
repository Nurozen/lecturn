// Capture-only (not for merge), the same file on both sides (F9, final run): each timed step (start to the list, open a
// thread, open the changes page of a pull request, back to the list) is kept as small pictures, with the app's CPU once a
// second. f9video.py reads them afterwards; a simctl screenshot takes 2 to 12 s on the loaded Intel Macs and is only the
// way out when the stream does not start. F9_DIR names the folder of the part; without it nothing here does anything.
import { execFile, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const APP = "com.cloudgatherer.lecturn";
const AFTER_READY_MS = 30_000;
const LONGEST_MS = 240_000;
const EVERY_MS = 1_000;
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

/** Starts the recorder. Resolves with it once it says that it records, or with null. */
async function record(udid, file, shot) {
  const child = spawn("xcrun", ["simctl", "io", udid, "recordVideo", "--codec=h264", "--force", file], { stdio: ["ignore", "pipe", "pipe"] });
  let said = ""; let ended = false;
  child.on("error", (error) => { said += String(error); ended = true; });
  const exit = new Promise((done) => child.on("exit", (code, signal) => { ended = true; done(`${code ?? signal}`); }));
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { said += data; });
  const from = Date.now();
  while (!ended && !/Recording started/i.test(said) && Date.now() - from < 45_000) await sleep(50);
  if (ended || !/Recording started/i.test(said)) {
    note(`VIDEO ${shot} did not start in ${Date.now() - from} ms: ${said.trim().slice(0, 300)}`);
    child.kill("SIGINT");
    return null;
  }
  note(`VIDEO ${shot} says started ${Date.now()}`);
  return { async stop() { child.kill("SIGINT"); return Promise.race([exit, sleep(60_000).then(() => { child.kill("SIGKILL"); return "had to be killed"; })]); } };
}

/** Small pictures of the screen from AXe, one process, a set rate. Each gets the Mac's time when it has arrived; only a
 * picture that differs from the one before is kept. Apple's recorder needs about 1.8 cores of an Intel Mac for its video. */
async function stream(udid, folder, shot, fps) {
  mkdirSync(folder, { recursive: true });
  const args = ["stream-video", "--udid", udid, "--format", "raw", "--fps", String(fps), "--quality", "60", "--scale", "0.4"];
  const child = spawn(process.env.AXE_PATH ?? "axe", args, { stdio: ["ignore", "pipe", "pipe"] });
  let said = ""; let ended = false; let count = 0; let kept = 0; let before = null; let held = [];
  child.on("error", (error) => { said += String(error); ended = true; });
  const exit = new Promise((done) => child.on("exit", (code, signal) => { ended = true; done(`${code ?? signal}`); }));
  child.stderr.on("data", (data) => { said = `${said}${data}`.slice(-2_000); });
  let size = 0;
  child.stdout.on("data", (data) => {
    held.push(data); size += data.length;
    for (;;) { // a length of 4 bytes, then a JPEG
      if (size < 4) return;
      if (held[0].length < 4) held = [Buffer.concat(held)];
      const long = held[0].readUInt32BE(0);
      if (size < 4 + long) return;
      const all = Buffer.concat(held); const picture = all.subarray(4, 4 + long); const rest = all.subarray(4 + long);
      held = rest.length > 0 ? [rest] : []; size = rest.length;
      const at = Date.now(); const same = before !== null && before.equals(picture);
      count += 1;
      if (!same) { kept += 1; before = Buffer.from(picture); writeFileSync(join(folder, `${at}.jpg`), before); }
      appendFileSync(join(folder, "times.txt"), `${at} ${same ? "same" : "new"} ${long}\n`);
    }
  });
  const from = Date.now();
  while (!ended && count === 0 && Date.now() - from < 90_000) await sleep(50);
  if (count === 0) {
    note(`STREAM ${shot} did not start in ${Date.now() - from} ms: ${said.trim().slice(-300)}`);
    child.kill("SIGKILL");
    return null;
  }
  note(`STREAM ${shot} first picture after ${Date.now() - from} ms`);
  return { async stop() {
    const cpu = (await run("ps", ["-o", "time=", "-p", String(child.pid)])).trim();
    child.kill("SIGTERM");
    const end = await Promise.race([exit, sleep(15_000).then(() => { child.kill("SIGKILL"); return "had to be killed"; })]);
    return `${end}, ${count} pictures, ${kept} kept, its own cpu ${cpu}`;
  } };
}

/** The start of the simulator loads the Mac for minutes. Waits, on both sides alike, for a quieter machine, at most 5 minutes. */
export async function quiet(atMost = 300_000) {
  if (!out()) return;
  const from = Date.now(); let load = 0;
  do { load = Number((await run("sysctl", ["-n", "vm.loadavg"])).split(/\s+/)[1]); if (load < 40) break; await sleep(5_000); } while (Date.now() - from < atMost);
  note(`QUIET load ${load} after ${Date.now() - from} ms`);
}

/** A sign that can be seen in the video and whose time is known: another time of day in the status bar. */
async function mark(udid, shot, time) {
  const from = Date.now();
  await run("xcrun", ["simctl", "status_bar", udid, "override", "--time", time]);
  note(`MARK ${shot} ${time} between ${from} and ${Date.now()}`);
}

/** Gets one timed step ready. Then call request() right before the page is asked for. A film (not timed) is a real video. */
export async function watchOpening(udid, shot, film = false) {
  if (!out()) return null;
  mkdirSync(join(out(), "video"), { recursive: true });
  const file = join(out(), "video", `${shot}.mp4`);
  const folder = join(out(), "frames", shot);
  // Timed parts take no pictures at all; a part with the word look:video or look:stream is there for the first readable text.
  const look = film ? "video" : shot === "start" ? "" : (process.env.CAPTURE_LOOK ?? "");
  const video = look === "video" ? await record(udid, file, shot) : null;
  if (video) { await mark(udid, shot, "9:42"); await mark(udid, shot, "9:43"); }
  if (look && !video) mkdirSync(folder, { recursive: true });
  const pictures = look === "stream" ? await stream(udid, folder, shot, 2) : null;
  let from = 0; let readyAt = 0; let loop = Promise.resolve();
  return {
    request() {
      if (from) return note(`OPEN ${shot} REQUESTED AGAIN ${Date.now() - from}`);
      from = Date.now();
      note(`OPEN ${shot} request ${from}`);
      writeFileSync(join(out(), "opening-now"), shot);
      loop = (async () => {
        for (let k = 0; Date.now() - from < (shot === "start" ? 900_000 : LONGEST_MS) &&!(readyAt && Date.now() - readyAt > AFTER_READY_MS); k += 1) {
          const at = Date.now();
          const used = await app();
          if (look && !video && !pictures) await run("xcrun", ["simctl", "io", udid, "screenshot", "--type=jpeg", join(folder, `${String(k).padStart(3, "0")}.jpg`)]);
          note(`OPEN ${shot} frame ${k} at ${at - from} took ${Date.now() - at} pid ${used.pid} cpu ${used.cpu.toFixed(2)} rss ${used.rss}`);
          await sleep(Math.max(100, EVERY_MS - (Date.now() - at)));
        }
      })().catch((error) => note(`OPEN ${shot} failed: ${String(error)}`));
    },
    ready() {
      if (readyAt) return;
      readyAt = Date.now();
      note(`OPEN ${shot} ready ${readyAt - from}`);
    },
    async finish() {
      await loop;
      if (pictures) return note(`STREAM ${shot} ended ${await pictures.stop()}`);
      if (!video) return;
      await mark(udid, shot, "9:44"); await mark(udid, shot, "9:41");
      await sleep(1_000);
      const end = await video.stop();
      note(`VIDEO ${shot} ended ${end}, ${existsSync(file) ? statSync(file).size : 0} bytes`);
    },
  };
}

/** The app's memory after a scene: resident, and the footprint that the release app itself writes down. */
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
