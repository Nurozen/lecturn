// Helpers of the throwaway packaging check. Made-up data only, in a home of its own.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const here = dirname(fileURLToPath(import.meta.url));
export const WORK = process.env.GATE_WORK;
if (!WORK || WORK.includes(".lecturn")) throw new Error("Set GATE_WORK to a scratch folder");
export const PORT = 47710;
export const FEED_PORT = 47711;
export const win = process.platform === "win32";
export const mac = process.platform === "darwin";
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const say = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

let failures = 0;
/** One line per fact. A failed fact does not stop the rest. */
export const check = async (name, run) => {
  try {
    const value = await run();
    say("OK  ", name, value === undefined ? "" : `: ${value}`);
    return { ok: true, value };
  } catch (error) {
    failures += 1;
    const text = `${name}: ${String(error?.message ?? error).slice(0, 1800)}`;
    say("FAIL", text);
    console.log(`::error::${text.replaceAll("\r", "").replaceAll("\n", " | ").slice(0, 600)}`);
    return { ok: false };
  }
};
export const finish = () => { say(failures === 0 ? "ALL PASSED" : `${failures} FAILED`); process.exit(failures === 0 ? 0 : 1); };

export const homeOf = (name) => join(WORK, "homes", name);
export const stateOf = (name) => join(homeOf(name), "lecturn", "userdata");
export const dbOf = (name) => join(stateOf(name), "statev2.sqlite");
export const outDir = join(WORK, "out");
mkdirSync(outDir, { recursive: true });

export const envOf = (name, extra = {}) => {
  const home = homeOf(name);
  const env = {
    ...process.env,
    // The server and its helpers get no way out of this computer.
    NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost",
    LECTURN_HOME: join(home, "lecturn"),
    LECTURN_PORT: String(PORT),
    LECTURN_TELEMETRY_ENABLED: "false",
    DO_NOT_TRACK: "1",
    LECTURN_DISABLE_AUTO_UPDATE: "true",
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    CODEX_HOME: join(home, "codex"),
    GIT_TERMINAL_PROMPT: "0",
    ...(process.platform === "linux" ? { XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data") } : {}),
    ...extra,
  };
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_RUNTIME_TOKEN", "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS"]) if (!(key in extra)) delete env[key];
  return env;
};

/** An empty home whose only provider is the made-up agent. */
export const makeHome = (name) => {
  for (const dir of ["claude", "codex", "config", "data", "lecturn/userdata"]) mkdirSync(join(homeOf(name), dir), { recursive: true });
  const off = ["codex", "claudeAgent", "cursor", "grok", "opencode", "pi", "fx", "kiro", "muse", "copilot", "antigravity", "droid", "gemini"];
  writeFileSync(join(stateOf(name), "settings.json"), JSON.stringify({
    addProjectBaseDirectory: join(homeOf(name), "made-up-base"),
    providerInstances: {
      ...Object.fromEntries(off.map((driver) => [driver, { driver, enabled: false }])),
      mock: { driver: "acpRegistry", displayName: "Mock", enabled: true, config: { source: "local", commandPath: process.execPath, commandArgs: [join(here, "mock-agent.mjs")] } },
    },
  }));
  mkdirSync(join(stateOf(name), "attachments"), { recursive: true });
  writeFileSync(join(stateOf(name), "attachments", "made-up-note.txt"), "made-up attachment\n");
};

export const makeRepo = (name) => {
  const cwd = join(homeOf(name), "made-up-project");
  if (existsSync(cwd)) return cwd;
  mkdirSync(cwd, { recursive: true });
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(cwd, "README.md"), "made-up project\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return cwd;
};

/** The installed program run as Node on its own server file, as the app does it. */
export const serverRootOf = (resources) => join(resources, existsSync(join(resources, "server.asar")) ? "server.asar" : "app.asar");
export const cli = (app, name, args, { timeout = 120_000 } = {}) => {
  const result = spawnSync(app.nodeExe, [join(serverRootOf(app.resources), "apps/server/dist/bin.mjs"), ...args], {
    cwd: homeOf(name), env: envOf(name, { ELECTRON_RUN_AS_NODE: "1" }), encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`${args.join(" ")} exited ${result.status ?? result.signal ?? result.error}\n${result.stdout?.slice(-1500)}\n${result.stderr?.slice(-1500)}`);
  return result.stdout;
};

export const environment = async () => {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/.well-known/lecturn/environment`, { signal: AbortSignal.timeout(2000) });
    return response.ok ? await response.json() : undefined;
  } catch { return undefined; }
};
export const until = async (what, seconds, test) => {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const value = await test();
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`${what}: not within ${seconds} s`);
};

/** The version's own way to a token, then the socket the web page uses. */
export const connect = async (app, name) => {
  const token = cli(app, name, ["auth", "session", "issue", "--token-only"]).trim().split(/\r?\n/).at(-1).trim();
  const answer = await fetch(`http://127.0.0.1:${PORT}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  const { ticket } = await answer.json();
  if (!ticket) throw new Error(`no socket ticket: ${answer.status}`);
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("socket refused")); });
  const waiting = new Map();
  let next = 1;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    for (const part of Array.isArray(message) ? message : [message]) {
      if (part._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
      if (part._tag === "Defect") for (const each of waiting.values()) each({ ok: false, error: part });
      if (part._tag !== "Exit") continue;
      waiting.get(String(part.requestId))?.(part.exit._tag === "Success" ? { ok: true, value: part.exit.value } : { ok: false, error: part.exit.cause });
    }
  };
  const must = (tag, payload = {}) => new Promise((resolve, reject) => {
    const id = String(next++);
    const done = (result) => { clearTimeout(timer); waiting.delete(id); if (result.ok) resolve(result.value); else reject(new Error(`${tag}: ${JSON.stringify(result.error).slice(0, 1200)}`)); };
    const timer = setTimeout(() => done({ ok: false, error: "no answer in 60 s" }), 60_000);
    waiting.set(id, done);
    socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
  });
  return { must, close: () => socket.close() };
};

export const query = (path, sql, ...args) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
export const countsOf = (path) => Object.fromEntries(
  query(path, "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%message_search%' ORDER BY name")
    .map(({ name }) => [name, query(path, `SELECT count(*) AS n FROM "${name}"`)[0].n]));
export const lastMigration = (path) => query(path, "SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY 1 DESC LIMIT 1")[0];

const run = (file, args) => spawnSync(file, args, { encoding: "utf8" }).stdout ?? "";
/** The process that answers on the port, and the app that started it. */
export const portOwner = () => {
  if (win) {
    const pid = Number(run("powershell", ["-NoProfile", "-Command", `(Get-NetTCPConnection -State Listen -LocalPort ${PORT} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`]).trim());
    if (!pid) return undefined;
    return { pid, parent: Number(run("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ParentProcessId`]).trim()) };
  }
  const pid = mac
    ? Number(run("lsof", ["-nP", "-t", `-iTCP:${PORT}`, "-sTCP:LISTEN"]).trim().split("\n")[0])
    : Number(/pid=(\d+)/.exec(run("ss", ["-ltnpH", `sport = :${PORT}`]))?.[1]);
  if (!pid) return undefined;
  return { pid, parent: Number(run("ps", ["-o", "ppid=", "-p", String(pid)]).trim()) };
};
const allProcesses = () => (win
    ? JSON.parse(run("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"]) || "[]").map((row) => ({ pid: row.ProcessId, ppid: row.ParentProcessId, command: row.CommandLine ?? "" }))
    : run("ps", ["-axwwo", "pid=,ppid=,command="]).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], command: m[3] })));
/** Processes started from a folder. */
export const processesFrom = (folder) => allProcesses().filter((row) => row.command.toLowerCase().includes(folder.toLowerCase()) && !row.command.includes("gatepack"));
export const processTree = (root) => {
  const rows = allProcesses();
  const found = [];
  const walk = (pid) => { for (const row of rows) if (row.ppid === pid && !found.includes(row)) { found.push(row); walk(row.pid); } };
  walk(root);
  return found;
};
export const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 1));
/** The version inside an app.asar, read without starting the program. */
export const packedVersion = (resources) => {
  const fd = openSync(join(resources, "app.asar"), "r");
  try {
    const size = Buffer.alloc(16); readSync(fd, size, 0, 16, 0);
    const header = Buffer.alloc(size.readUInt32LE(12)); readSync(fd, header, 0, header.length, 16);
    const entry = JSON.parse(header.toString("utf8")).files["package.json"];
    const text = Buffer.alloc(entry.size); readSync(fd, text, 0, entry.size, 8 + size.readUInt32LE(4) + Number(entry.offset));
    return JSON.parse(text.toString("utf8")).version;
  } finally { closeSync(fd); }
};
