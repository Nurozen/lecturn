// The published, signed Mac app updates itself. Made-up data only, in a home of its own.
//   selfupdate.mjs use      start the old app, make data, write down counts and hashes, keep a copy
//   selfupdate.mjs noclick  no click, no update: also after a download that was not installed
//   selfupdate.mjs update   the app finds, downloads and installs the new version through its own button
//   selfupdate.mjs after    the new version on the old data, a new message
//   selfupdate.mjs again    one more start
//   selfupdate.mjs older    the old app, put back by the workflow, on the copy made before
// Environment: APP (the .app folder), OLD, NEW, GATE_WORK.
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { PORT, check, cli, connect, countsOf, dbOf, environment, finish, homeOf, lastMigration, makeHome, makeRepo, outDir, portOwner, processTree, query, readJson, say, sleep, stateOf, until, writeJson } from "./lib.mjs";
import { openPage } from "./page.mjs";

const [, , mode] = process.argv;
const { APP, OLD, NEW } = process.env;
if (!APP || !OLD || !NEW) throw new Error("Set APP, OLD and NEW");
const name = mode === "older" ? "copy" : "mac";
const DEBUG_PORT = 47712;
const PROBE = "gatepack:probe";
const plist = (key) => execFileSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", join(APP, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
const app = { exe: join(APP, "Contents", "MacOS", plist("CFBundleExecutable")), resources: join(APP, "Contents", "Resources") };
app.nodeExe = app.exe;
const versionOnDisk = () => plist("CFBundleShortVersionString");
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ---------------------------------------------------------------- start and quit, as macOS does it
/** macOS itself starts the new version, so the made-up home has to be known to macOS, not only to this script. */
const tellMac = () => {
  const home = homeOf(name);
  const settings = {
    LECTURN_HOME: join(home, "lecturn"), LECTURN_PORT: String(PORT), LECTURN_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1",
    CLAUDE_CONFIG_DIR: join(home, "claude"), CODEX_HOME: join(home, "codex"), GIT_TERMINAL_PROMPT: "0",
  };
  for (const [key, value] of Object.entries(settings)) execFileSync("/bin/launchctl", ["setenv", key, value]);
  const back = execFileSync("/bin/launchctl", ["getenv", "LECTURN_HOME"], { encoding: "utf8" }).trim();
  if (back !== settings.LECTURN_HOME) throw new Error(`macOS did not keep the made-up home: ${back}`);
};
const mainProcess = () => {
  const owner = portOwner();
  if (!owner) return undefined;
  const command = execFileSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(owner.parent)], { encoding: "utf8" }).trim();
  if (!command.startsWith(app.exe)) throw new Error(`the server on the port belongs to another program: ${command.slice(0, 200)}`);
  return owner.parent;
};
const start = async (expect, { page: withPage = true } = {}) => {
  // An app left over from a failed step would be shown again instead of started, with the wrong data.
  if (portOwner()) { say("NOTE an app of an earlier step still ran and is ended first"); await quit(); }
  tellMac();
  const began = Date.now();
  execFileSync("/usr/bin/open", ["-a", APP, ...(withPage ? ["--args", `--remote-debugging-port=${DEBUG_PORT}`] : [])], {
    // Nothing of the runner's own environment goes to the app.
    env: { HOME: process.env.HOME, USER: process.env.USER, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  });
  const info = await until("the server answers", 180, environment);
  const pid = mainProcess();
  say(`started ${info.serverVersion}, migration ${lastMigration(dbOf(name)).id}, process ${pid}, ${Math.round((Date.now() - began) / 1000)} s`);
  if (info.serverVersion !== expect) throw new Error(`expected ${expect}, got ${info.serverVersion}`);
  return { pid, page: withPage ? await openPage(DEBUG_PORT) : undefined };
};
const quit = async ({ pid, page } = {}) => {
  page?.close();
  const main = pid ?? mainProcess();
  if (!main) return;
  const all = [main, ...processTree(main).map((row) => row.pid)];
  // The app takes this signal as an ordinary quit.
  process.kill(main, "SIGTERM");
  await until("the app ends after quitting", 45, async () => !alive(main) && portOwner() === undefined).catch((error) => {
    for (const each of all) try { process.kill(each, "SIGKILL"); } catch {}
    throw error;
  });
};
const screen = (what) => {
  const file = join(outDir, `${mode}-${what}-screen.jpg`);
  const shot = spawnSync("/usr/sbin/screencapture", ["-x", "-t", "jpg", file], { encoding: "utf8", timeout: 20_000 });
  if (!existsSync(file)) return say("no picture of the screen", shot.stderr?.slice(0, 200) ?? "");
  spawnSync("/usr/bin/sips", ["-Z", "1200", "-s", "formatOptions", "45", file], { timeout: 20_000 });
};
const picture = async (page, what) => { try { await page.picture(join(outDir, `${mode}-${what}.jpg`)); } catch (error) { say("no picture", what, error.message.slice(0, 200)); } };
const updateState = (page) => page.run(() => window.desktopBridge.getUpdateState());
const short = ({ status, channel, currentVersion, availableVersion, downloadedVersion, message, errorContext }) => JSON.stringify({ status, channel, currentVersion, availableVersion, downloadedVersion, message, errorContext });

// ---------------------------------------------------------------- what must not be lost
const filesIn = (folder) => {
  const found = {};
  const walk = (at) => {
    for (const entry of existsSync(at) ? readdirSync(at, { withFileTypes: true }) : []) {
      if (entry.name === ".git" || entry.name.endsWith(".part")) continue;
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) found[relative(folder, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(folder);
  return found;
};
const leaves = (value, path = "", found = {}) => {
  if (value !== null && typeof value === "object") for (const [key, each] of Object.entries(value)) leaves(each, path === "" ? key : `${path}.${key}`, found);
  else found[path] = value;
  return found;
};
const messagesOf = () => query(dbOf(name), "SELECT message_id AS id, thread_id AS thread, role, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages ORDER BY message_id");
const threadsOf = () => query(dbOf(name), "SELECT thread_id AS id, title FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY thread_id");
const factsOf = () => ({
  migration: lastMigration(dbOf(name)), counts: countsOf(dbOf(name)), threads: threadsOf(), messages: messagesOf(),
  projects: query(dbOf(name), "SELECT project_id AS id FROM projection_projects WHERE deleted_at IS NULL ORDER BY project_id"),
  attachments: filesIn(join(stateOf(name), "attachments")), project: filesIn(join(homeOf("mac"), "made-up-project")),
  settings: leaves(readJson(join(stateOf(name), "settings.json"))),
});
const nothingLost = async (before) => {
  const now = factsOf();
  await check("no project, thread or message is lost or changed", () => {
    const wrong = [];
    for (const kind of ["projects", "threads", "messages"]) {
      const have = new Map(now[kind].map((row) => [row.id, JSON.stringify(row)]));
      for (const row of before[kind]) if (have.get(row.id) !== JSON.stringify(row)) wrong.push(`${kind} ${JSON.stringify(row)} -> ${have.get(row.id) ?? "gone"}`);
    }
    if (wrong.length > 0) throw new Error(wrong.join("; "));
    return `${before.projects.length} project, ${before.threads.length} threads, ${before.messages.length} messages the same; now ${now.threads.length} and ${now.messages.length}`;
  });
  await check("no file is lost or changed", () => {
    const wrong = ["attachments", "project"].flatMap((kind) => Object.entries(before[kind]).filter(([file, hash]) => now[kind][file] !== hash).map(([file]) => `${kind}/${file}`));
    if (wrong.length > 0) throw new Error(wrong.join(", "));
    return `${Object.keys(before.attachments).length} attached, ${Object.keys(before.project).length} in the project`;
  });
  await check("no setting is lost or changed", () => {
    const made = (key) => key === "addProjectBaseDirectory" || key.startsWith("providerInstances.");
    const wrong = Object.entries(before.settings).filter(([key, value]) => now.settings[key] !== value).map(([key, value]) => ({ key, text: `${key}: ${JSON.stringify(value)} -> ${JSON.stringify(now.settings[key])}` }));
    const others = wrong.filter(({ key }) => !made(key));
    if (others.length > 0) say("NOTE settings that this test did not make differ (to read):", others.map(({ text }) => text).join("; "));
    if (wrong.length > others.length) throw new Error(wrong.filter(({ key }) => made(key)).map(({ text }) => text).join("; "));
    return `${Object.keys(before.settings).filter(made).length} made for this test, ${Object.keys(before.settings).length} in all`;
  });
  const fewer = Object.entries(before.counts).filter(([table, n]) => (now.counts[table] ?? 0) < n).map(([table, n]) => `${table} ${n} -> ${now.counts[table] ?? "table gone"}`);
  say("tables with fewer rows (to read, not a failure by itself):", fewer.join("; ") || "none");
  return now;
};
const inTheWindow = async (page, before) => {
  await check("the window opens on the old threads, without a first-start page", async () => {
    for (const { title } of before.threads) await page.waitForText(title, 60);
    await sleep(5000);
    const shown = await page.text();
    if (/Welcome to Lecturn|Connect your computers/.test(shown)) throw new Error("the first-start page came again");
  });
  await check("the saved connection can still be read (it is encrypted with a key in the macOS keychain)", async () => {
    const saved = await page.run(async () => JSON.parse(await window.desktopBridge.getConnectionCatalog()));
    const label = saved?.targets?.find((target) => target.connectionId === "bearer:made-up")?.label;
    const token = saved?.credentials?.find((each) => each.connectionId === "bearer:made-up")?.credential?.token;
    if (label !== "Made-up computer" || token !== "made-up-token") throw new Error(`label ${label}, token ${token === "made-up-token" ? "kept" : "not kept"}`);
    return label;
  });
  await check("values stored by the page are kept", async () => {
    const value = await page.run((key) => localStorage.getItem(key), PROBE);
    if (value !== "kept") throw new Error(String(value));
  });
};

// ---------------------------------------------------------------- messages
const runsOf = (threadId) => query(dbOf(name), "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?", threadId).map((row) => row.status);
const send = async (api, threadId, text, attachments = []) => {
  const had = runsOf(threadId).length;
  await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "message.dispatch", threadId, messageId: randomUUID(), text, attachments, dispatchMode: { type: "start_immediately" } });
  await until("the made-up agent answers", 90, async () => { const now = runsOf(threadId); return now.length > had && now.every((status) => ["completed", "failed", "cancelled", "interrupted"].includes(status)); });
  if (runsOf(threadId).some((status) => status !== "completed")) throw new Error(`runs ended ${runsOf(threadId).join(", ")}`);
  await sleep(1000);
};
const newMessage = (threadId, text) => check("a new message in an old thread is answered", async () => {
  const api = await connect(app, name);
  const had = messagesOf().filter((row) => row.thread === threadId).length;
  await send(api, threadId, text);
  api.close();
  const mine = messagesOf().filter((row) => row.thread === threadId);
  if (!mine.some((row) => row.role === "assistant" && row.text?.includes(text))) throw new Error(JSON.stringify(mine.slice(-3)));
  return `${had} -> ${mine.length} messages in the thread`;
});
/** The first pages of a new home. Nightly 20261214.173 still has three of them, later versions one. */
const passFirstPage = async (page) => {
  const which = await until("a first-start page", 45, async () => { const shown = await page.text(); return shown.includes("Welcome to Lecturn") ? "one page" : shown.includes("Connect your computers") ? "three pages" : undefined; });
  if (which === "one page") await page.click(/^Start$/);
  else {
    await page.click(/^Continue$/, 60);
    await page.waitForText("Connect your agents");
    await page.click(/^Continue$/);
    await page.click(/^Do not import projects$/, 60);
  }
  await until("the first-start page closes", 30, async () => !/Welcome to Lecturn|Connect your computers|Connect your agents|Import your projects/.test(await page.text()));
  return which;
};

// ---------------------------------------------------------------- the app's own update button
const offered = async (page) => {
  const state = await until("the app finds the new version by itself", 90, async () => { const now = await updateState(page); return now.availableVersion ? now : undefined; }).catch(async (error) => {
    say("NOTE", error.message, short(await updateState(page)), "- now with the button Check for updates");
    await page.click(/^Check for updates$/);
    return until("the update after asking for it", 60, async () => { const now = await updateState(page); return now.availableVersion ? now : undefined; });
  });
  if (state.availableVersion !== NEW) throw new Error(`the app offers ${state.availableVersion}, expected ${NEW}: ${short(state)}`);
  if (state.channel !== "nightly") throw new Error(`not the nightly channel: ${short(state)}`);
  return state;
};
const download = async (page) => {
  const button = await page.click(/ready to download/i);
  const began = Date.now();
  await until("the download", 900, async () => {
    const now = await updateState(page);
    if (now.status === "error" || now.errorContext) throw new Error(short(now));
    return now.status === "downloaded";
  });
  return `button "${button}", ${Math.round((Date.now() - began) / 1000)} s`;
};

const session = {};
const step = async (what, run) => { const result = await check(what, run); if (!result.ok) { screen("failed"); if (session.now?.page) await picture(session.now.page, "failed"); } return result; };
const beforeFile = join(outDir, "before.json");
const threadFile = join(outDir, "threads.json");

if (mode === "use") {
  makeHome(name);
  const repo = makeRepo(name);
  const up = await step(`the signed ${OLD} starts and its server answers`, async () => { session.now = await start(OLD); });
  if (up.ok) {
    const { page } = session.now;
    screen("started");
    await step("first-start page", () => passFirstPage(page));
    await step("project, three threads and answers of the made-up agent", async () => {
      cli(app, name, ["project", "add", repo]);
      const projectId = query(dbOf(name), "SELECT project_id FROM projection_projects WHERE deleted_at IS NULL")[0].project_id;
      const api = await connect(app, name);
      const ids = [];
      for (const [index, texts] of [["MSG first made-up message", "MANY 3"], ["MSG second thread"], ["MSG third thread"]].entries()) {
        const threadId = randomUUID();
        await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "thread.create", threadId, projectId, title: `Made-up thread ${index + 1}`, modelSelection: { instanceId: "mock", model: "echo" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
        for (const text of texts) await send(api, threadId, text);
        ids.push(threadId);
      }
      writeJson(threadFile, ids);
      api.close();
      return `${messagesOf().length} messages`;
    });
    await step("a file sent with a message", async () => {
      const bytes = Buffer.from("made-up file, sent with a message\n".repeat(20));
      const about = { type: "file", name: "made-up-file.txt", mimeType: "text/plain", sizeBytes: bytes.length };
      const api = await connect(app, name);
      const { attachmentId, relativeUrl } = await api.must("attachments.createUploadUrl", about);
      const answer = await fetch(new URL(relativeUrl, `http://127.0.0.1:${PORT}`), { method: "POST", headers: { "content-type": "text/plain" }, body: bytes });
      if (!answer.ok) throw new Error(`upload ${answer.status}`);
      await send(api, readJson(threadFile)[1], "MSG with a file", [{ ...about, id: attachmentId }]);
      api.close();
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (!Object.values(filesIn(join(stateOf(name), "attachments"))).includes(hash)) throw new Error("the file is not in the data folder");
    });
    await step("a saved connection to a made-up computer, without an account", async () => {
      const kept = await page.run(async (key) => {
        const catalog = JSON.parse((await window.desktopBridge.getConnectionCatalog()) ?? "null") ?? { schemaVersion: 1, targets: [], profiles: [], credentials: [], remoteDpopTokens: [], disabledEnvironmentIds: [] };
        const about = { connectionId: "bearer:made-up", environmentId: "made-up", label: "Made-up computer" };
        catalog.targets.push({ _tag: "BearerConnectionTarget", ...about });
        catalog.profiles.push({ _tag: "BearerConnectionProfile", ...about, httpBaseUrl: "http://127.0.0.1:9", wsBaseUrl: "ws://127.0.0.1:9" });
        catalog.credentials.push({ connectionId: about.connectionId, credential: { _tag: "BearerConnectionCredential", token: "made-up-token" } });
        localStorage.setItem(key, "kept");
        return window.desktopBridge.setConnectionCatalog(JSON.stringify(catalog));
      }, PROBE);
      if (kept !== true) throw new Error(`the app did not store it: ${kept}`);
      const file = readFileSync(join(stateOf(name), "connection-catalog.json"), "utf8");
      if (file.includes("made-up-token")) throw new Error("the token is stored in plain text");
    });
    await picture(page, "data");
    await sleep(2500);
    await step("the app ends after quitting", () => quit(session.now));
    // One more start and end, so that the copy and the counts are of an app at rest that has read its connection.
    await step("the old app reads all of it again", async () => {
      session.now = await start(OLD);
      const plain = factsOf();
      await inTheWindow(session.now.page, plain);
      await quit(session.now);
    });
    const before = factsOf();
    writeJson(beforeFile, before);
    say("before:", `migration ${before.migration.id}, ${before.threads.length} threads, ${before.messages.length} messages, ${Object.keys(before.attachments).length} attached files, ${Object.keys(before.settings).length} settings`);
    say("rows", JSON.stringify(Object.fromEntries(Object.entries(before.counts).filter(([, n]) => n > 0))));
    await step("a copy of the data folder", () => { execFileSync("/usr/bin/ditto", [homeOf("mac"), homeOf("copy")]); return `${statSync(dbOf("copy")).size} bytes of database`; });
  }
}

if (mode === "noclick") {
  await step("the app finds the new version by itself and does nothing without a click", async () => {
    session.now = await start(OLD);
    const { page } = session.now;
    const state = await offered(page);
    await sleep(20_000);
    const now = await updateState(page);
    if (now.status !== "available") throw new Error(short(now));
    await picture(page, "offered");
    return short(state);
  });
  await step("after quitting and starting it is still the old version", async () => {
    await quit(session.now);
    await sleep(10_000);
    if (versionOnDisk() !== OLD) throw new Error(`on the disk: ${versionOnDisk()}`);
    session.now = await start(OLD);
  });
  await step("downloaded but not installed: still the old version after quitting and starting", async () => {
    await offered(session.now.page);
    const loaded = await download(session.now.page);
    await quit(session.now);
    await sleep(20_000);
    if (versionOnDisk() !== OLD) throw new Error(`on the disk: ${versionOnDisk()}`);
    session.now = await start(OLD);
    return loaded;
  });
  await step("the app ends after quitting", () => quit(session.now));
}

if (mode === "update") {
  const ready = await step("the old app offers and downloads the new version", async () => {
    session.now = await start(OLD);
    await offered(session.now.page);
    return download(session.now.page);
  });
  if (ready.ok) await step("its button installs the new version and starts it again", async () => {
    const { page, pid } = session.now;
    const button = await page.click(/Click to restart and install/i);
    await page.waitForText(`Install update ${NEW} and restart Lecturn?`);
    await picture(page, "question");
    await page.click(/^Confirm$/);
    const began = Date.now();
    page.close();
    const seconds = () => Math.round((Date.now() - began) / 1000);
    await until("the old app ends by itself", 180, async () => !alive(pid));
    const ended = seconds();
    // From here on nothing but macOS and the app itself acts.
    await until("the new version starts by itself and its server answers", 420, async () => (await environment())?.serverVersion === NEW);
    const main = mainProcess();
    if (main === pid || versionOnDisk() !== NEW) throw new Error(`process ${main}, on the disk ${versionOnDisk()}`);
    return `button "${button}"; the old app ended after ${ended} s, ${NEW} answered after ${seconds()} s, migration ${lastMigration(dbOf(name)).id}`;
  });
  await sleep(10_000);
  screen("restarted");
  if (!ready.ok) await quit(session.now).catch((error) => say(error.message));
}

if (mode === "after") {
  const before = readJson(beforeFile);
  await step("the app that macOS started ends after quitting", async () => { if (!mainProcess()) throw new Error("it does not run"); await quit(); });
  const now = await nothingLost(before);
  await check("the database went forward", () => {
    if (now.migration.id < before.migration.id) throw new Error(`${before.migration.id} -> ${now.migration.id}`);
    return `migration ${before.migration.id} -> ${now.migration.id}${now.migration.id === before.migration.id ? " (these two versions have the same database)" : ""}`;
  });
  const up = await step(`${NEW} starts a second time`, async () => { session.now = await start(NEW); });
  if (up.ok) {
    await inTheWindow(session.now.page, before);
    say("updater:", short(await updateState(session.now.page)));
    await newMessage(readJson(threadFile)[0], "MSG after the update");
    await picture(session.now.page, "threads");
    await step("the app ends after quitting", () => quit(session.now));
  }
}

if (mode === "again") {
  const up = await step(`${NEW} starts a third time`, async () => { session.now = await start(NEW); });
  if (up.ok) {
    await check("the message sent after the update is still there", () => { if (!messagesOf().some((row) => row.text?.includes("MSG after the update"))) throw new Error("gone"); });
    await step("the app ends after quitting", () => quit(session.now));
  }
  await nothingLost(readJson(beforeFile));
}

if (mode === "older") {
  const before = readJson(beforeFile);
  const up = await step(`${OLD} opens the copy made before the update`, async () => { session.now = await start(OLD); });
  if (up.ok) {
    await inTheWindow(session.now.page, before);
    await newMessage(readJson(threadFile)[0], "MSG in the copy");
    await picture(session.now.page, "copy");
    await step("the app ends after quitting", () => quit(session.now));
  }
  const now = await nothingLost(before);
  await check("the copy stays on its database version", () => { if (now.migration.id !== before.migration.id) throw new Error(`${before.migration.id} -> ${now.migration.id}`); return String(now.migration.id); });
}

const logs = join(stateOf(name), "logs");
if (existsSync(logs)) cpSync(logs, join(outDir, `${mode}-logs`), { recursive: true });
writeFileSync(join(outDir, `${mode}-done.txt`), `${new Date().toISOString()}\n`);
finish();
