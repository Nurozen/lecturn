// terminals.cjs <resources> <ms to stay> <plain | report | threads>
// Terminals opened and ended as the server does it (NodePtyAdapter.ts), with ordinary work after each end.
// plain: never asks for a process report. report: asks for one at the end. threads: no terminal, two idle threads, then the report.
const { createRequire } = require("node:module");
const { existsSync, readFileSync, writeSync } = require("node:fs");
const { join } = require("node:path");
const { format } = require("node:util");
const { Worker } = require("node:worker_threads");
const v8 = require("node:v8");
const vm = require("node:vm");

const [, , resources, stayText, mode] = process.argv;
const tell = (...parts) => writeSync(1, `${format(...parts)}\n`);
const win = process.platform === "win32";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let gc;
try {
  v8.setFlagsFromString("--expose-gc");
  gc = vm.runInNewContext("gc");
} catch { gc = undefined; }

const work = () => {
  const text = readFileSync(__filename, "utf8");
  const parts = [];
  for (let i = 0; i < 200; i += 1) parts.push(Buffer.alloc(4096, i), JSON.parse(JSON.stringify({ i, text })));
  gc?.();
  return parts.length;
};

const open = (pty, endBy) => new Promise((resolve, reject) => {
  const [file, args] = win ? ["cmd.exe", endBy === "itself" ? ["/c", "echo pty-ok"] : []] : ["/bin/sh", endBy === "itself" ? ["-c", "echo pty-ok"] : []];
  const child = pty.spawn(file, args, { cwd: process.cwd(), cols: 120, rows: 30, env: { ...process.env, TERM: "xterm-256color" }, name: "xterm-256color" });
  let out = "";
  let asked = false;
  let killed = false;
  const timer = setTimeout(() => reject(new Error(`terminal to be ended by ${endBy} did not end: ${JSON.stringify(out.slice(-200))}`)), 20_000);
  child.onData((data) => {
    out += data;
    if (endBy === "itself") return;
    if (!asked) { asked = true; child.write("echo pty-ok\r"); }
    if (!killed && out.includes("pty-ok")) { killed = true; child.resize(100, 40); child.kill(); }
  });
  child.onExit(() => {
    clearTimeout(timer);
    if (out.includes("pty-ok")) resolve(); else reject(new Error(`no output: ${JSON.stringify(out.slice(-200))}`));
  });
});

(async () => {
  tell("garbage collection", gc ? "yes" : "no");
  if (mode === "threads") {
    for (let i = 0; i < 2; i += 1) {
      const worker = new Worker("setInterval(() => {}, 1000); require('node:worker_threads').parentPort.postMessage('ready')", { eval: true });
      await new Promise((resolve) => worker.once("message", resolve));
    }
  } else {
    const root = join(resources, existsSync(join(resources, "server.asar")) ? "server.asar" : "app.asar");
    const pty = createRequire(join(root, "package.json"))("node-pty");
    for (let round = 1; round <= 3; round += 1) {
      tell("terminals", round);
      // Each end is followed by work at once, while the other terminal may still be open.
      await Promise.all(["itself", "kill"].map((endBy) => open(pty, endBy).then(work)));
    }
  }
  tell("staying");
  const end = Date.now() + Number(stayText);
  while (Date.now() < end) { work(); await sleep(100); }
  if (mode !== "plain") {
    tell("asking for the report");
    process.report.getReport();
  }
  tell("ending");
  process.exit(0);
})().catch((error) => { tell("FAILED", error.message); process.exit(1); });
