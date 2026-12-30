// read.mjs <tree> <home> <label> [act]: starts a version's server on the home and reads it through the API the web page uses.
// With "act" it also sends messages, forks and deletes. Answers go to out/<home>-read-<label>.json.
import { randomUUID } from "node:crypto";
import { connect, dbOf, dbBytes, hash, load, open, save, say, serve, sleep } from "./lib.mjs";
const [tree, name, label, act] = process.argv.slice(2);
const ids = load(`${name}-ids.json`);
const before = dbBytes(dbOf(name));
const server = await serve(tree, name, { label: `${tree}-${label}` });
say(name, tree, label, "ready", server.ready, server.readyMs, "ms; size", Math.round(before / 1e6), "->", Math.round(dbBytes(dbOf(name)) / 1e6), "MB, peak", Math.round(server.peak() / 1e6), "MB");
if (!server.ready) { say(server.log().slice(-3000)); process.exit(1); }
const answers = {};
const api = await connect(tree, name, server);
const short = (value) => { const text = JSON.stringify(value) ?? "undefined"; return text.length > 260 ? `${text.slice(0, 200)}...` : text; };
try {
  const ask = async (key, tag, payload, pick, until) => {
    const started = performance.now();
    const result = await api.call(tag, payload, until);
    const value = result.ok ? pick(result.value ?? result.values) : { error: JSON.stringify(result.error).slice(0, 3000) };
    answers[key] = value;
    say(" ", key, `${Math.round(performance.now() - started)} ms`, short(value));
    return result;
  };
  const shape = (p) => { const q = p.projection ?? p; return { title: (q.thread ?? q).title, items: q.turnItems?.length ?? q.visibleTurnItems?.length, shown: q.visibleTurnItems?.length, messages: q.messages?.length, runs: q.runs?.length, texts: hash(JSON.stringify((q.messages ?? []).map((m) => m.text))) }; };
  for (const [key, threadId] of Object.entries(ids.threads)) await ask(`thread ${key}`, "orchestration.getThreadProjection", { threadId }, shape);
  for (const threadId of ids.bulk ?? []) await ask(`thread ${threadId}`, "orchestration.getThreadProjection", { threadId }, shape);
  for (const key of ["live", "app", "forkChild", "stave"]) {
    await ask(`subscribe ${key}`, "orchestration.subscribeThread", { threadId: ids.threads[key] }, (values) => { const first = values.find((v) => v.kind === "snapshot" || v.snapshot || v.projection) ?? values[0]; return { kind: first?.kind ?? first?.type, keys: Object.keys(first ?? {}).slice(0, 8) }; }, (values) => values.length > 0);
  }
  for (const [key, itemId] of Object.entries(ids.cards ?? {})) {
    await ask(`card ${key}`, "orchestration.getTurnItem", { threadId: ids.threads[key], itemId }, (v) => ({ output: v.item?.output, card: v.item?.output?.lecturnMcpApp?.resourceUri }));
    const url = await api.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId: ids.cardFiles[key], renderIntent: "mcp-app" } });
    const page = url.ok ? await fetch(new URL(url.value.relativeUrl, api.base), { signal: AbortSignal.timeout(5000) }) : undefined;
    answers[`card page ${key}`] = page ? `${page.status} ${(await page.text()).includes(`card ${key}`)}` : JSON.stringify(url.error).slice(0, 200);
    say("  card page", key, answers[`card page ${key}`]);
  }
  for (const itemId of ids.broken ?? []) await ask(`broken ${itemId}`, "orchestration.getTurnItem", { threadId: ids.threads[itemId.split(":").at(-1)], itemId }, (v) => v.item);
  await ask("notes", "threadNotes.list", {}, (v) => v.notes.map((n) => [n.comment, n.threadTitle, n.anchorState]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  await ask("decisions", "threadDecisions.list", { projectId: ids.projects.plain, reviewState: "all", lifecycle: "all" }, (v) => v.decisions.map((d) => [d.id, d.title, d.evidence?.length]).sort());
  for (const id of ["made-decision-live"]) await ask("decision", "threadDecisions.get", { projectId: ids.projects.plain, id, decisionId: id }, (v) => v);
  await ask("contextual", "contextual.status", { threadId: ids.threads.live }, (v) => Object.keys(v).sort());
  for (const squireId of [ids.lead, ...(ids.squires ?? [])]) {
    await ask(`squire ${squireId.slice(-4)}`, "squire.get", { squireId }, (v) => [(v.squire ?? v).name, (v.squire ?? v).status, (v.squire ?? v).lifecycle]);
    await ask(`squire items ${squireId.slice(-4)}`, "squire.items.list", { squireId, scope: "all" }, (v) => (v.items ?? v.cards).map((c) => [c.kind, c.status, c.title]).sort());
    await ask(`squire log ${squireId.slice(-4)}`, "squire.actionLog.list", { squireId }, (v) => v.entries.length);
  }
  if (ids.room) await ask("room", "squire.room.posts", { roomId: ids.room }, (v) => [v.room.topic, v.posts.map((p) => p.body)]);
  await ask("squire page", "squire.subscribe", {}, (values) => Object.keys(values[0] ?? {}).sort(), (values) => values.length > 0);
  await ask("shell", "orchestration.subscribeShell", {}, (values) => { const v = values[0]; const s = v.snapshot ?? v; return { projects: s.projects?.length, threads: s.threads?.length }; }, (values) => values.length > 0);
  for (const query of ["liveword", "childword", "goneword", "parentword"]) await ask(`search ${query}`, "orchestration.searchThreads", { query, limit: 20 }, (v) => (v.results ?? v.matches ?? v.threads ?? []).length);

  if (act === "act") {
    const run = (command) => api.call("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", ...command });
    const settle = async (threadId, runs) => {
      for (let i = 0; i < 200; i++) {
        await sleep(200);
        const db = open(dbOf(name));
        const rows = db.prepare("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal").all(threadId);
        db.close();
        if (rows.length > runs && ["completed", "failed", "cancelled", "interrupted"].includes(rows.at(-1).status)) return rows.at(-1).status;
      }
      return "did not end";
    };
    const runsOf = (threadId) => { const db = open(dbOf(name)); try { return db.prepare("SELECT count(*) AS n FROM orchestration_v2_projection_runs WHERE thread_id = ?").get(threadId).n; } finally { db.close(); } };
    for (const key of ["live", "app", "forkChild", "stave"]) {
      const threadId = ids.threads[key], runs = runsOf(threadId);
      const sent = await run({ type: "message.dispatch", threadId, messageId: randomUUID(), text: `MSG afterword ${key}`, attachments: [], dispatchMode: { type: "start_immediately" } });
      answers[`send ${key}`] = sent.ok ? await settle(threadId, runs) : JSON.stringify(sent.error).slice(0, 300);
      say("  send", key, answers[`send ${key}`]);
    }
    // Two threads deleted after the update: one alone, one that a live fork shows.
    const db = open(dbOf(name));
    const words = [];
    db.close();
    for (const key of ["newDeleted", "newForkParent"]) {
      const threadId = randomUUID();
      await run({ type: "thread.create", threadId, projectId: ids.projects.plain, title: `zqtitle${key}z`, modelSelection: { instanceId: "mock", model: "echo" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
      await run({ type: "message.dispatch", threadId, messageId: randomUUID(), text: `MSG zqtext${key}z`, attachments: [], dispatchMode: { type: "start_immediately" } });
      const status = await settle(threadId, 0);
      ids.threads[key] = threadId;
      if (key === "newForkParent") {
        const fork = await run({ type: "thread.fork", sourceThreadId: threadId, targetThreadId: (ids.threads.newForkChild = randomUUID()), sourcePoint: { type: "latest_stable" }, title: "New fork" });
        answers["new fork"] = fork.ok;
      }
      const gone = await run({ type: "thread.delete", threadId });
      answers[`delete ${key}`] = [status, gone.ok];
      say("  delete", key, status, gone.ok);
    }
    await sleep(1500);
    save(`${name}-ids.json`, ids);
  }
} finally {
  api.close();
  if (process.env.STAY_MS) await sleep(Number(process.env.STAY_MS));
  say("  stopped", JSON.stringify(await server.stop()));
}
const lines = server.log().split("\n").filter((line) => /\b(WARN|ERROR|FATAL)\b/.test(line));
say("  log lines with a warning or an error:", lines.length);
for (const line of [...new Set(lines.map((text) => text.replace(/^\[[^\]]*\] /, "").replace(/#\d+/g, "#")))].slice(0, 25)) say("    ", line.slice(0, 260));
save(`${name}-read-${label}.json`, answers);
