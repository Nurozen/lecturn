// Starts an installed desktop app on a made-up home and checks that it works.
//   app.mjs use    --exe <app> --resources <dir> [--node-exe <file>] --home <name> --expect <version>   new home, made-up data
//   app.mjs update ... --home <name> --expect <old> --to <new>        the app's own updater, from the feed on localhost
//   app.mjs after  ... --home <name> --expect <version>               the data of `use` is still there
//   app.mjs older  ... --home <name>                                  an old version on a newer database
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, openSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";
import { FEED_PORT, PORT, check, cli, connect, countsOf, dbOf, envOf, environment, finish, here, homeOf, lastMigration, mac, makeHome, makeRepo, outDir, packedVersion, portOwner, processTree, processesFrom, query, read, readJson, say, sleep, stateOf, until, win, writeJson } from "./lib.mjs";
import { mainWindow, passWelcome, showsThread } from "./window.mjs";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  exe: { type: "string" }, "node-exe": { type: "string" }, resources: { type: "string" }, home: { type: "string" },
  expect: { type: "string" }, to: { type: "string" }, feed: { type: "string" }, sandbox: { type: "boolean", default: false }, "no-first-page": { type: "boolean", default: false },
} });
const [mode] = positionals;
const name = values.home;
const app = { exe: values.exe, nodeExe: values["node-exe"] ?? values.exe, resources: values.resources };
const label = `${name}-${mode}`;
const PROBE = "gatepack:probe";
const TITLE = "Made-up thread";
const FIRST = "MSG first made-up message";

const launch = async (extra = {}) => {
  const started = performance.now();
  const electron = await _electron.launch({
    executablePath: app.exe,
    // The mock keychain keeps an unsigned app from waiting for a password dialog on macOS.
    args: mac ? ["--use-mock-keychain"] : [],
    chromiumSandbox: values.sandbox,
    env: envOf(name, extra),
    timeout: 120_000,
  });
  const lines = [];
  for (const stream of [electron.process().stdout, electron.process().stderr]) stream?.on("data", (part) => lines.push(String(part)));
  const page = await mainWindow(electron);
  say("first window after", Math.round(performance.now() - started), "ms:", page.url().slice(0, 60));
  return { electron, page, lines, started };
};
const picture = async (page, what) => {
  try { await page.screenshot({ path: join(outDir, `${label}-${what}.jpg`), type: "jpeg", quality: 45, timeout: 15_000 }); } catch (error) { say("no picture", what, error.message.slice(0, 200)); }
};
const textOf = (page) => page.evaluate(() => document.body.innerText).catch((error) => `(${error.message})`);
const close = async (session) => {
  const owner = portOwner();
  const before = owner ? [owner.parent, ...processTree(owner.parent).map((row) => row.pid)] : [];
  const child = session.electron.process();
  await Promise.race([session.electron.close().catch(() => {}), sleep(30_000)]);
  await check("app and server end after quitting", async () => {
    await until("port free", 20, async () => portOwner() === undefined);
    const alive = before.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    if (alive.length > 0) { await sleep(5000); }
    const left = alive.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    if (left.length > 0) throw new Error(`${left.length} processes still run`);
  });
  child.kill("SIGKILL");
};
const keepLogs = (session) => {
  const logs = join(stateOf(name), "logs");
  if (existsSync(logs)) cpSync(logs, join(outDir, `${label}-logs`), { recursive: true });
  const output = session?.lines.join("") ?? "";
  say(`--- last output of the app\n${output.slice(-2500)}\n---`);
};

const rows = (threadId) => query(dbOf(name), "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?", threadId);
const messages = (threadId) => query(dbOf(name), "SELECT role, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY created_at, rowid", threadId);
const send = async (api, threadId, text) => {
  const had = rows(threadId).length;
  await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "message.dispatch", threadId, messageId: randomUUID(), text, attachments: [], dispatchMode: { type: "start_immediately" } });
  await until("the made-up agent answers", 90, async () => { const now = rows(threadId); return now.length > had && now.every((row) => ["completed", "failed", "cancelled", "interrupted"].includes(row.status)); });
  const states = rows(threadId).map((row) => row.status);
  if (states.some((state) => state !== "completed")) throw new Error(`runs ended ${states.join(", ")}`);
  return messages(threadId).at(-1)?.text;
};
const serverUp = async (session, expect) => {
  const info = await until("the server answers", 120, environment);
  const page = await fetch(`http://127.0.0.1:${PORT}/`);
  const result = `${info.serverVersion}, protocol ${info.orchestrationProtocolVersion}, migration ${info.databaseMigration ?? lastMigration(dbOf(name)).id}, GET / ${page.status}, ${Math.round(performance.now() - session.started)} ms after the start`;
  if (info.serverVersion !== expect) throw new Error(`expected ${expect}: ${result}`);
  if (page.status !== 200) throw new Error(result);
  return result;
};

if (mode === "use") {
  makeHome(name);
  const repo = makeRepo(name);
  const session = await launch();
  const { page } = session;
  try {
    const up = await check("app opens and its server answers", () => serverUp(session, values.expect));
    if (!up.ok) throw new Error("no server, nothing more to check");
    await check("the window shows the interface", async () => {
      await page.waitForFunction(() => document.body.innerText.trim().length > 40, undefined, { timeout: 60_000 });
      return JSON.stringify((await textOf(page)).slice(0, 300));
    });
    await picture(page, "1-started");
    // Versions before the first-start page have none.
    if (!values["no-first-page"]) await check("the first-start page ends with Start", async () => { if (!(await passWelcome(page))) throw new Error("it did not come"); });
    await check("nothing in the profile is signed in, updater state", async () => JSON.stringify(await page.evaluate(() => window.desktopBridge.getUpdateState())).slice(0, 500));
    const threadId = randomUUID();
    await check("project, thread and a run with the made-up agent", async () => {
      cli(app, name, ["project", "add", repo]);
      const projectId = query(dbOf(name), "SELECT project_id FROM projection_projects WHERE deleted_at IS NULL")[0].project_id;
      const api = await connect(app, name);
      await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "thread.create", threadId, projectId, title: TITLE, modelSelection: { instanceId: "mock", model: "echo" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
      const answer = await send(api, threadId, FIRST);
      await send(api, threadId, "MANY 3");
      api.close();
      return JSON.stringify(answer);
    });
    // Here the server itself starts the commands, not this script.
    await check("the server runs git", async () => {
      const api = await connect(app, name);
      const answer = await api.must("vcs.listRefs", { cwd: repo });
      api.close();
      const current = answer.refs.find((ref) => ref.current)?.name;
      if (!answer.isRepo || !current) throw new Error(JSON.stringify(answer));
      return `on branch ${current}, ${answer.refs.length} refs`;
    });
    await check("the server runs Stave and knows its commands", async () => {
      const api = await connect(app, name);
      const { runnable, runnableError, features } = await api.must("stave.getStatus");
      api.close();
      const known = features?.commands.filter((command) => command.available).length ?? 0;
      const facts = JSON.stringify({ runnable, runnableError, source: features?.source, known, of: features?.commands.length, unsupported: features?.unsupportedOperations });
      if (runnable?.version && known > 0 && features.unsupportedOperations.length === 0) return facts;
      // Older versions lose a command now and then (ProcessStdinError). That must not stop the steps after this one.
      if (values.expect !== process.env.BUILD_VERSION) return `NOTE this older version did not find every command: ${facts}`;
      throw new Error(facts);
    });
    await check("the window shows the thread and its message", () => showsThread(page, TITLE, FIRST));
    await picture(page, "2-thread");
    await page.evaluate(([key]) => localStorage.setItem(key, "kept"), [PROBE]).catch((error) => say("no localStorage probe", error.message));
    if (process.platform === "linux") say("process launcher running:", processTree(portOwner().pid).some((row) => row.command.includes("process-launcher")));
    say("helpers:", JSON.stringify(processTree(portOwner().parent).map((row) => row.command.slice(-140))).slice(0, 2500));
    await sleep(2500);
    writeJson(join(outDir, `${name}-ids.json`), { threadId, messages: messages(threadId), origin: page.url() });
  } finally {
    await close(session);
    keepLogs(session);
  }
  if (existsSync(dbOf(name))) {
    writeJson(join(outDir, `${name}-before.json`), { counts: countsOf(dbOf(name)), migration: lastMigration(dbOf(name)), settings: readJson(join(stateOf(name), "settings.json")) });
    say("rows", JSON.stringify(Object.fromEntries(Object.entries(countsOf(dbOf(name))).filter(([, n]) => n > 0))));
  }
}

if (mode === "update") {
  const feedLog = openSync(join(outDir, `${label}-feed.log`), "w");
  const feed = spawn(process.execPath, [join(here, "feed.mjs"), values.feed], { stdio: ["ignore", feedLog, feedLog] });
  process.on("exit", () => feed.kill());
  const session = await launch({ LECTURN_DISABLE_AUTO_UPDATE: "false", LECTURN_DESKTOP_MOCK_UPDATES: "true", LECTURN_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(FEED_PORT) });
  const { page, electron } = session;
  const state = () => page.evaluate(() => window.desktopBridge.getUpdateState());
  let gone = false;
  electron.on("close", () => { gone = true; });
  await check("0.0.52 answers before the update", () => serverUp(session, values.expect));
  const found = await check("it finds the new version", async () => {
    await page.evaluate(() => window.desktopBridge.checkForUpdate());
    return JSON.stringify(await until("update offered", 60, async () => { const now = await state(); if (now.status === "error" || now.status === "disabled") throw new Error(JSON.stringify(now)); return now.availableVersion === values.to ? now : undefined; })).slice(0, 400);
  });
  const loaded = found.ok && await check("it downloads the new version", async () => {
    await page.evaluate(() => window.desktopBridge.downloadUpdate());
    return JSON.stringify(await until("download", 420, async () => { const now = await state(); if (now.status === "error") throw new Error(JSON.stringify(now)); return now.status === "downloaded" ? now : undefined; })).slice(0, 400);
  });
  await picture(page, "offered");
  if (loaded?.ok) {
    await check("it installs the new version and starts it again", async () => {
      const started = performance.now();
      void page.evaluate((version) => window.desktopBridge.installUpdate(version), values.to).catch(() => {});
      // At its end the old app waits for this script's debugger, which no user has. Then it is ended by its number.
      await until("the old app ends", 120, async () => gone || session.lines.join("").includes("Waiting for the debugger to disconnect"));
      say("the old app was done", Math.round((performance.now() - started) / 100) / 10, "s after the click", gone ? "" : "(it waited only for the debugger)");
      if (!gone) electron.process().kill("SIGKILL");
      if (win) {
        // The Windows installer starts the app through the desktop shell, so it does not get this home and port.
        await until("the new version is installed", 420, async () => { try { return packedVersion(app.resources) === values.to; } catch { return false; } });
        const seconds = Math.round((performance.now() - started) / 1000);
        const again = await until("the installer starts the app again", 90, async () => { const list = processesFrom(dirname(app.exe)); return list.length > 0 ? list : undefined; }).catch((error) => { say("NOTE", error.message); return []; });
        return `${values.to} installed ${seconds} s after the click, started again with ${again.length} processes`;
      }
      const info = await until("the new server answers", 300, async () => { const now = await environment(); return now?.serverVersion === values.to ? now : undefined; });
      return `${info.serverVersion}, migration ${info.databaseMigration}, ${Math.round((performance.now() - started) / 1000)} s after the click`;
    });
    await sleep(15_000);
    if (win) {
      const list = processesFrom(dirname(app.exe));
      say("ending the restarted app by its numbers:", list.map((row) => row.pid).join(" ") || "none runs");
      for (const row of list) try { process.kill(row.pid, "SIGKILL"); } catch {}
      await sleep(4000);
    }
    const owner = portOwner();
    if (owner) {
      say("the restarted app:", processTree(owner.parent).length, "processes; ending it by its number", owner.parent);
      try { process.kill(owner.parent, "SIGTERM"); } catch (error) { say(error.message); }
      await until("port free", 30, async () => portOwner() === undefined).catch(async (error) => { say(error.message); for (const pid of [owner.parent, owner.pid]) try { process.kill(pid, "SIGKILL"); } catch {} await sleep(2000); });
    }
  }
  keepLogs(session);
  if (!gone) await close(session);
}

if (mode === "after") {
  const ids = readJson(join(outDir, `${name}-ids.json`));
  const before = readJson(join(outDir, `${name}-before.json`));
  const session = await launch();
  const { page } = session;
  try {
    const up = await check("app opens on the old data and its server answers", () => serverUp(session, values.expect));
    if (up.ok) {
      await check("the first-start page does not come again", async () => { if (await passWelcome(page, { seconds: 10 })) throw new Error("it came again: the app settings were not kept"); });
      await check("the window shows the old thread and its message", () => showsThread(page, TITLE, FIRST));
      await picture(page, "1-old-thread");
      await check("the page keeps its address and stored values", async () => {
        const value = await page.evaluate((key) => localStorage.getItem(key), PROBE);
        if (value !== "kept") throw new Error(`stored value is ${value}; address ${page.url()}, before ${ids.origin}`);
      });
      await check("messages are the same", async () => {
        const now = messages(ids.threadId);
        if (JSON.stringify(now) !== JSON.stringify(ids.messages)) throw new Error(`${JSON.stringify(ids.messages)} -> ${JSON.stringify(now)}`);
        return `${now.length} messages`;
      });
      await check("a new message in the old thread gets an answer", async () => {
        const api = await connect(app, name);
        const answer = await send(api, ids.threadId, "MSG after the update");
        api.close();
        return JSON.stringify(answer);
      });
      await picture(page, "2-continued");
    }
  } finally {
    await close(session);
    keepLogs(session);
  }
  await check("rows, settings and files are kept", async () => {
    const now = countsOf(dbOf(name));
    const lost = Object.entries(before.counts).filter(([table, n]) => (now[table] ?? 0) < n).map(([table, n]) => `${table} ${n} -> ${now[table] ?? "table gone"}`);
    say("rows that went:", lost.join("; ") || "none", "| new tables:", Object.keys(now).filter((table) => !(table in before.counts)).length);
    const settings = readJson(join(stateOf(name), "settings.json"));
    const wrong = [];
    if (settings.addProjectBaseDirectory !== before.settings.addProjectBaseDirectory) wrong.push("settings.addProjectBaseDirectory");
    if (settings.providerInstances?.mock?.displayName !== "Mock") wrong.push("settings.providerInstances.mock");
    if (read(join(stateOf(name), "attachments", "made-up-note.txt")) === undefined) wrong.push("attachment file");
    if (lost.some((line) => /projection_(projects|threads|messages|runs|turn_items) /.test(line))) wrong.push("rows of threads");
    if (wrong.length > 0) throw new Error(wrong.join(", "));
    return `migration ${before.migration.id} -> ${lastMigration(dbOf(name)).id}`;
  });
}

if (mode === "older") {
  const digest = () => { query(dbOf(name), "SELECT 1"); return createHash("sha256").update(JSON.stringify(countsOf(dbOf(name)))).update(String(lastMigration(dbOf(name)).id)).digest("hex").slice(0, 16) + ` ${statSync(dbOf(name)).size}`; };
  const was = digest();
  let session;
  try {
    session = await launch();
    await sleep(25_000);
    say("server answers:", JSON.stringify((await environment())?.serverVersion ?? "no"));
    say("window text:", JSON.stringify((await textOf(session.page)).slice(0, 600)));
    await picture(session.page, "refusal");
  } catch (error) { say("no window:", error.message.slice(0, 600)); }
  finally { if (session) { await close(session); keepLogs(session); } }
  say("database before", was, "after", digest());
}
finish();
