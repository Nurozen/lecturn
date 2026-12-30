// Fills a new home through a version's own server: seed-live.mjs <tree> <home>
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TREES, cli, connect, countsOf, dbOf, guardDisk, homeOf, makeHome, makeRepo, open, save, say, serve, sleep } from "./lib.mjs";

const [tree, name] = process.argv.slice(2);
guardDisk(Number(process.env.NEED_GB ?? 0.5));
makeHome(name);
const settingsPath = join(homeOf(name), "lecturn/userdata/settings.json");
const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
settings.providerInstances.scripted = { driver: "scripted", displayName: "Scripted", enabled: true };
writeFileSync(settingsPath, JSON.stringify(settings));

const server = await serve(tree, name, { label: `${tree}-seed` });
if (!server.ready) throw new Error(`server did not start: ${server.log().slice(-3000)}`);
say("server ready", server.readyMs, "ms");
const api = await connect(tree, name, server);
const run = (command) => api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", ...command });
const ids = { tree, projects: {}, threads: {}, notes: {} };
try {
  for (const folder of ["plain", "appbound", "stave"]) cli(tree, name, ["project", "add", makeRepo(name, folder)]);
  const db = open(dbOf(name));
  for (const row of db.prepare("SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL").all()) ids.projects[row.workspace_root.split("/").at(-1)] = row.project_id;
  db.close();
  say("projects", JSON.stringify(ids.projects));

  const mock = { instanceId: "mock", model: "echo" };
  const create = async (key, project, title) => {
    const threadId = randomUUID();
    await run({ type: "thread.create", threadId, projectId: ids.projects[project], title, modelSelection: mock, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
    ids.threads[key] = threadId;
    return threadId;
  };
  const projection = (threadId) => api.must("orchestration.getThreadProjection", { threadId });
  const send = async (threadId, text) => {
    await run({ type: "message.dispatch", threadId, messageId: randomUUID(), text, attachments: [], dispatchMode: { type: "start_immediately" } });
    for (let i = 0; i < 300; i++) {
      await sleep(200);
      const db = open(dbOf(name));
      const rows = db.prepare("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(threadId);
      db.close();
      if (rows.length > 0 && rows.every((row) => ["completed", "failed", "cancelled", "interrupted"].includes(row.status))) {
        if (rows.some((row) => row.status !== "completed")) throw new Error(`run ended ${JSON.stringify(rows)}`);
        return;
      }
    }
    throw new Error(`run did not end: ${text}`);
  };
  const note = async (key, threadId, comment) => {
    const db = open(dbOf(name));
    const message = db.prepare("SELECT message_id, role, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'assistant' ORDER BY rowid DESC").get(threadId);
    db.close();
    const id = randomUUID();
    await api.must("threadNotes.create", { id, threadId, messageId: message.message_id, messageRole: "assistant", text: message.text.slice(0, 6), comment, start: 0, end: 6, prefix: "", suffix: message.text.slice(6, 20) });
    ids.notes[key] = id;
  };

  const live = await create("live", "plain", "Old live thread");
  await send(live, "MSG liveword one");
  await send(live, "MANY 12");
  await note("live", live, "note on the live thread");
  const app = await create("app", "appbound", "App-bound thread");
  await send(app, "MSG appword");
  const stave = await create("stave", "stave", "Stave thread");
  await send(stave, "MSG staveword");

  for (const key of ["broken", "broken2"]) await send(await create(key, "plain", `Thread with a ${key} row`), "MSG brokenword");
  const parent = await create("forkParent", "plain", "Fork parent, deleted");
  await send(parent, "MSG parentword");
  await note("forkParent", parent, "note on the deleted parent");
  const child = randomUUID();
  await run({ type: "thread.fork", sourceThreadId: parent, targetThreadId: child, sourcePoint: { type: "latest_stable" }, title: "Fork of a deleted thread" });
  ids.threads.forkChild = child;
  await send(child, "MSG childword");
  const gone = await create("deleted", "plain", "Deleted thread with everything");
  await send(gone, "MSG goneword");
  await send(gone, "MANY 5");
  await note("deleted", gone, "note on the deleted thread");
  for (const threadId of [parent, gone]) await run({ type: "thread.delete", threadId });
  say("threads made, two deleted");

  const scenarios = join(TREES[tree], "apps/server/src/squire/testdata/scenarios");
  const fakes = scenarios.replace(/scenarios$/, "fake");
  for (const file of ["00-lead-onboarding.json", "01-ci-failure-recommend.json", "05-merged-propose-thread.json", "07-overlap-risk.json"]) {
    const result = cli(tree, name, ["squire", "load-fixture", join(scenarios, file), "--fake-provider", join(fakes, file), "--base-dir", join(homeOf(name), "lecturn")], { allowFailure: true });
    say(file, result.status, (result.out + result.err).trim().slice(-400));
  }
  const made = await api.call("squire.create", {
    requestId: randomUUID(), homeProjectId: ids.projects.plain, providerInstanceId: "scripted", name: "Watcher", brief: "squireword brief",
    grants: [{ kind: "project", targetId: ids.projects.plain }], events: {}, permissions: {}, budgets: {},
  });
  say("squire.create", JSON.stringify(made).slice(0, 700));
  ids.squire = made.value?.squire?.id;
  const squires = open(dbOf(name));
  const members = squires.prepare("SELECT id FROM squire WHERE role = 'squire' ORDER BY created_at").all().map((row) => row.id);
  ids.lead = squires.prepare("SELECT id FROM squire WHERE role = 'lead'").get()?.id;
  squires.close();
  const room = await api.call("squire.room.create", { requestId: randomUUID(), topic: "Fixture room", members });
  ids.squires = members;
  ids.room = room.value?.room?.id;
  say("room", ids.room ?? JSON.stringify(room).slice(0, 500));
  if (ids.room) await api.call("squire.room.post", { requestId: randomUUID(), roomId: ids.room, body: "roomword post" });
  await sleep(3000);
  say("live projection items", (await projection(live)).turnItems?.length);
} finally {
  api.close();
  say("stopped", JSON.stringify(await server.stop()));
}
save(`${name}-ids.json`, ids);
const counts = countsOf(dbOf(name));
say(JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))));
