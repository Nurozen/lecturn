// Starts every helper program of an installed app once: probe.mjs --exe <app or its binary> --resources <dir>
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { WORK, check, envOf, finish, here, homeOf, mac, say, serverRootOf, win } from "./lib.mjs";

const { values } = parseArgs({ options: { exe: { type: "string" }, resources: { type: "string" } } });
const { exe, resources } = values;
const name = "probe";
const home = homeOf(name);
mkdirSync(join(home, "lecturn", "userdata"), { recursive: true });
const dist = join(serverRootOf(resources), "apps/server/dist");
const asNode = (extra = {}) => envOf(name, { ELECTRON_RUN_AS_NODE: "1", ...extra });

/** Runs a program to its end, or for `seconds`, and gives what it wrote. */
const run = (file, args, { env = asNode(), input, seconds = 30, ipc = false, onMessage, onLine } = {}) => new Promise((resolve) => {
  const child = spawn(file, args, { cwd: home, env, stdio: ["pipe", "pipe", "pipe", ...(ipc ? ["ipc"] : [])] });
  let out = "", err = "", stopped = false;
  const stop = () => { stopped = true; child.kill("SIGKILL"); };
  const timer = setTimeout(stop, seconds * 1000);
  child.stdin.on("error", () => {});
  child.stdout.on("data", (part) => { out += part; if (onLine && /\n/.test(out)) onLine(out, stop); });
  child.stderr.on("data", (part) => { err += part; });
  child.on("message", (message, socket) => onMessage?.(message, child, stop, socket));
  child.on("error", (error) => { clearTimeout(timer); resolve({ out, err: `${err}${error.message}`, code: "not started", stopped }); });
  // "close" does not come when this side ended the message channel, so wait a moment after "exit".
  child.on("exit", (code, signal) => { clearTimeout(timer); setTimeout(() => resolve({ out, err, code: code ?? signal, stopped }), 500); });
  if (input === undefined) child.stdin.end(); else if (input !== null) child.stdin.end(input);
});
const need = (condition, result) => { if (!condition) throw new Error(JSON.stringify({ ...result, out: result.out?.slice(-600), err: result.err?.slice(-900) })); };

await check("files of the server programs", async () => {
  const list = ["bin.mjs", "claude-history-worker.mjs", "process-launcher.mjs", "client/index.html"];
  const result = await run(exe, ["-e", `const fs=require("node:fs");console.log(JSON.stringify(${JSON.stringify(list.map((file) => join(dist, file)))}.map((file)=>fs.existsSync(file))))`]);
  need(result.code === 0 && JSON.parse(result.out).every(Boolean), result);
  return list.join(", ");
});
await check("command line program: --version", async () => {
  const result = await run(exe, [join(dist, "bin.mjs"), "--version"]);
  need(result.code === 0 && /\d+\.\d+\.\d+/.test(result.out), result);
  return result.out.trim();
});
await check("Claude history program reads a made-up session", async () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const cwd = join(home, "made-up-project");
  const folder = join(home, "claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true }); mkdirSync(cwd, { recursive: true });
  const base = { sessionId: id, cwd, version: "2.0.0", userType: "external", isSidechain: false, gitBranch: "main", timestamp: "2026-11-01T08:00:00.000Z" };
  writeFileSync(join(folder, `${id}.jsonl`), [
    { ...base, type: "user", uuid: "aaaaaaaa-0000-4000-8000-000000000001", parentUuid: null, message: { role: "user", content: "made-up question" } },
    { ...base, type: "assistant", uuid: "aaaaaaaa-0000-4000-8000-000000000002", parentUuid: "aaaaaaaa-0000-4000-8000-000000000001", message: { id: "msg_1", type: "message", role: "assistant", model: "made-up", content: [{ type: "text", text: "made-up answer" }] } },
  ].map((line) => JSON.stringify(line)).join("\n") + "\n");
  const result = await run(exe, [join(dist, "claude-history-worker.mjs"), "getSessionMessages", id, JSON.stringify({ dir: cwd })]);
  need(result.code === 0 && JSON.parse(result.out).length === 2, result);
  return "2 messages";
});
await check("process launcher starts and runs a command", async () => {
  const seen = [];
  const result = await run(exe, [join(dist, "process-launcher.mjs")], { ipc: true, input: null, seconds: 20, onMessage: (message, child, stop, socket) => {
    seen.push(message.type + (message.code === undefined ? "" : ` ${message.code}`));
    socket?.destroy?.();
    // Only the Linux server uses it to start commands.
    if (message.type === "ready") { if (process.platform !== "linux") child.disconnect(); else child.send({ type: "spawn", id: 1, command: "/bin/sh", args: ["-c", "exit 7"], options: {} }); }
    if (message.type === "exit" || message.type === "error") child.disconnect();
  } });
  need(seen[0] === "ready" && !result.stopped && (process.platform !== "linux" || seen.includes("exit 7")), { ...result, seen });
  return `${seen.join(", ")}; ended ${result.code}`;
});
await check("speech program starts and lists devices", async () => {
  let devices;
  const result = await run(exe, [join(dist, "bin.mjs"), "__speech-worker", "discover"], { ipc: true, seconds: 40, onMessage: (message, child, stop) => { devices = message; stop(); } });
  need(Array.isArray(devices), result);
  return JSON.stringify(devices);
});
await check("Cursor program starts, waits, and ends with its input", async () => {
  const alive = await new Promise((resolve) => {
    const child = spawn(exe, [join(dist, "bin.mjs"), "__cursor-sdk-worker"], { cwd: home, env: asNode(), stdio: "pipe" });
    let err = "", out = "", waited = false;
    child.stderr.on("data", (part) => { err += part; }); child.stdout.on("data", (part) => { out += part; });
    const first = setTimeout(() => { waited = true; child.stdin.end(); }, 6000);
    const last = setTimeout(() => child.kill("SIGKILL"), 25_000);
    child.on("close", (code, signal) => { clearTimeout(first); clearTimeout(last); resolve({ waited, code: code ?? signal, err, out }); });
  });
  need(alive.waited && !/Cannot find|ERR_MODULE|SyntaxError/.test(alive.err), alive);
  return `waited 6 s, ended ${alive.code}${alive.err ? `, wrote ${JSON.stringify(alive.err.slice(0, 200))}` : ""}`;
});
await check("document text program reads a made-up RTF", async () => {
  const file = join(home, "made-up.rtf");
  writeFileSync(file, "{\\rtf1\\ansi made-up words}");
  const result = await run(exe, [join(dist, "bin.mjs"), "__document-text", file, ".rtf"]);
  need(result.code === 0 && result.out.includes("made-up words"), result);
  return JSON.stringify(result.out);
});
const program = (folder, file) => join(resources, folder, win ? `${file}.exe` : file);
await check("resource monitor says hello", async () => {
  const result = await run(program("resource-monitor", "lecturn-resource-monitor"), [], { input: null, seconds: 15, onLine: (out, stop) => stop() });
  need(/"type":"hello"/.test(result.out), result);
  return result.out.split("\n")[0].slice(0, 160);
});
await check("Stave", async () => {
  const result = await run(program("stave", "stave"), ["version"]);
  need(result.code === 0, result);
  return (result.out || result.err).trim().split("\n")[0];
});
await check("native parts load", async () => {
  const result = await run(exe, [join(here, "natives.cjs"), resources], { seconds: 90 });
  say(`\n${result.out.trim()}`);
  need(result.code === 0, result);
});
if (process.platform === "linux") {
  for (const folder of ["browser-secret", "kde-capture", "hyprland-capture"]) {
    await check(`Linux helper ${folder}`, async () => {
      const files = readdirSync(join(resources, folder)).filter((file) => { const stat = statSync(join(resources, folder, file)); return stat.isFile() && stat.mode & 0o100; });
      if (files.length === 0) throw new Error("no program inside");
      const notes = [];
      for (const file of files) {
        const path = join(resources, folder, file);
        const missing = (spawnSync("ldd", [path], { encoding: "utf8" }).stdout ?? "").split("\n").filter((line) => line.includes("not found"));
        if (missing.length > 0) throw new Error(`${file}: ${missing.join("; ")}`);
        const result = await run(path, [], { seconds: 5 });
        notes.push(`${file}: ended ${result.code}, ${JSON.stringify((result.out + result.err).trim().slice(0, 160))}`);
        if (result.code === "not started" || result.code === 126 || result.code === 127) throw new Error(notes.at(-1));
      }
      return notes.join(" | ");
    });
  }
}
if (mac) {
  const helper = join(resources, "apple-speech", "lecturn-apple-speech");
  await check("Apple speech helper answers", async () => {
    if (!existsSync(helper)) throw new Error("not in the app");
    const result = await run(helper, ["available"], { seconds: 60 });
    // 3 means: this Mac has no speech engine. The program itself works then too.
    need(result.code === 0 || result.code === 3, result);
    return `ended ${result.code}: ${(result.out || result.err).slice(0, 200)}`;
  });
  // For information: a computer voice, not a person. It needs Apple's language files, which a runner may not get.
  const wav = join(WORK, "voice.wav");
  spawnSync("say", ["-o", wav, "--data-format=LEI16@16000", "The quick brown fox jumps over the lazy dog"], { timeout: 60_000 });
  const ready = await run(helper, ["prepare", "en-US"], { seconds: 180 });
  say("NOTE prepare en-US:", ready.code, (ready.out || ready.err).trim().slice(0, 300));
  if (ready.code === 0) { const heard = await run(helper, ["transcribe", "en-US", wav], { seconds: 120 }); say("NOTE a computer voice was heard as:", heard.code, (heard.out || heard.err).trim().slice(0, 300)); }
}
say("resources:", readdirSync(resources).map((entry) => relative(resources, join(resources, entry))).join(", "));
finish();
