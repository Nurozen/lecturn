// Adds by SQL what a live server cannot make quickly: seed-sql.mjs <home> <items> <bytes per item>
// Every text of a deleted thread carries a word of its own (zq<n>z), listed in out/<home>-words.json.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dbBytes, dbOf, guardDisk, homeOf, load, open, save, say } from "./lib.mjs";

// Then: how many of the bulk threads get events (two for each item), and how many of the last ones are deleted.
const [name, itemsText = "100000", bytesText = "4096", eventThreads = "0", deletedThreads = "0"] = process.argv.slice(2);
const items = Number(itemsText), bytes = Number(bytesText);
const path = dbOf(name);
guardDisk((items * (bytes + 900) * 1.4) / 1e9);
const ids = load(`${name}-ids.json`);
const db = open(path, false);
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA cache_size = -200000; PRAGMA wal_autocheckpoint = 4000");
const all = (sql, ...args) => db.prepare(sql).all(...args);
const at = "2026-11-01T08:00:00.000Z";
const T = ids.threads, P = ids.projects;
const notes = [];

// 1. Cards with main's old name, one with its saved document, one refused.
const template = all("SELECT * FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'dynamic_tool' LIMIT 1", T.live)[0];
const copyItem = (threadId, id, change, columns = {}) => {
  const base = all("SELECT * FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1", threadId)[0];
  const ordinal = base.ordinal + 1;
  const payload = { ...JSON.parse(template.payload_json), id, threadId, runId: base.run_id, nodeId: base.node_id, providerThreadId: base.provider_thread_id, providerTurnId: null, ordinal, ...change };
  const row = { ...template, turn_item_id: id, thread_id: threadId, run_id: base.run_id, node_id: base.node_id, provider_thread_id: base.provider_thread_id, provider_turn_id: null, ordinal, payload_json: JSON.stringify(payload), ...columns };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO orchestration_v2_projection_turn_items (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row));
  db.prepare("INSERT OR IGNORE INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal) VALUES (?, ?, ?)").run(threadId, id, ordinal);
};
const cardOf = (key, extra) => ({
  type: "dynamic_tool", title: null, toolName: "weather.get_weather", input: { city: "Fixture" },
  output: { lecturnMcpApp: { attachmentId: ids.cardFiles[key], server: "weather", tool: "get_weather", resourceUri: "ui://weather/app.html" }, result: { content: [{ type: "text", text: `card text ${key}` }] }, ...extra },
});
mkdirSync(join(homeOf(name), "lecturn/userdata/attachments"), { recursive: true });
ids.cards = {};
ids.cardFiles = Object.fromEntries(["live", "app", "deleted", "forkParent"].map((key) => [key, `${T[key]}-${randomUUID()}-html`]));
for (const key of ["live", "app", "deleted", "forkParent"]) {
  ids.cards[key] = `turn-item:card:${key}`;
  copyItem(T[key], ids.cards[key], cardOf(key));
  writeFileSync(join(homeOf(name), `lecturn/userdata/attachments/${ids.cardFiles[key]}.html`), `<!doctype html><p>card ${key}</p>`);
}

// 2. A waiting message whose stored JSON is cut off.
ids.broken = [];
for (const [key, type] of [["broken", "user_message"], ["broken2", "reasoning"]]) {
  try {
    copyItem(T[key], `turn-item:broken:${key}`, {}, { type, status: "pending", payload_json: '{"type":"user_message","inputIntent":"queued_turn","text":"cut of' });
    ids.broken.push(`turn-item:broken:${key}`);
    notes.push(`broken JSON row stored as ${type}`);
  } catch (error) { notes.push(`broken JSON row as ${type} refused by the old schema: ${error.message}`); }
}

// 3. App-bound and Stave projects.
db.prepare("UPDATE projection_projects SET app_id = 'com.example.fixture', app_workspace_root = workspace_root WHERE project_id = ?").run(P.appbound);
const app = { appId: "com.example.fixture", name: "Fixture app", iconDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", toolPrefix: "fx", refPrefixes: ["fx:"], liveTools: false, gatedTools: [] };
db.prepare("INSERT INTO app_registrations (app_id, registration_json, state, created_at, updated_at) VALUES (?, ?, 'revoked', ?, ?)").run("com.example.fixture", JSON.stringify(app), at, at);
db.prepare("INSERT INTO stave_project_lifecycle (project_id, workspace_root, space_id, disposition, updated_at) SELECT project_id, workspace_root, 'fixture-space', 'live', ? FROM projection_projects WHERE project_id = ?").run(at, P.stave);

// 4. Words. Settled values for columns that hold a kind or a state; anything else is free text.
const words = [];
const word = (table, column, thread) => {
  const text = `zq${words.length}z`;
  words.push({ word: text, table, column, thread });
  return text;
};
const settled = {
  decision_jobs: { state: "succeeded" }, decision_scans: { state: "succeeded" }, decision_coverage: { state: "complete" },
  decision_evidence: { role: "user", source_hash: "hash" }, decision_sources: { role: "user", source_hash: "hash" },
  decision_relationships: { state: "accepted" },
  thread_decisions: { attribution: "user-directed" }, thread_notes: { message_role: "user" },
  contextual_preparations: { state: "accepted" }, contextual_conflicts: { status: "resolved" }, contextual_turn_queue: { state: "settled" },
  contextual_supply: { acceptance: "accepted" }, contextual_outbox: { kind: "packet" },
  squire_card: { kind: "notice", status: "dismissed", origin: "event" }, squire_event: { kind: "turn-finished", status: "consumed" },
  squire_action_log: { kind: "card_created" }, squire_budget_usage: { kind: "steer" }, squire_summary: { status: "ready", stage: "final" },
  agent_feedback: {}, scheduled_tasks: { last_run_status: "never", thread_mode: "new_thread", runtime_mode: "full-access", interaction_mode: "default", created_by: "user", creation_source: "web" },
  orchestration_v2_projection_plans: { kind: "todo_list", status: "completed" },
  orchestration_v2_projection_subagents: { status: "completed", origin: "provider_native", completion_delivery_state: null },
  orchestration_v2_projection_runtime_requests: { kind: "user_input", status: "resolved" },
  orchestration_v2_command_receipts: { status: "accepted", command_type: "thread.create" },
  orchestration_v2_effect_outbox: { status: "failed", effect_type: "provider-turn.start" },
  orchestration_v2_thread_launch_workflows: { status: "completed" },
  provider_session_runtime: { status: "stopped", runtime_mode: "full-access" }, projection_thread_sessions: { status: "stopped", runtime_mode: "full-access" },
  projection_thread_messages: { role: "user" }, projection_thread_pull_requests: { source: "manual" },
  orchestration_events: { aggregate_kind: "thread", event_type: "turn-item.updated", actor_kind: "server" },
};
// Tables that belong to no one thread, or whose rows a server must be able to read whole.
const skip = new Set(["orchestration_v2_events", "orchestration_v2_legacy_imports", "projection_threads", "orchestration_v2_projection_threads", "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_turn_item_positions", "orchestration_v2_projection_provider_session_bindings", "orchestration_v2_message_search", "contextual_thread_settings", "decision_thread_state",
  "scheduled_tasks", "orchestration_events", "contextual_turn_watermarks",
  "squire_card", "squire_event", "squire_action_log", "squire_summary", "thread_decisions", "decision_evidence", "thread_notes"]);
const refused = [];
const put = (table, row) => { const keys = Object.keys(row); db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row)); };
let serial = 0;
/** One made-up row of a table for a thread, with a word in each column that can hold text. */
const synthesize = (table, thread, threadId, projectId, fixed = {}) => {
  const columns = all('SELECT name, type, "notnull" AS required, dflt_value AS fallback, pk FROM pragma_table_info(?)', table);
  const row = {};
  const made = [];
  const text = (column) => { const value = word(table, column, thread); made.push(value); return value; };
  for (const { name: column, type, required, fallback, pk } of columns) {
    const known = { ...settled[table], ...fixed };
    if (column in known) { row[column] = known[column]; continue; }
    if (type === "INTEGER") { if (pk && !required) continue; if (required && fallback === null) row[column] = ++serial; continue; }
    if (/thread_id$/.test(column) && !/native|provider/.test(column)) { row[column] = threadId; continue; }
    if (column === "project_id") { row[column] = projectId; continue; }
    if (/(_at|_until)$/.test(column)) { if (required) row[column] = at; continue; }
    if (/_json$/.test(column)) { row[column] = JSON.stringify({ text: text(column) }); continue; }
    if (/(^id|_id|_key|fingerprint|_hash|^host|^repository|_epoch|_version|_ref)$/.test(column)) { if (required || pk) row[column] = `made-${table}-${++serial}`; continue; }
    if (fallback !== null) continue;
    row[column] = text(column);
  }
  const keys = Object.keys(row);
  try {
    db.prepare(`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row));
    return row;
  } catch (error) {
    for (const value of made) words.splice(words.findIndex((entry) => entry.word === value), 1, { word: null });
    refused.push(`${table}: ${error.message}`);
  }
};
/** A note and a decision with its quotation, as the lists show them. */
const saved = (thread, threadId) => {
  const quote = word("thread_notes", "quote_text", thread);
  put("thread_notes", { id: `made-note-${thread}`, project_id: P.plain, thread_id: threadId, message_id: "made-message", message_role: "user", quote_text: quote, comment: word("thread_notes", "comment", thread), anchor_json: JSON.stringify({ start: 0, end: quote.length, prefix: word("thread_notes", "anchor_json", thread), suffix: "" }), created_at: at, updated_at: at });
  const cited = word("decision_evidence", "quote", thread);
  const provenance = { descriptionRevision: 1, sourceFingerprint: "made", canonicalVersion: "v1", templateVersion: "v1", detectorModel: "mock", writerSelection: { instanceId: "mock", model: "echo" }, writerConfigurationGeneration: "g", identityConfidence: "configuration-only" };
  put("thread_decisions", { id: `made-decision-${thread}`, project_id: P.plain, thread_id: threadId, thread_title: word("thread_decisions", "thread_title", thread), title: word("thread_decisions", "title", thread), body: word("thread_decisions", "body", thread), rationale: word("thread_decisions", "rationale", thread), comment: word("thread_decisions", "comment", thread), attribution: "user-directed", source_sequence: 1, occurred_at: at, created_at: at, updated_at: at, provenance_json: JSON.stringify(provenance), action_key: `made-${thread}` });
  put("decision_evidence", { id: `made-evidence-${thread}`, decision_id: `made-decision-${thread}`, thread_id: threadId, message_id: "made-message", role: "user", source_hash: "hash", source_generation: 0, canonical_version: "v1", quote: cited, start_offset: 0, end_offset: cited.length, prefix: word("decision_evidence", "prefix", thread), suffix: word("decision_evidence", "suffix", thread), source_sequence: 1 });
};
const tables = all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%message_search_%' ORDER BY 1").map((row) => row.name);
for (const thread of ["deleted", "forkParent"]) {
  const threadId = T[thread];
  for (const table of tables) {
    if (skip.has(table)) continue;
    const columns = all("SELECT name FROM pragma_table_info(?)", table).map((row) => row.name);
    // What a server wrote for the thread stays as it is; a live fork must be able to read its deleted source.
    if (table.startsWith("orchestration_v2_projection_") && (thread === "forkParent" || (columns.includes("thread_id") && all(`SELECT 1 FROM "${table}" WHERE thread_id = ? LIMIT 1`, threadId).length > 0))) continue;
    if (columns.some((column) => ["thread_id", "target_thread_id", "source_thread_id"].includes(column))) synthesize(table, thread, threadId, P.plain);
  }
  // Squire rows must be readable: copies of rows a Squire wrote, about this thread.
  for (const [table, fields, texts, jsons] of [
    ["squire_card", { status: "dismissed", resolution: "dismissed", target_thread_id: threadId, dedupe_key: null }, ["title", "why"], ["payload_json", "evidence_json", "trigger_json"]],
    ["squire_event", { status: "delivered", thread_id: threadId }, [], ["payload_json"]],
    ["squire_action_log", { thread_id: threadId, invocation_key: null, execution_key: null }, [], ["data_json"]],
    ["squire_summary", { thread_id: threadId }, [], ["summary_json"]],
  ]) {
    const [row] = all(`SELECT * FROM ${table} LIMIT 1`);
    if (typeof row.id === "number") delete row.id; else if (row.id) row.id = `made-${table}-${thread}`;
    if (row.state_key) row.state_key = `made-${thread}`;
    if (row.run_id && table === "squire_summary") row.run_id = `made-run-${thread}`;
    Object.assign(row, fields);
    for (const column of texts) row[column] = word(table, column, thread);
    for (const column of jsons) row[column] = JSON.stringify({ ...JSON.parse(row[column] ?? "{}"), fixtureText: word(table, column, thread) });
    put(table, row);
  }
  saved(thread, threadId);
  // Texts that reach the thread through another row.
  const packet = all("SELECT id FROM contextual_packets WHERE thread_id = ?", threadId)[0];
  if (packet) synthesize("contextual_display_summaries", thread, threadId, P.plain, { packet_id: packet.id });
  synthesize("contextual_evaluations", thread, threadId, P.plain);
  synthesize("decision_evaluations", thread, threadId, P.plain);
  // Rows a server wrote: the word goes into their JSON, their title and their last error.
  for (const table of tables.filter((entry) => /^orchestration_v2_projection_|^orchestration_events$|_effect_outbox$/.test(entry))) {
    const columns = all("SELECT name, pk FROM pragma_table_info(?)", table);
    const key = columns.find((column) => column.pk)?.name;
    const owner = columns.find((column) => ["thread_id", "stream_id", "target_thread_id"].includes(column.name))?.name;
    if (!owner || !columns.some((column) => column.name === "payload_json")) continue;
    for (const row of all(`SELECT "${key}" AS id FROM "${table}" WHERE "${owner}" = ? AND json_valid(payload_json) AND payload_json NOT LIKE '%zq%z%'`, threadId)) {
      db.prepare(`UPDATE "${table}" SET payload_json = json_set(payload_json, '$.fixtureText', ?) WHERE "${key}" = ?`).run(word(table, "payload_json", thread), row.id);
    }
  }
  const title = word("orchestration_v2_projection_threads", "title", thread);
  db.prepare("UPDATE orchestration_v2_projection_threads SET title = ?, payload_json = json_set(payload_json, '$.title', ?) WHERE thread_id = ?").run(title, title, threadId);
}
for (const threadId of [T.live, T.app]) synthesize("mcp_app_model_context", "live", threadId, P.plain);
synthesize("scheduled_tasks", "live", T.live, P.plain, { enabled: 0 });
saved("live", T.live);
// The rebuilt search index has to see the rows above.
try { synthesize("orchestration_v2_message_search", "deleted", T.deleted, P.plain); } catch (error) { refused.push(String(error)); }

// 5. Bulk: threads of 1,000 finished items each, with a run of their own.
const perThread = Math.min(1000, Math.ceil(items / 20));
const count = Math.ceil(items / perThread);
const shell = all("SELECT * FROM orchestration_v2_projection_threads WHERE thread_id = ?", T.live)[0];
const run = all("SELECT * FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal LIMIT 1", T.live)[0];
const swap = (row, thread) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === "string" ? value.replaceAll(T.live, thread) : value]));
const itemBase = swap(template, "@T@");
const line = "made-up output line with some words in it 0123456789\n";
const fill = line.repeat(Math.ceil(Math.max(0, bytes - template.payload_json.length) / line.length));
const kinds = ["command_execution", "reasoning", "dynamic_tool", "assistant_message"];
const started = performance.now();
const top = all("SELECT max(sequence) AS n FROM orchestration_events")[0].n;
ids.bulk = [];
for (let n = 0; n < count; n++) {
  const threadId = `bulk-thread-${n}`;
  if (n < 3) ids.bulk.push(threadId);
  db.exec("BEGIN");
  const title = `Bulk thread ${n}`;
  const thread = swap(shell, threadId);
  put("orchestration_v2_projection_threads", { ...thread, title, payload_json: thread.payload_json.replace("Old live thread", title) });
  put("orchestration_v2_projection_runs", swap(run, threadId));
  const runId = swap(run, threadId).run_id;
  const kind = kinds[n % kinds.length];
  const base = swap(itemBase, threadId);
  const node = base.node_id.replace("@T@", threadId), provider = base.provider_thread_id.replace("@T@", threadId);
  const extra = { command_execution: "'input', 'ls', 'output', ?, 'exitCode', 0", reasoning: "'text', ?, 'streaming', json('false')", dynamic_tool: "'toolName', 'step', 'input', json('{}'), 'output', ?", assistant_message: "'messageId', 'bulk-message-' || i, 'text', ?, 'streaming', json('false')" }[kind];
  db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, ordinal, type, status, updated_at, payload_json)
    SELECT 'bulk-item-' || ? || '-' || i, ?, ?, ?, ?, NULL, 1000000 + i, ?, 'completed', '${at}',
      json_object('id', 'bulk-item-' || ? || '-' || i, 'threadId', ?, 'runId', ?, 'nodeId', ?, 'providerThreadId', ?, 'providerTurnId', NULL, 'nativeItemRef', NULL, 'parentItemId', NULL,
        'ordinal', 1000000 + i, 'status', 'completed', 'title', 'step ' || i, 'startedAt', '${at}', 'completedAt', '${at}', 'updatedAt', '${at}', 'type', ?, ${extra}) FROM n`)
    .run(Math.min(perThread, items - n * perThread), n, threadId, runId, node, provider, kind, n, threadId, runId, node, provider, kind, fill);
  db.prepare("INSERT OR IGNORE INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal) SELECT thread_id, turn_item_id, ordinal FROM orchestration_v2_projection_turn_items WHERE thread_id = ?").run(threadId);
  if (n < Number(eventThreads)) {
    db.prepare(`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id, correlation_id, actor_kind, payload_json, metadata_json, application_event_version)
      SELECT 'bulk-event-' || item.turn_item_id || '-' || step.s, 'thread', item.thread_id, (item.ordinal - 1000001) * 2 + step.s, 'turn-item.updated', '${at}', 'bulk-command-' || item.thread_id, 'bulk-command-' || item.thread_id, 'server',
        json_set(json_remove(item.payload_json, '$.output', '$.text'), ${{ command_execution: "'$.output', 'short'", reasoning: "'$.text', 'short'", dynamic_tool: "'$.output', 'short'", assistant_message: "'$.text', 'short'" }[kind]}, '$.status', CASE step.s WHEN 0 THEN 'running' ELSE 'completed' END), '{"providerInstanceId":"mock"}', 2
      FROM orchestration_v2_projection_turn_items AS item, (SELECT 0 AS s UNION ALL SELECT 1) AS step WHERE item.thread_id = ? ORDER BY item.ordinal, step.s`).run(threadId);
  }
  if (n >= count - Number(deletedThreads)) db.prepare("UPDATE orchestration_v2_projection_threads SET deleted_at = ?, payload_json = json_set(payload_json, '$.deletedAt', ?) WHERE thread_id = ?").run(at, at, threadId);
  db.exec("COMMIT");
  if (n % 50 === 0) guardDisk();
}
// Every other project of the reader set is behind: Squire, decisions and Stave stand 200 events back.
db.exec("UPDATE orchestration_v2_projection_metadata SET last_sequence = (SELECT max(sequence) FROM orchestration_events) WHERE projection_name = 'thread-projections'");
const behind = Math.max(1, top - 200);
db.prepare("UPDATE squire_reactor_cursor SET sequence = ?, enabled = 1").run(behind + 60);
db.prepare("UPDATE decision_ingestion_cursor SET sequence = ?").run(behind + 30);
db.prepare("UPDATE stave_lifecycle_cursor SET last_applied_sequence = ?").run(behind + 90);
ids.cursors = { top, squire: behind + 60, decision: behind + 30, stave: behind + 90 };
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
save(`${name}-ids.json`, ids);
save(`${name}-words.json`, words.filter((entry) => entry.word !== null));
say(name, "bulk", count, "threads", items, "items", Math.round(performance.now() - started), "ms,", (dbBytes(path) / 1e6).toFixed(0), "MB,", words.length, "words");
for (const text of [...notes, ...refused]) say(" ", text);
