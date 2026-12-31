// Shared by the capture scripts: paths, a clean environment, server start and stop, RPC helpers. Made-up data only.
import * as cp from "node:child_process"; import * as fs from "node:fs"; import * as path from "node:path"; import * as crypto from "node:crypto";
import { connect } from "./rpc.mjs";
export { connect };
export const HERE = import.meta.dirname;
export const WORK = process.env.SHOTS_WORK; if (!WORK || /\.lecturn|\.t3/.test(WORK)) throw new Error("SHOTS_WORK must be a scratch folder");
export const HOME = path.join(WORK, "home"), BIN = path.join(HOME, "fixture-bin"), WS = path.join(HOME, "workspace"), UH = path.join(HOME, "user-home");
export const PORT = Number(process.env.SHOTS_PORT ?? 21810), GUEST_HOST = "guest-fixture.lecturn-fixture.test", HOST_PORT = PORT + 5;
export const STATE = path.join(HOME, "state.json");
export const NODE = process.execPath, SAFE = [BIN, path.dirname(NODE), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); export const uid = () => crypto.randomUUID();
export const readState = () => JSON.parse(fs.readFileSync(STATE, "utf8")); export const writeState = (s) => fs.writeFileSync(STATE, JSON.stringify(s, null, 1), { mode: 0o600 });
// Outside hosts are answered by a local refusing proxy that only writes their names down (see refuse.mjs).
export const env = { HOME: UH, PATH: SAFE, USER: "fixture", SHELL: "/bin/bash", LANG: "en_US.UTF-8", TZ: "UTC", TMPDIR: `${HOME}/tmp`, NO_COLOR: "1", GH_CONFIG_DIR: `${HOME}/gh-empty`, GH_TOKEN: "fixture-placeholder", CODEX_HOME: `${HOME}/codex-empty`, CLAUDE_CONFIG_DIR: `${HOME}/claude-empty`, ANTIGRAVITY_DATA_DIR: `${HOME}/ag-empty`,
  LECTURN_CLOUDFLARED_PATH: `${BIN}/cloudflared-fixture`, TB_GUEST_HOST: GUEST_HOST, TB_ORIGIN: `http://127.0.0.1:${PORT}`, LECTURN_TELEMETRY_ENABLED: "false", LECTURN_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  NODE_USE_ENV_PROXY: "1", HTTP_PROXY: `http://127.0.0.1:${PORT + 9}`, HTTPS_PROXY: `http://127.0.0.1:${PORT + 9}`, http_proxy: `http://127.0.0.1:${PORT + 9}`, https_proxy: `http://127.0.0.1:${PORT + 9}`, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
  ...(process.env.SHOTS_NODE_OPTIONS ? { NODE_OPTIONS: process.env.SHOTS_NODE_OPTIONS } : {}) };
export const cli = (tree, ...a) => cp.execFileSync(NODE, ["apps/server/src/bin.ts", ...a], { cwd: tree, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180000 }).trim();
export async function startServer(tree, logFile) { const log = fs.openSync(logFile, "a"); const c = cp.spawn(NODE, ["apps/server/src/bin.ts", "serve", "--base-dir", HOME, "--port", String(PORT), "--host", "127.0.0.1", "--no-browser"], { cwd: tree, env, detached: true, stdio: ["ignore", log, log] }); c.unref();
  for (let i = 0; i < 360; i++) { await sleep(500); if (c.exitCode !== null) break; try { const r = await fetch(`http://127.0.0.1:${PORT}/.well-known/lecturn/environment`); if (r.ok) return { pid: c.pid, env: await r.json() }; } catch {} } throw new Error(`server did not start, see ${logFile}: ${fs.readFileSync(logFile, "utf8").slice(-1500)}`); }
export async function stopServer(pid) { try { process.kill(-pid, "SIGTERM"); } catch {} for (let i = 0; i < 60; i++) { await sleep(250); try { process.kill(-pid, 0); } catch { return "stopped"; } } try { process.kill(-pid, "SIGKILL"); } catch {} return "killed"; }
export const token = (tree, subject, scopes, label = "Fixture owner") => cli(tree, "auth", "session", "issue", "--base-dir", HOME, ...scopes.flatMap((x) => ["--scope", x]), "--ttl", "5h", "--label", label, ...(subject ? ["--subject", subject] : []), "--token-only").split("\n").at(-1);
export const OWNER = ["orchestration:read", "orchestration:operate", "settings:write", "access:read", "access:write", "filesystem:read", "diagnostics:read"];
export function tools(c, log = console.log) { const T = {};
  T.call = async (tag, payload = {}, o) => { const r = await c.call(tag, payload, o); if (r.exit._tag !== "Success") log(`FAIL ${tag} ${JSON.stringify(r.exit).slice(0, 500)}`); return r; };
  T.D = async (cmd) => { const r = await c.call("orchestration.dispatchCommand", { commandId: uid(), ...cmd }); if (r.exit._tag !== "Success") log(`FAIL ${cmd.type} ${JSON.stringify(r.exit).slice(0, 500)}`); return r.exit; };
  T.snap = async (t) => { const j = await (await fetch(`${c.base}/api/orchestration/threads/${t}`, { headers: c.H })).json(); return j.projection ?? j; };
  T.until = async (f, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f().catch(() => null); if (v) return v; await sleep(250); } return null; };
  T.create = async (threadId, projectId, title, x = {}) => { await T.D({ type: "thread.create", createdBy: "user", creationSource: "web", threadId, projectId, title, modelSelection: { instanceId: "codex", model: "gpt-6-astra" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...x }); return threadId; };
  T.say = (threadId, text, x = {}) => T.D({ type: "message.dispatch", createdBy: "user", creationSource: "web", threadId, messageId: uid(), text, attachments: [], dispatchMode: { type: "start_immediately" }, ...x });
  T.done = (t, n = 1) => T.until(async () => { const r = (await T.snap(t)).runs ?? []; return r.length >= n && r.every((x) => ["completed", "failed", "cancelled", "interrupted", "error"].includes(x.status)) ? r.at(-1).status : null; }, 60000);
  T.pending = (t) => T.until(async () => (await T.snap(t)).runtimeRequests?.find((r) => r.status === "pending"));
  T.running = (t) => T.until(async () => (await T.snap(t)).runs?.find((r) => r.status === "running"));
  return T; }
export async function browser(tree, args = []) { const { createRequire } = await import("node:module"); const pw = fs.readdirSync(`${tree}/node_modules/.pnpm`).find((d) => d.startsWith("playwright-core@")); const { chromium } = createRequire(`${tree}/node_modules/.pnpm/${pw}/node_modules/playwright-core/package.json`)("playwright-core"); return chromium.launch({ headless: true, ...(process.env.SHOTS_CHROME ? { executablePath: process.env.SHOTS_CHROME } : {}), args: ["--font-render-hinting=none", ...args] }); }
