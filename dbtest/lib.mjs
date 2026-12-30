// Shared helpers. Made-up data only: every home is a folder under WORK, never ~/.lecturn.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const here = dirname(fileURLToPath(import.meta.url));
export const WORK = process.env.WORK;
if (!WORK || WORK.includes(".lecturn")) throw new Error("Set WORK to a scratch folder");
export const TREES = { head: process.env.TREE_HEAD, main: process.env.TREE_MAIN, v52: process.env.TREE_V52, nightly: process.env.TREE_NIGHTLY };
const MIN_FREE_GB = Number(process.env.MIN_FREE_GB ?? 15);

export const say = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
export const freeGb = () => {
  const fs = statfsSync(WORK);
  return (fs.bavail * fs.bsize) / 1e9;
};
/** Stops everything before the disk gets under the limit. */
export const guardDisk = (needGb = 0) => {
  if (freeGb() - needGb < MIN_FREE_GB) {
    throw new Error(`Only ${freeGb().toFixed(1)} GB free, ${needGb} GB needed above the limit of ${MIN_FREE_GB} GB`);
  }
};

export const homeOf = (name) => join(WORK, "homes", name);
export const dbOf = (name) => join(homeOf(name), "lecturn/userdata/statev2.sqlite");
export const dbBytes = (path) =>
  ["", "-wal", "-shm"].reduce((sum, end) => sum + (existsSync(path + end) ? statSync(path + end).size : 0), 0);

export const envOf = (name, extra = {}) => {
  const home = homeOf(name);
  return {
    HOME: home,
    USER: "fixture",
    LOGNAME: "fixture",
    SHELL: "/bin/sh",
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    TMPDIR: join(home, "tmp"),
    PATH: `${join(home, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
    // Nothing leaves this computer.
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
    LECTURN_HOME: join(home, "lecturn"),
    LECTURN_TELEMETRY_ENABLED: "false",
    LECTURN_OTEL_SDK_DISABLED: "true",
    LECTURN_SQUIRE: "1",
    LECTURN_TEST_PROVIDERS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file",
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    CODEX_HOME: join(home, "codex"),
    ...extra,
  };
};

const git = (cwd, name, ...args) => {
  const result = spawnSync("git", args, { cwd, env: envOf(name), encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
};

/** A fresh home with a settings file whose only provider is the mock agent. */
export const makeHome = (name) => {
  const home = homeOf(name);
  rmSync(home, { recursive: true, force: true });
  for (const dir of ["tmp", "bin", "claude", "codex", "lecturn/userdata"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[init]\n\tdefaultBranch = main\n");
  const off = ["codex", "claudeAgent", "cursor", "grok", "opencode", "pi", "fx", "kiro", "muse", "copilot", "antigravity", "droid", "gemini"];
  writeFileSync(
    join(home, "lecturn/userdata/settings.json"),
    JSON.stringify({
      providerInstances: {
        ...Object.fromEntries(off.map((driver) => [driver, { driver, enabled: false }])),
        mock: {
          driver: "acpRegistry",
          displayName: "Mock",
          enabled: true,
          config: { source: "local", commandPath: process.execPath, commandArgs: [join(here, "mock-agent.mjs")] },
        },
      },
    }),
  );
  return home;
};

export const makeRepo = (name, folder) => {
  const cwd = join(homeOf(name), folder);
  mkdirSync(cwd, { recursive: true });
  git(cwd, name, "init", "-q");
  writeFileSync(join(cwd, "README.md"), "made-up project\n");
  git(cwd, name, "add", ".");
  git(cwd, name, "commit", "-qm", "init");
  return cwd;
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const binOf = (tree) => join(TREES[tree], "apps/server/src/bin.ts");

/** Runs one command of a version's own program and returns its output. */
export const cli = (tree, name, args, { extra = {}, cwd = homeOf(name), allowFailure = false, timeout = 600_000 } = {}) => {
  const result = spawnSync(process.execPath, [binOf(tree), ...args], {
    cwd, env: envOf(name, extra), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout,
  });
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${tree} ${args.join(" ")} exited ${result.status}\n${result.stdout.slice(-3000)}\n${result.stderr.slice(-3000)}`);
  }
  return { status: result.status, out: result.stdout, err: result.stderr };
};

/** Starts a version's server from source and waits until it answers. Samples the peak size of its files. */
export const serve = async (tree, name, { extra = {}, waitMs = 1_800_000, label = tree } = {}) => {
  const port = await freePort();
  mkdirSync(join(WORK, "logs"), { recursive: true });
  const logPath = join(WORK, "logs", `${name}-${label}.log`);
  const fd = openSync(logPath, "w");
  const started = performance.now();
  const child = spawn(process.execPath, [binOf(tree), "serve", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: homeOf(name), env: envOf(name, extra), stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  let exited = null;
  child.on("exit", (code, signal) => { exited = { code, signal }; });
  // A failed script never leaves its own server behind.
  process.on("exit", () => { if (exited === null) child.kill("SIGKILL"); });
  let peak = 0;
  const sampler = setInterval(() => { peak = Math.max(peak, dbBytes(dbOf(name))); }, 100);
  const server = {
    port, child, logPath,
    log: () => readFileSync(logPath, "utf8"),
    peak: () => peak,
    exited: () => exited,
    ready: false,
    stop: async (signal = "SIGTERM") => {
      clearInterval(sampler);
      if (exited === null) child.kill(signal);
      for (let i = 0; i < 1200 && exited === null; i++) await sleep(50);
      if (exited === null) { child.kill("SIGKILL"); await sleep(500); return { ...exited, forced: true }; }
      return exited;
    },
  };
  while (performance.now() - started < waitMs && exited === null) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/.well-known/lecturn/environment`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) { server.environment = await response.json(); server.ready = true; break; }
    } catch {}
    await sleep(100);
  }
  server.readyMs = Math.round(performance.now() - started);
  if (!server.ready && exited === null) await server.stop();
  return server;
};

/** The version's own way to a token, then the socket the web page uses. Messages are plain JSON. */
export const connect = async (tree, name, server) => {
  const issued = cli(tree, name, ["auth", "session", "issue", "--token-only"]);
  const token = issued.out.trim().split("\n").at(-1).trim();
  const base = `http://127.0.0.1:${server.port}`;
  const answer = await fetch(`${base}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  const { ticket } = await answer.json();
  if (!ticket) throw new Error(`No socket ticket: ${answer.status}`);
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("socket refused")); });
  const waiting = new Map();
  let next = 1;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    for (const part of Array.isArray(message) ? message : [message]) {
      if (part._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
      const request = waiting.get(String(part.requestId));
      if (part._tag === "Defect") for (const each of waiting.values()) each.done({ ok: false, error: part });
      if (request === undefined) continue;
      if (part._tag === "Chunk") {
        request.values.push(...part.values);
        socket.send(JSON.stringify({ _tag: "Ack", requestId: part.requestId }));
        if (request.until?.(request.values)) {
          socket.send(JSON.stringify({ _tag: "Interrupt", requestId: part.requestId, interruptors: [] }));
          request.done({ ok: true, values: request.values });
        }
      }
      if (part._tag === "Exit") {
        request.done(part.exit._tag === "Success"
          ? { ok: true, value: part.exit.value, values: request.values }
          : { ok: false, error: part.exit.cause });
      }
    }
  };
  const call = (tag, payload = {}, until) =>
    new Promise((resolve) => {
      const id = String(next++);
      const timer = setTimeout(() => done({ ok: false, error: "no answer in 60 s" }), 60_000);
      const done = (result) => { clearTimeout(timer); waiting.delete(id); resolve(result); };
      waiting.set(id, { values: [], until, done });
      socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    });
  const must = async (tag, payload, until) => {
    const result = await call(tag, payload, until);
    if (!result.ok) throw new Error(`${tag}: ${JSON.stringify(result.error).slice(0, 1500)}`);
    return result.value ?? result.values;
  };
  return { call, must, token, base, close: () => socket.close() };
};

export const open = (path, readOnly = true) => new DatabaseSync(path, { readOnly });
export const tablesOf = (db) =>
  db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    AND name NOT LIKE 'orchestration_v2_message_search_%' ORDER BY name`).all().map((row) => row.name);
export const countsOf = (path) => {
  const db = open(path);
  try {
    return Object.fromEntries(tablesOf(db).map((name) => [name, db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n]));
  } finally { db.close(); }
};
/** Schema with the texts SQLite stored, sorted. */
export const schemaOf = (path) => {
  const db = open(path);
  try {
    return db.prepare("SELECT type || ' ' || name || ' ' || coalesce(sql, '') AS line FROM sqlite_schema ORDER BY 1").all().map((row) => row.line);
  } finally { db.close(); }
};
export const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);

/**
 * One hash per table over the columns of `columns` (table -> names), in key order. Two databases with
 * the same hashes hold the same values in those columns.
 */
export const contentOf = (path, columns) => {
  const db = open(path);
  try {
    const present = new Set(tablesOf(db));
    return Object.fromEntries(Object.entries(columns).filter(([table]) => present.has(table)).map(([table, names]) => {
      const list = names.map((name) => `"${name}"`).join(", ");
      const key = db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(table).map((row) => `"${row.name}"`);
      const order = key.length > 0 ? key : names.map((_, i) => i + 1);
      const sum = createHash("sha256");
      for (const row of db.prepare(`SELECT ${list} FROM "${table}" ORDER BY ${order.join(", ")}`).iterate()) {
        sum.update(JSON.stringify(Object.values(row).map((value) => (typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value))));
      }
      return [table, sum.digest("hex").slice(0, 16)];
    }));
  } finally { db.close(); }
};
export const columnsOf = (path) => {
  const db = open(path);
  try {
    return Object.fromEntries(tablesOf(db).filter((name) => name !== "orchestration_v2_message_search")
      .map((name) => [name, db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name).map((row) => row.name)]));
  } finally { db.close(); }
};
export const integrity = (path) => {
  const db = open(path);
  try { return db.prepare("PRAGMA integrity_check").all().map((row) => Object.values(row)[0]).join("; "); } finally { db.close(); }
};
export const ledgerOf = (path) => {
  const db = open(path);
  try { return db.prepare("SELECT migration_id AS id, name, created_at AS at FROM effect_sql_migrations ORDER BY 1").all(); } finally { db.close(); }
};
export const save = (name, value) => {
  mkdirSync(join(WORK, "out"), { recursive: true });
  writeFileSync(join(WORK, "out", name), typeof value === "string" ? value : JSON.stringify(value, null, 1));
};
export const load = (name) => JSON.parse(readFileSync(join(WORK, "out", name), "utf8"));
