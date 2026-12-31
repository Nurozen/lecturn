#!/usr/bin/env node
// batch-be7d114a7fdc adds "[blankcode]": code blocks with blank lines in a list, a quote and a 4-backtick fence (#29755).
// Synthetic `codex` stand-in for UI fixtures (batch-59d1eb6ddf37 adds "[mcpapp]" (an MCP App that asks for full screen on load); batch-edfe1d5f4165 adds "[html]" (MCP html_render) and "[million]" (999,700 tokens used); batch-d97db12074ef; batch-2ccbc3b15a04 adds "[subagents]" (two codex
// subAgentActivity children that each run a short turn) and "[live]" (a turn whose long shell command stays inProgress forever);
// batch-4ab922afbebc adds a Fast service tier on
// gpt-6-astra (default) and a "[diagram]" prompt whose final answer carries a mermaid block): fake ready account (no credentials), fixed
// synthetic models, scripted turns. Never contacts OpenAI. Shapes follow the repo's codex app-server replay
// fixtures (orchestration-v2/testkit/fixtures/*/codex_transcript.ndjson, provider/testFixtures/codexMultiAgentWire.json).
// turn/start: prompt containing "[hang]" -> inProgress turn that never completes (Working / queued runs);
// otherwise a scripted completed turn: reasoning, commentary, command, file change, final answer.
// Method names (no payloads) are appended to <bin>/../codex-stub-calls.log for debugging.
import * as readline from "node:readline";
import * as fs from "node:fs";
import * as path from "node:path";
const VERSION = "99.0.0";
const callLog = path.join(path.dirname(process.argv[1]), "..", "codex-stub-calls.log");
const note = (s) => { try { fs.appendFileSync(callLog, `${new Date().toISOString()} ${process.pid} ${s}\n`); } catch {} };
const args = process.argv.slice(2);
if (args.includes("--version") || args[0] === "-V") { console.log(`codex-cli ${VERSION}`); process.exit(0); }
if (!args.includes("app-server")) { console.error("codex stub: only app-server is supported in this fixture"); process.exit(1); }
const effort = (e) => ({ reasoningEffort: e, description: `${e} reasoning` });
const model = (id, description, isDefault = false) => ({ id, model: id, displayName: id, description, hidden: false, isDefault,
  defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"].map(effort), inputModalities: ["text", "image"] });
const astra = { ...model("gpt-6-astra", "Fixture flagship model", true), additionalSpeedTiers: ["fast"], serviceTiers: [{ id: "fast", name: "Fast", description: "Fixture fast tier" }], defaultServiceTier: "fast" };
// batch-edfe1d5f4165: a fourth model with a long display name (context handoff detail width, #19098).
const extended = { ...model("gpt-6-nova-extended-context-preview", "Fixture long-context preview"), displayName: "GPT-6 Nova Extended Context Preview (2026-10-14)" };
const models = [astra, model("gpt-6-nova", "Fixture fast model"), model("gpt-6-mini", "Fixture small model"), extended];
const nowS = () => Math.floor(Date.now() / 1000);
const threadObj = (id, cwd, forkedFromId = null) => ({ id, extra: null, sessionId: id, forkedFromId, parentThreadId: null, preview: "", projectId: null,
  ephemeral: false, historyMode: "legacy", modelProvider: "openai", createdAt: nowS(), updatedAt: nowS(), recencyAt: nowS(), status: { type: "idle" },
  path: "/tmp/codex-stub/rollout.jsonl", cwd, cliVersion: VERSION, source: "vscode", canAcceptDirectInput: true, threadSource: null,
  agentNickname: null, agentRole: null, gitInfo: null, name: null, turns: [] });
const threadResult = (id, cwd, forkedFromId = null) => ({ thread: threadObj(id, cwd, forkedFromId), model: "gpt-6-astra", modelProvider: "openai", serviceTier: "default", cwd,
  runtimeWorkspaceRoots: [cwd], instructionSources: [], approvalPolicy: "on-request", approvalsReviewer: "user",
  sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
  activePermissionProfile: null, reasoningEffort: "medium", multiAgentMode: "explicitRequestOnly" });
let seq = 0; const cwds = new Map(); const goals = new Map(); const mcps = new Map();
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const importable = () => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), "..", "import-session.json"), "utf8")); } catch { return null; } };
const promptText = (p) => (p?.input ?? []).map((i) => i?.text ?? "").join(" ");

// "[subagents]": parent spawns two children (subAgentActivity started, as captured in codexMultiAgentWire.json), each child
// runs one turn (commentary + command + final message), then completed activity + a wait call carrying the results.
async function subagentTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd();
  const done = (it, t = T) => notify("item/completed", { ...t, item: it, completedAtMs: Date.now() });
  const say = async (t, id, phase, body) => { notify("item/started", { ...t, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    for (const w of body.match(/\S+\s*/g) ?? []) { notify("item/agentMessage/delta", { ...t, itemId: id, delta: w }); await sleep(8); }
    done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }, t); };
  await sleep(300);
  done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  await say(T, `c-${turn.id}`, "commentary", "I'll send two scouts: one counts the colony, one checks the feeding log.");
  const kids = [["scout-north", "Counted 14 penguins on the north ridge."], ["scout-south", "The feeding log has no gaps this week."]]
    .map(([name, result]) => ({ id: `fixture-child-${process.pid}-${++seq}`, name, result }));
  for (const k of kids) { cwds.set(k.id, cwd);
    notify("thread/status/changed", { threadId: k.id, status: { type: "idle" } });
    done({ type: "subAgentActivity", id: `call-${k.id}`, kind: "started", agentThreadId: k.id, agentPath: `/root/${k.name}` });
    await sleep(400); }
  for (const k of kids) {
    const ct = { id: `fixture-turn-${process.pid}-${++seq}`, items: [], itemsView: "notLoaded", status: "inProgress", error: null, startedAt: nowS(), completedAt: null, durationMs: null };
    const C = { threadId: k.id, turnId: ct.id };
    notify("thread/status/changed", { threadId: k.id, status: { type: "active", activeFlags: [] } });
    notify("turn/started", { threadId: k.id, turn: ct }); await sleep(600);
    await say(C, `cc-${ct.id}`, "commentary", `Checking the ${k.name.replace("scout-", "")} side.`);
    notify("item/started", { ...C, item: { type: "commandExecution", id: `cx-${ct.id}`, pluginId: null, scriptPath: null, command: "/bin/zsh -lc 'ls -1'", cwd, processId: "4243", source: "unifiedExecStartup",
      status: "inProgress", commandActions: [{ type: "unknown", command: "ls -1" }], aggregatedOutput: null, exitCode: null, durationMs: null }, startedAtMs: Date.now() });
    await sleep(900);
    done({ type: "commandExecution", id: `cx-${ct.id}`, pluginId: null, scriptPath: null, command: "/bin/zsh -lc 'ls -1'", cwd, processId: "4243", source: "unifiedExecStartup",
      status: "completed", commandActions: [{ type: "unknown", command: "ls -1" }], aggregatedOutput: "README.md\n", exitCode: 0, durationMs: 12 }, C);
    if (/\[childapprove\]/i.test(text) && k === kids[0]) { const id = `capprove-${ct.id}`, item = `cxa-${ct.id}`, cmd = "colony-board publish --north"; // batch-71b81121224c #28516
      notify("thread/status/changed", { threadId: k.id, status: { type: "active", activeFlags: ["waitingOnApproval"] } }); notify("item/started", { ...C, item: cmdItem(item, cmd, cwd, "inProgress"), startedAtMs: Date.now() });
      const ok = new Promise((r) => questionWaiters.set(id, r)); send({ jsonrpc: "2.0", id, method: "item/commandExecution/requestApproval", params: { kind: "command", ...C, itemId: item, startedAtMs: Date.now(), environmentId: "local", command: cmd, cwd, reason: "Publish the north ridge count", commandActions: [{ type: "unknown", command: cmd }] } });
      const res = await ok; notify("item/completed", { ...C, item: cmdItem(item, cmd, cwd, /decline|denied|cancel|abort/i.test(JSON.stringify(res ?? "")) ? "declined" : "completed", "ok\n"), completedAtMs: Date.now() }); notify("thread/status/changed", { threadId: k.id, status: { type: "active", activeFlags: [] } }); }
    await say(C, `cf-${ct.id}`, "final_answer", k.result);
    notify("thread/status/changed", { threadId: k.id, status: { type: "idle" } });
    notify("turn/completed", { threadId: k.id, turn: { ...ct, itemsView: "summary", status: "completed", completedAt: nowS(), durationMs: 1800 } });
    done({ type: "subAgentActivity", id: `done-${k.id}`, kind: "completed", agentThreadId: k.id, agentPath: `/root/${k.name}` });
    await sleep(300); }
  notify("item/started", { ...T, item: { type: "collabAgentToolCall", id: `wait-${turn.id}`, tool: "wait", status: "inProgress", senderThreadId: threadId, receiverThreadIds: kids.map((k) => k.id), prompt: null, model: null, reasoningEffort: null, agentsStates: {} }, startedAtMs: Date.now() });
  done({ type: "collabAgentToolCall", id: `wait-${turn.id}`, tool: "wait", status: "completed", senderThreadId: threadId, receiverThreadIds: kids.map((k) => k.id), prompt: null, model: null, reasoningEffort: null,
    agentsStates: Object.fromEntries(kids.map((k) => [k.id, { status: "completed", message: k.result }])) });
  await say(T, `f-${turn.id}`, "final_answer", "Both scouts reported back: 14 penguins on the north ridge and no gaps in the feeding log.\n\nThe working tree had no other changes.");
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 6, completedAt: nowS(), durationMs: 6100 } });
}

// "[live]": reasoning + commentary + a long shell command left inProgress; the turn never completes (live work log row).
async function liveTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd();
  await sleep(300);
  notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  notify("item/started", { ...T, item: { type: "agentMessage", id: `c-${turn.id}`, text: "", phase: "commentary", memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
  const body = "I'll rebuild the roster index; this takes a while on the full colony history.";
  notify("item/completed", { ...T, item: { type: "agentMessage", id: `c-${turn.id}`, text: body, phase: "commentary", memoryCitation: null, delivery: null, questions: null }, completedAtMs: Date.now() });
  const cmd = "node scripts/rebuild-roster-index.mjs --colony penguin-lab --include-archived-sightings --verify-feeding-log --since 2019-01-01";
  notify("item/started", { ...T, item: { type: "commandExecution", id: `exec-${turn.id}`, pluginId: null, scriptPath: null, command: `/bin/zsh -lc '${cmd}'`, cwd, processId: "4244",
    source: "unifiedExecStartup", status: "inProgress", commandActions: [{ type: "unknown", command: cmd }], aggregatedOutput: null, exitCode: null, durationMs: null }, startedAtMs: Date.now() });
}

// batch-39c8341dbcef "[delegate]": the parent calls Lecturn's own MCP delegate_task (async) so the server spawns an app_owned
// child (effort high + Fast tier) whose task carries "[hang]" (child run stays running); the parent turn then settles.
async function mcpCall(threadId, method, params, sid) {
  const cfg = mcps.get(threadId); if (!cfg) throw new Error("no lecturn mcp server for thread");
  const res = await fetch(cfg.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...cfg.headers, ...(sid ? { "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" } : {}) },
    body: JSON.stringify(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", id: ++seq, method, params }) });
  const body = await res.text(); note(`mcp ${method} ${res.status} sid=${res.headers.get("mcp-session-id") ? "yes" : "no"} ${res.headers.get("content-type")} ${body.slice(0, 300).replace(/\s+/g, " ")}`); const json = /^\s*\{/.test(body) ? body : (body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).pop() ?? "null");
  return { sid: res.headers.get("mcp-session-id") ?? sid, status: res.status, msg: (() => { try { return JSON.parse(json || "null"); } catch { return null; } })() };
}
async function delegateTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id };
  const done = (it) => notify("item/completed", { ...T, item: it, completedAtMs: Date.now() });
  const say = async (id, phase, body) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    for (const w of body.match(/\S+\s*/g) ?? []) { notify("item/agentMessage/delta", { ...T, itemId: id, delta: w }); await sleep(8); }
    done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }); };
  await sleep(300);
  done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  await say(`c-${turn.id}`, "commentary", "I'll hand the long roster audit to a Lecturn child agent and keep going.");
  const args = { task: "[hang] Audit the north ridge roster against every archived sighting since 2019 and list discrepancies.",
    title: "North ridge roster audit against every archived sighting since 2019", role: "research", mode: "async", clientRequestId: `fixture-delegate-${turn.id}`,
    target: { providerInstanceId: "codex", model: "gpt-6-astra", options: { reasoningEffort: "high", serviceTier: "fast" } } };
  const call = { type: "mcpToolCall", id: `mcp-${turn.id}`, server: "lecturn", tool: "delegate_task", status: "inProgress", arguments: args, result: null, error: null, durationMs: null };
  notify("item/started", { ...T, item: call, startedAtMs: Date.now() });
  let outcome;
  try {
    const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } });
    await mcpCall(threadId, "notifications/initialized", undefined, init.sid);
    const r = await mcpCall(threadId, "tools/call", { name: "delegate_task", arguments: args }, init.sid);
    outcome = r.msg?.result ?? { error: r.msg?.error ?? r.status }; note(`delegate_task -> ${JSON.stringify(outcome).slice(0, 600)}`);
  } catch (e) { outcome = { error: String(e) }; note(`delegate_task failed ${e}`); }
  done({ ...call, status: outcome?.error || outcome?.isError ? "failed" : "completed", result: outcome?.error ? null : { content: outcome?.content ?? [], structuredContent: outcome?.structuredContent ?? null }, error: outcome?.error ? { message: String(JSON.stringify(outcome.error)).slice(0, 300) } : null, durationMs: 40 });
  await say(`f-${turn.id}`, "final_answer", "The roster audit is running as a Lecturn child agent; I'll pick up its findings when it finishes.");
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 3, completedAt: nowS(), durationMs: 3100 } });
}

// batch-39c8341dbcef "[list]": a final answer with wide ordered-list markers (9..12 and 100..103) for #16523.
const LIST_ANSWER = "Colony checklist, continued from the morning shift:\n\n9. Weigh Pip\n10. Weigh Waddles\n11. Weigh Frost\n12. Log the weights in the README\n\nArchive entries to re-check:\n\n100. North ridge sighting, January\n101. South ridge sighting, February\n102. Feeding log gap, March\n103. Feeding log gap, April\n\nThe working tree had no other changes.";

// batch-f4a8838e1854 "[code]": a final answer whose inline code span wraps across lines in the chat lane (#12038).
const CODE_ANSWER = "Re-run the archive check with `git log --all --format='%h %ad %s' --date=short -- colony/north-ridge-sightings.md feeding/feeding-log-archive.md sightings/south-ridge-2019.md` before the morning shift.\n\nThe working tree had no other changes.";

// batch-a6e4022a13a0 "[image]": a final answer with a linked image (#17728, link hover underline) and a standalone image (#17951 media preview).
// The fixture writes colony-map.png into the project root before sending this prompt.
const IMAGE_ANSWER = "The colony map is linked here: [![Colony map thumbnail](colony-map.png)](https://example.invalid/colony-map)\n\n![Colony map](colony-map.png)\n\nThe map was redrawn before the morning shift.";

// batch-928a08ef6806 "[fail]": commentary, then the turn fails with a provider error (thread error banner, #17094).
async function failTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id };
  await sleep(300);
  notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  const body = "I'll fetch the feeding log from the colony server first.";
  notify("item/started", { ...T, item: { type: "agentMessage", id: `c-${turn.id}`, text: "", phase: "commentary", memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
  notify("item/completed", { ...T, item: { type: "agentMessage", id: `c-${turn.id}`, text: body, phase: "commentary", memoryCitation: null, delivery: null, questions: null }, completedAtMs: Date.now() });
  await sleep(400);
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "failed",
    error: { message: "Fixture colony server is unreachable (synthetic stub error): the feeding log request to the north ridge relay timed out after 30 seconds. Retry once the relay is back online.", codexErrorInfo: null, additionalDetails: null }, startedAt: nowS() - 1, completedAt: nowS(), durationMs: 900 } });
}


// batch-edfe1d5f4165 "[html]": the parent calls Lecturn's MCP html_render with a small synthetic page (a heading, a table and an
// inline SVG image as a data: URL), then a short final answer (#17561 full screen, #20036 image viewer, #19654 skeleton).
// batch-59d1eb6ddf37: a full-bleed page background (#14365a) so the full-screen dialog's gap to the frame edge (#20281) is visible.
const HTML_PAGE = '<!doctype html><html style="background:#14365a"><body style="margin:0;padding:16px;box-sizing:border-box;background:#14365a;color:#e2e8f0;font-family:var(--font-sans)"><h2 style="margin:0 0 8px">Colony census</h2>' +
  '<p style="margin:0 0 12px;color:#b6c6d8">Synthetic fixture page: penguins counted per ridge this week.</p>' +
  '<div style="display:flex;gap:16px;align-items:flex-start"><img alt="Colony map" width="220" height="140" src="data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="140"><rect width="220" height="140" rx="10" fill="#1e3a5f"/><circle cx="60" cy="60" r="26" fill="#f5c542"/><circle cx="150" cy="85" r="34" fill="#7dd3fc"/><text x="12" y="128" font-size="13" fill="#e2e8f0">North ridge / South ridge</text></svg>') +
  '"><table style="border-collapse:collapse;font-size:13px"><tr><th style="text-align:left;padding:4px 12px 4px 0">Ridge</th><th style="text-align:right;padding:4px 0">Penguins</th></tr>' +
  '<tr><td style="padding:4px 12px 4px 0">North</td><td style="text-align:right">14</td></tr><tr><td style="padding:4px 12px 4px 0">South</td><td style="text-align:right">9</td></tr>' +
  '<tr><td style="padding:4px 12px 4px 0">East</td><td style="text-align:right">11</td></tr></table></div></body></html>';
// batch-6141aa6ba376: HTML_PAGE no longer uses 100vh (upstream #22131 rejects vh units at publish; the html element carries the
// full-bleed background instead). "[tallhtml]": a page about 560 px tall published with height 240 (#22131 fits the frame to the page).
const TALL_PAGE = '<!doctype html><html style="background:#14365a"><body style="margin:0;padding:16px;box-sizing:border-box;background:#14365a;color:#e2e8f0;font-family:var(--font-sans)"><h2 style="margin:0 0 8px">Full colony census</h2>' +
  '<table style="border-collapse:collapse;font-size:13px;width:100%">' + ["North","South","East","West","Ridge A","Ridge B","Ridge C","Ridge D","Shore 1","Shore 2","Shore 3","Shore 4","Cliff","Bay","Last row: Lagoon"].map((r, i) =>
  `<tr><td style="padding:6px 12px 6px 0;border-bottom:1px solid #2b4c70">${r}</td><td style="text-align:right;border-bottom:1px solid #2b4c70">${(i * 7 + 5) % 23 + 3}</td></tr>`).join("") + '</table></body></html>';
async function htmlTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id };
  const done = (it) => notify("item/completed", { ...T, item: it, completedAtMs: Date.now() });
  const say = async (id, phase, body) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }); };
  await sleep(300);
  done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  await say(`c-${turn.id}`, "commentary", "I'll draw the census as a page.");
  const tallPage = /\[tallhtml\]/i.test(text); const args = { html: tallPage ? TALL_PAGE : HTML_PAGE, title: tallPage ? "Full colony census" : "Colony census", height: 240 };
  const call = { type: "mcpToolCall", id: `mcp-${turn.id}`, server: "lecturn", tool: "html_render", status: "inProgress", arguments: args, result: null, error: null, durationMs: null };
  notify("item/started", { ...T, item: call, startedAtMs: Date.now() });
  let outcome;
  try {
    const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } });
    await mcpCall(threadId, "notifications/initialized", undefined, init.sid);
    const r = await mcpCall(threadId, "tools/call", { name: "html_render", arguments: args }, init.sid);
    outcome = r.msg?.result ?? { error: r.msg?.error ?? r.status }; note(`html_render -> ${JSON.stringify(outcome).slice(0, 600)}`);
  } catch (e) { outcome = { error: String(e) }; note(`html_render failed ${e}`); }
  done({ ...call, status: outcome?.error || outcome?.isError ? "failed" : "completed", result: outcome?.error ? null : { content: outcome?.content ?? [], structuredContent: outcome?.structuredContent ?? null }, error: outcome?.error ? { message: String(outcome.error?.message ?? outcome.error) } : null, durationMs: 40 });
  await say(`f-${turn.id}`, "final_answer", tallPage ? "The full census is listed above." : "North ridge still has the most penguins.");
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 2, completedAt: nowS(), durationMs: 2100 } });
}

// batch-59d1eb6ddf37 "[mcpapp]": a completed mcpToolCall from a synthetic third-party MCP server ("penguin-board") whose tool carries an
// MCP App (ui:// resource). The server reads it back through mcpServer/resource/read (answered below with APP_HTML). The app asks for
// full screen right after ui/initialize (no tap; it focuses its own button first) and again from its "Open full screen" button, and
// prints each answer, so a screenshot shows whether the host granted the load-time request (#18548).
const APP_URI = "ui://penguin-board/census";
const APP_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:14px/1.45 system-ui,-apple-system,sans-serif;background:#0b1f33;color:#e2e8f0}
.wrap{padding:18px 20px}h2{margin:0 0 4px;font-size:18px}p{margin:0 0 10px;color:#94a3b8}
.row{display:flex;gap:10px;align-items:center;margin:8px 0}.pill{padding:3px 10px;border-radius:999px;background:#1e3a5f;font-weight:600}
button{font:inherit;padding:6px 14px;border-radius:8px;border:1px solid #38bdf8;background:#0ea5e9;color:#04121f;font-weight:600;cursor:pointer}
table{border-collapse:collapse;margin-top:8px}td,th{padding:3px 14px 3px 0;text-align:left}</style></head><body><div class="wrap">
<h2>Penguin census board</h2><p>Synthetic MCP App (fixture). It asks for full screen on load, without a tap.</p>
<div class="row">Load request: <span class="pill" id="load">pending</span></div>
<div class="row">Tap request: <span class="pill" id="tap">not tapped</span></div>
<div class="row">Display mode: <span class="pill" id="mode">inline</span></div>
<div class="row"><button id="fs">Open full screen</button></div>
<table><tr><th>Ridge</th><th>Penguins</th></tr><tr><td>North</td><td>14</td></tr><tr><td>South</td><td>9</td></tr><tr><td>East</td><td>11</td></tr></table>
</div><script>
let nextId=0;const pending=new Map();
const request=(method,params)=>new Promise((resolve)=>{nextId+=1;pending.set(nextId,resolve);parent.postMessage({jsonrpc:"2.0",id:nextId,method,params},"*");});
const show=(id,v)=>{document.getElementById(id).textContent=v;};
const ask=async(src)=>{const a=await request("ui/request-display-mode",{mode:"fullscreen"});show(src,a&&a.mode==="fullscreen"?"granted (fullscreen)":"refused ("+(a&&a.mode)+")");if(a&&a.mode)show("mode",a.mode);};
const btn=document.getElementById("fs");btn.onclick=()=>ask("tap");
addEventListener("message",({data})=>{if(data&&pending.has(data.id)){pending.get(data.id)(data.result);pending.delete(data.id);return;}
  if(data&&data.method==="ui/notifications/host-context-changed"&&data.params&&data.params.displayMode)show("mode",data.params.displayMode);});
request("ui/initialize",{protocolVersion:"2026-01-26",appCapabilities:{}}).then(()=>{parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized",params:{}},"*");btn.focus();ask("load");});
</script></body></html>`;
async function mcpAppTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id };
  const done = (it) => notify("item/completed", { ...T, item: it, completedAtMs: Date.now() });
  const say = (id, phase, body) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }); };
  await sleep(300);
  done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  say(`c-${turn.id}`, "commentary", "I'll open the census board app.");
  const call = { type: "mcpToolCall", id: `mcpapp-${turn.id}`, server: "penguin-board", tool: "show_census", status: "inProgress", arguments: { colony: "penguin-lab" },
    mcpAppResourceUri: APP_URI, result: null, error: null, durationMs: null };
  notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); await sleep(300);
  done({ ...call, status: "completed", result: { content: [{ type: "text", text: "Census board ready: 34 penguins." }], structuredContent: { total: 34 } }, durationMs: 30 });
  await sleep(1200);
  say(`f-${turn.id}`, "final_answer", "The census board is open above.");
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 2, completedAt: nowS(), durationMs: 2100 } });
}

// batch-92b63e100b46: "[quick]" (a short completed turn with a markdown answer; many turns -> "Load earlier turns", minimap previews),
// "[math]" (LaTeX in the final answer, #18735), "[paths]" (file links inside and outside the workspace, #21497) and "[mermaidstream]" (a final answer that streams a complete mermaid block and then
// keeps streaming forever, so the turn stays inProgress, #18308).
async function quickTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id };
  const done = (it) => notify("item/completed", { ...T, item: it, completedAtMs: Date.now() });
  const say = async (id, phase, body, complete = true) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    for (const w of body.match(/\S+\s*|\n+/g) ?? []) { notify("item/agentMessage/delta", { ...T, itemId: id, delta: w }); await sleep(6); }
    if (complete) done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }); };
  await sleep(/\[late\]/i.test(text) ? 9000 : 200); // batch-e41a7c9d3b60: [late] ends after the scene has left the thread
  done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  const n = (text.match(/#(\d+)/) ?? [])[1] ?? "1";
  if (/\[mermaidstream\]/i.test(text)) {
    await say(`f-${turn.id}`, "final_answer", "Here is the colony feeding flow:\n\n```mermaid\nflowchart LR\n  A[Fish delivery] --> B{Fresh?}\n  B -- yes --> C[Feed Pip and Waddles]\n  B -- no --> D[Return to supplier]\n```\n\nNow I am checking the feeding log for gaps.\n\n", false);
    // The server's paragraph streaming forwards at most one update per 400 ms, so two late whitespace deltas carry the full
    // text (the mermaid block and the paragraph after it) while the message stays streaming.
    for (let i = 0; i < 2; i++) { await sleep(700); notify("item/agentMessage/delta", { ...T, itemId: `f-${turn.id}`, delta: " " }); }
    return; }
  const cwd = cwds.get(threadId) ?? process.cwd();
  const final = /\[armix\]/i.test(text) ? ARMIX // batch-71b81121224c #26095
    : /\[rtl\]/i.test(text)
    ? "## \u0645\u0644\u062e\u0635 \u0627\u0644\u0645\u0633\u062a\u0639\u0645\u0631\u0629\n\n\u0633\u062c\u0644\u0646\u0627 \u0623\u0631\u0628\u0639\u0629 \u0639\u0634\u0631 \u0628\u0637\u0631\u064a\u0642\u064b\u0627 \u0641\u064a \u0627\u0644\u062a\u0644 \u0627\u0644\u0634\u0645\u0627\u0644\u064a \u0647\u0630\u0627 \u0627\u0644\u0623\u0633\u0628\u0648\u0639.\n\n- \u0628\u064a\u0628 \u0641\u064a \u0627\u0644\u0639\u0634\n- \u0648\u0627\u062f\u0644\u0632 \u0639\u0644\u0649 \u0627\u0644\u0634\u0627\u0637\u0626\n\n\u05d4\u05e8\u05e9\u05d9\u05de\u05d4 \u05e2\u05d5\u05d3\u05db\u05e0\u05d4 \u05d4\u05d9\u05d5\u05dd \u05d1\u05d1\u05d5\u05e7\u05e8 \u05d5\u05e0\u05e9\u05de\u05e8\u05d4 \u05d1\u05e7\u05d5\u05d1\u05e5 README.\n\nThe left-to-right paragraph stays on the left."
    : /\[insight\]/i.test(text) // batch-e41a7c9d3b60: #22239 insight callout, #27781 labels in table cells, #23573 short list
    ? `The count is done.\n\n\`★ Insight ${'─'.repeat(37)}\`\n- Pip nests on the **leeward** slope, so dawn counts miss the nest.\n- The south shore count started late.\n\`${'─'.repeat(49)}\`\n\n| Ridge | Source |\n|---|---|\n| North | [**North ridge roster** with every banded penguin and its observer](README.md) |\n| South | [\`south-shore\` census notes](README.md) |\n\n1. Weigh Pip\n2. Weigh Waddles\n\nThe insight is listed.`
    : /\[mixb\]/i.test(text) // batch-b2da7f18a0a5: #29511 percent in math, #35932 callout copy, #32108 px sizes, #35914 spaced image path
    ? "The share is $0.4 = 40%$ of the colony.\n\n> [!WARNING]\n> Pack ice closes the south shore after noon.\n\n<img src=\"assets/colony-badge.svg\" width=\"48px\" height=\"48px\" alt=\"Badge at 48 px\">\n\n![Ridge badge](<assets/ridge badge.svg>)\n\nThe mixed notes are listed."
    : /\[quote\]/i.test(text)
    ? "The field team wrote:\n\n> Pip and Waddles were seen near the north ridge at dawn. Frost stayed with the nest through the storm.\n\nThe roster matches that note."
    : /\[chips89\]/i.test(text) // batch-89fa7d6c44cf: #32403 inline code file chips, #27993 chip tooltips, #25694 bold
    ? "The leak is in `allocator.cc:217`, the roster is `README.md:3` and the notes are in `notes/sightings.md`.\n\n**Census total:** 42 penguins, with a **strong** north ridge.\n\nThe chip answer is listed."
    : /\[threadlink\]/i.test(text)
    ? `Related work: [the roster thread](lecturn-thread://v1/${(text.match(/id=(\S+)/) ?? [])[1] ?? "quiet-burrow"}) and [the burrow notes](lecturn-thread://v1/quiet-burrow).\n\nA gone one: [an old thread](lecturn-thread://v1/no-such-thread).\n\nThe thread links are listed.`
    : /\[imgline\]/i.test(text)
    ? "**Colony mark**\n![Colony mark](assets/penguin-mark.png)\n**Colony badge**\n![Colony badge](assets/colony-badge.svg)\n\nThe labels sit with their images."
    : /\[blankcode\]/i.test(text)
    ? "Steps:\n\n1. Count the north ridge:\n\n   ```sh\n   ridge=north\n\n   census --ridge \"$ridge\"\n   ```\n\n> Field note:\n>\n> ```text\n> Pip at dawn\n>\n> Frost at dusk\n> ```\n\n````md\n# Roster\n\n```\nPip\n\nWaddles\n```\n````\n\nThe blank-line blocks are listed."
    : /\[longcode\]/i.test(text)
    ? "The census query:\n\n```sql\nselect ridge, count(*) as penguins from sightings where observed_at >= date('2026-01-01') and observed_at < date('2026-12-31') and banded = 1 and juvenile = 0 and ridge in ('north', 'south', 'east', 'west', 'shore', 'plateau') group by ridge having count(*) > 3 order by penguins desc, ridge asc limit 500 -- final census end marker\n```\n\nWide census table:\n\n| Ridge | Penguins | Banded | Juveniles | Observer | First sighting | Last sighting | Weather | Ice state | Nest count | Feeding site | Notes |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n| north-ridge-upper-slope-station | 14 | 9 | 5 | observer-pip-long-handle | 2026-01-04T06:00:00Z | 2026-10-21T06:00:00Z | overcast-with-light-snow | fast-ice-stable-all-season | 31-active-nests | north-ridge-krill-drop-point | final census table end marker |\n\nThe query ran clean."
    : /\[paths\]/i.test(text)
    ? `Updated [roster.md](${path.join(cwd, "docs/colony/north-ridge/roster.md")}:3) and compared it with [hosts](/etc/hosts).\n\nThe working tree had no other changes.`
    : /\[table\]/i.test(text)
    ? "Ridge survey summary:\n\n| Ridge | Count | Observer | Notes from the field team |\n|---|---|---|---|\n| North ridge | 14 | Pip | Most nests sit on the leeward slope; two juveniles were banded and the weather station logged steady winds all week long |\n| South shore | 9 | Pebble | Pack ice reached the shore on Tuesday, so the morning count started late and the afternoon count was skipped entirely |\n| East cliff | 11 | Frost | Three new nests appeared below the overhang, close to last season's site, and the colony looked calm during every visit |\n\nRe-run the export with this command:\n\n```sh\nnode scripts/export-census.mjs --ridges north-ridge,south-shore,east-cliff --format csv --out exports/census-north-south-east-weekly-summary.csv\n```\n\nThe table lists every ridge."
    : /\[math\]/i.test(text)
    ? "The colony grows by $N_{t+1} = N_t (1 + r)$ each season, with $r = 0.04$.\n\nOver $n$ seasons:\n\n$$\nN_n = N_0 (1 + r)^n = 120 \\cdot 1.04^{n}\n$$\n\nThe working tree had no other changes."
    : `Logged **sighting ${n}** in \`notes/sightings.md\` and _cross-checked_ the [roster](README.md).`;
  await say(`f-${turn.id}`, "final_answer", final);
  notify("thread/tokenUsage/updated", { ...T, tokenUsage: { total: { totalTokens: 21865, inputTokens: 21736, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 },
    last: { totalTokens: 21865, inputTokens: 21736, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 1, completedAt: nowS(), durationMs: 900 } });
}

// batch-72e605b6eb4d "[steerable]": work, then the turn waits for a `turn/steer`; the steer's text is echoed as a userMessage item, then more work and a final
// answer complete the turn (#22783 fold split). "[approve]" also waits: a decline response marks the command declined, a steer finishes the turn (#21503 redirect).
const steerWaiters = new Map(); const approvals = new Map();
const waitSteer = (threadId) => new Promise((res) => steerWaiters.set(threadId, res));
const cmdItem = (id, cmd, cwd, status, out) => ({ type: "commandExecution", id, pluginId: null, scriptPath: null, command: cmd, cwd, processId: null, source: "agent", status,
  commandActions: [{ type: "unknown", command: cmd }], aggregatedOutput: out ?? null, exitCode: status === "completed" ? 0 : null, durationMs: status === "completed" ? 120 : null });
async function workRun(T, cwd, id, lines) { for (const [i, c] of lines.entries()) { const eid = `${id}-${i}`;
    notify("item/started", { ...T, item: cmdItem(eid, c, cwd, "inProgress"), startedAtMs: Date.now() }); await sleep(120);
    notify("item/completed", { ...T, item: cmdItem(eid, c, cwd, "completed", "ok\n"), completedAtMs: Date.now() }); await sleep(60); } }
async function sayMsg(T, id, phase, body) { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
  notify("item/agentMessage/delta", { ...T, itemId: id, delta: body }); await sleep(80);
  notify("item/completed", { ...T, item: { type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }, completedAtMs: Date.now() }); }
const finishTurn = (threadId, turn) => { notify("thread/tokenUsage/updated", { threadId, turnId: turn.id, tokenUsage: { total: { totalTokens: 21865, inputTokens: 21736, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 },
    last: { totalTokens: 21865, inputTokens: 21736, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 42, completedAt: nowS(), durationMs: 42000 } }); };
const steerUserItem = (T, turn, n, text) => notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}-s${n}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
async function steerableTurn(threadId, turn, text) { const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd();
  await sleep(200); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  await sayMsg(T, `c1-${turn.id}`, "commentary", "Reading the north ridge roster first.");
  await workRun(T, cwd, `w1-${turn.id}`, ["cat docs/colony/north-ridge/roster.md", "cat docs/colony/north-ridge/feeding.md"]);
  const steer = await waitSteer(threadId); steerUserItem(T, turn, 1, steer);
  await sayMsg(T, `c2-${turn.id}`, "commentary", "Adding the south shore roster as you asked.");
  await workRun(T, cwd, `w2-${turn.id}`, ["cat docs/colony/south-shore/roster.md", "grep -c '^- ' docs/colony/south-shore/roster.md"]);
  await sayMsg(T, `f-${turn.id}`, "final_answer", "Both rosters are merged: four penguins across the two sites.");
  finishTurn(threadId, turn); }

// batch-69a4cedb8202 "[approve]": commentary, then a command that asks for approval; the request is never answered by the stub, so the
// composer shows the pending approval (Decline / Approve / "..." menu, #22566) until the user responds.
async function approveTurn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd();
  await sleep(300);
  notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  const body = "I need to update the roster file, which needs your approval.";
  notify("item/started", { ...T, item: { type: "agentMessage", id: `c-${turn.id}`, text: "", phase: "commentary", memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
  notify("item/agentMessage/delta", { ...T, itemId: `c-${turn.id}`, delta: body }); await sleep(100);
  notify("item/completed", { ...T, item: { type: "agentMessage", id: `c-${turn.id}`, text: body, phase: "commentary", memoryCitation: null, delivery: null, questions: null }, completedAtMs: Date.now() });
  const cmd = "/bin/zsh -lc \"printf 'Pip, Waddles, Frost' > roster.txt\"", itemId = `exec-${turn.id}`;
  notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: ["waitingOnApproval"] } });
  notify("item/started", { ...T, item: { type: "commandExecution", id: itemId, pluginId: null, scriptPath: null, command: cmd, cwd, processId: null, source: "agent", status: "inProgress",
    commandActions: [{ type: "unknown", command: "printf 'Pip, Waddles, Frost' > roster.txt" }], aggregatedOutput: null, exitCode: null, durationMs: null }, startedAtMs: Date.now() });
  send({ jsonrpc: "2.0", id: `approve-${turn.id}`, method: "item/commandExecution/requestApproval", params: { kind: "command", ...T, itemId, startedAtMs: Date.now(), environmentId: "local",
    command: cmd, cwd, reason: "Write the colony roster to roster.txt", commandActions: [{ type: "unknown", command: "printf 'Pip, Waddles, Frost' > roster.txt" }] } });
  approvals.set(`approve-${turn.id}`, { T, itemId, cmd, cwd });
  // batch-72e605b6eb4d "[approve2]": a second command approval queued behind the first; the fixture marks it as an app tool approval in the stored request.
  if (/\[approve2\]/i.test(text)) { await sleep(400); const cmd2 = "colony-board publish --census", item2 = `exec2-${turn.id}`; notify("item/started", { ...T, item: cmdItem(item2, cmd2, cwd, "inProgress"), startedAtMs: Date.now() });
    send({ jsonrpc: "2.0", id: `approve2-${turn.id}`, method: "item/commandExecution/requestApproval", params: { kind: "command", ...T, itemId: item2, startedAtMs: Date.now(), environmentId: "local", command: cmd2, cwd, reason: "Publish the census to the colony board", commandActions: [{ type: "unknown", command: cmd2 }] } }); approvals.set(`approve2-${turn.id}`, { T, itemId: item2, cmd: cmd2, cwd }); }
  const steer = await waitSteer(threadId); steerUserItem(T, turn, 1, steer);
  notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
  await sayMsg(T, `f-${turn.id}`, "final_answer", "Understood, I will not write that file. The roster stays in the README instead.");
  finishTurn(threadId, turn);
}


// batch-40d7022477de: "[limit]": commentary, then the turn fails with usageLimitExceeded (recovery banner, #23803). "[manyimages]": a finished MCP
// call with 11 image blocks, past the 8 image preview limit (#23595). "[plan]": a plan left in progress (tasks panel, #13472). "[longstream]": about 15 s
// of streamed answer for the React depth watch (#23117, #23124).
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
// batch-199d79fee746: "[codeblocks]" (code in several languages, #23178), "[outsideimg]" (absolute link to a PNG outside the workspace, #24627), "[tallanswer]" (very tall rows, #24622), "[htmlshot]" (html_render plus html_preview in light and dark of a page using prefers-color-scheme, PNGs saved under <home>/htmlshots, #24521). thread/compact/start: a contextCompaction item for 7 s (#24334).
const CODEBLOCKS = "The census tools:\n\n```ts\nexport interface Penguin { readonly name: string; band?: number }\nconst roster: Penguin[] = [{ name: \"Pip\", band: 12 }];\nexport async function count(ridge: string): Promise<number> {\n  // Only banded adults count.\n  return roster.filter((p) => p.band !== undefined && ridge.length > 0).length;\n}\n```\n\n```python\nfrom dataclasses import dataclass\n\n@dataclass\nclass Sighting:\n    ridge: str\n    count: int = 0\n\ndef total(rows: list[Sighting]) -> int:\n    \"\"\"Sum every ridge.\"\"\"\n    return sum(r.count for r in rows if r.count > 0)\n```\n\n```rust\nfn main() {\n    let ridges = vec![\"north\", \"south\"];\n    for (i, r) in ridges.iter().enumerate() {\n        println!(\"{i}: {r}\");\n    }\n}\n```\n\n```json\n{ \"ridge\": \"north\", \"penguins\": 14, \"banded\": true, \"notes\": null }\n```\n\n```bash\n#!/bin/sh\nfor f in notes/*.md; do\n  grep -c \"Pip\" \"$f\" || echo \"none in $f\"\ndone\n```\n\n```diff\n--- a/README.md\n+++ b/README.md\n@@ -1,2 +1,3 @@\n # Penguin Lab\n-Synthetic fixture repo.\n+Synthetic fixture repo with a roster.\n+Roster: Pip, Waddles, Frost.\n```\n\nThe census tools are listed.";
const TALLSECTION = (n) => `## Section ${n}\n\n` + "The north ridge survey continued through the storm, and each nest was logged with its band number, its slope, and the observer on duty that morning. ".repeat(6) + `\n\n\`\`\`text\n${Array.from({ length: 24 }, (_, i) => `row ${n}.${i}: nest ${i * 3}, slope leeward`).join("\n")}\n\`\`\`\n\n`;
const SHOT_PAGE = '<!doctype html><html><head><style>:root{color-scheme:light dark}html,body{margin:0}body{padding:16px;font-family:sans-serif}@media (prefers-color-scheme: light){html,body{background:#f8fafc;color:#0f172a}.tag::after{content:"light scheme"}}@media (prefers-color-scheme: dark){html,body{background:#0b1626;color:#e2e8f0}.tag::after{content:"dark scheme"}}</style></head><body><h2 style="margin:0 0 8px">Colony census</h2><p class="tag" style="margin:0">Page follows prefers-color-scheme: </p></body></html>';
// batch-3347621ffa18 "[asm]": a final answer with asm and s code fences (#27899 assembly highlighting).
const ASMBLOCKS = "The census counter in assembly:\n\n```asm\nsection .text\nglobal count_penguins\ncount_penguins:\n    xor eax, eax        ; total = 0\n.loop:\n    cmp byte [rdi], 0\n    je .done\n    add eax, 1\n    inc rdi\n    jmp .loop\n.done:\n    ret\n```\n\nThe ARM version:\n\n```s\n    .globl _count\n_count:\n    mov x1, #0\n1:  ldrb w2, [x0], #1\n    cbz w2, 2f\n    add x1, x1, #1\n    b 1b\n2:  mov x0, x1\n    ret\n```\n\nAssembly census done.";
async function batch199Turn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id }; const done = (it) => notify("item/completed", { ...T, item: it, completedAtMs: Date.now() }); const cwd = cwds.get(threadId) ?? process.cwd();
  const say = async (id, phase, body) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }); };
  const finish = () => { notify("thread/status/changed", { threadId, status: { type: "idle" } }); notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 1, completedAt: nowS(), durationMs: 900 } }); };
  await sleep(200); done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  if (/\[codeblocks\]/i.test(text)) await say(`f-${turn.id}`, "final_answer", CODEBLOCKS);
  else if (/\[asm\]/i.test(text)) await say(`f-${turn.id}`, "final_answer", ASMBLOCKS); // batch-3347621ffa18: #27899 assembly highlighting
  else if (/\[outsideimg\]/i.test(text)) { const home = path.resolve(cwd, "../.."); await say(`f-${turn.id}`, "final_answer", `Compared [the outside mark](${path.join(home, "outside-workspace/penguin-outside.png")}) with [the workspace mark](${path.join(cwd, "assets/penguin-mark.png")}).\n\nBoth marks are linked.`); }
  else if (/\[tallanswer\]/i.test(text)) { const n = (text.match(/#(\d+)/) ?? [])[1] ?? "1"; await say(`f-${turn.id}`, "final_answer", Array.from({ length: 12 }, (_, i) => TALLSECTION(`${n}.${i}`)).join("") + `Tall answer ${n} ends here.`); }
  else if (/\[htmlshot\]/i.test(text)) { const home = path.resolve(cwd, "../.."); const dir = path.join(home, "htmlshots"); fs.mkdirSync(dir, { recursive: true });
    const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } }); await mcpCall(threadId, "notifications/initialized", undefined, init.sid);
    for (const appearance of ["light", "dark"]) { const r = await mcpCall(threadId, "tools/call", { name: "html_preview", arguments: { html: SHOT_PAGE, appearance } }, init.sid).catch((e) => ({ msg: { error: String(e) } })); const c = r.msg?.result?.content ?? []; const shot = r.msg?.result?.structuredContent?.screenshot?.data ?? c.find((x) => x.type === "image")?.data; note(`html_preview ${appearance} -> ${shot ? "image" : JSON.stringify(r.msg).slice(0, 400)}`); if (shot) fs.writeFileSync(path.join(dir, `${appearance}.png`), Buffer.from(shot, "base64")); }
    const args = { html: SHOT_PAGE, title: "Colony census scheme", height: 120 }; const call = { type: "mcpToolCall", id: `mcp-${turn.id}`, server: "lecturn", tool: "html_render", status: "inProgress", arguments: args, result: null, error: null, durationMs: null }; notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); const r = await mcpCall(threadId, "tools/call", { name: "html_render", arguments: args }, init.sid); const outcome = r.msg?.result ?? { error: r.msg?.error ?? r.status };
    done({ ...call, status: outcome?.error || outcome?.isError ? "failed" : "completed", result: outcome?.error ? null : { content: outcome?.content ?? [], structuredContent: outcome?.structuredContent ?? null }, error: outcome?.error ? { message: String(JSON.stringify(outcome.error)).slice(0, 300) } : null, durationMs: 40 });
    await say(`f-${turn.id}`, "final_answer", "The scheme page is rendered."); }
  finish(); }
async function compactTurn(threadId, turn) { const T = { threadId, turnId: turn.id }, id = `compact-${turn.id}`;
  await sleep(300); notify("item/started", { ...T, item: { type: "contextCompaction", id }, startedAtMs: Date.now() }); await sleep(7000);
  notify("item/completed", { ...T, item: { type: "contextCompaction", id }, completedAtMs: Date.now() });
  notify("thread/status/changed", { threadId, status: { type: "idle" } }); notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 8, completedAt: nowS(), durationMs: 7300 } }); }
async function batch40Turn(threadId, turn, text) {
  const T = { threadId, turnId: turn.id }; const done = (it) => notify("item/completed", { ...T, item: it, completedAtMs: Date.now() });
  const say = async (id, phase, body, ms = 6) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    for (const w of body.match(/\S+\s*|\n+/g) ?? []) { notify("item/agentMessage/delta", { ...T, itemId: id, delta: w }); await sleep(ms); }
    done({ type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }); };
  const finish = (status = "completed", error = null) => { notify("thread/status/changed", { threadId, status: { type: "idle" } }); notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status, error, startedAt: nowS() - 1, completedAt: nowS(), durationMs: 900 } }); };
  await sleep(200); done({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] });
  if (/\[sendto\]/i.test(text)) { const target = (text.match(/id=(\S+)/) ?? [])[1]; const args = { threadId: target, message: "[quick] Status from the survey thread: north ridge counted, south shore pending, please merge the rosters when both are in.\n\nSecond paragraph with the detailed counts: 14 on the north ridge, 9 on the south shore." };
    const call = { type: "mcpToolCall", id: `mcp-${turn.id}`, server: "lecturn", tool: "lecturn_thread_send", status: "inProgress", arguments: args, result: null, error: null, durationMs: null }; notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); let outcome;
    try { const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } }); await mcpCall(threadId, "notifications/initialized", undefined, init.sid); const r = await mcpCall(threadId, "tools/call", { name: "lecturn_thread_send", arguments: args }, init.sid); outcome = r.msg?.result ?? { error: r.msg?.error ?? r.status }; note(`thread_send -> ${JSON.stringify(outcome).slice(0, 600)}`); } catch (e) { outcome = { error: String(e) }; note(`thread_send failed ${e}`); }
    done({ ...call, status: outcome?.error || outcome?.isError ? "failed" : "completed", result: outcome?.error ? null : { content: outcome?.content ?? [], structuredContent: outcome?.structuredContent ?? null }, error: outcome?.error ? { message: String(JSON.stringify(outcome.error)).slice(0, 300) } : null, durationMs: 40 });
    await say(`f-${turn.id}`, "final_answer", outcome?.error || outcome?.isError ? "The status send failed." : "The status went to the roster thread."); return finish(); }
  if (/\[sendmsg\]/i.test(text)) { const tool = "send_to_user", args = { message: "**Ridge notice draft**\n\nThe north ridge is closed until noon.\n\n- Bring the roster\n- Count twice\n\n```sh\nnpm run census -- --ridge north\n```" }; // batch-b2da7f18a0a5 send_to_user
    await say(`c-${turn.id}`, "commentary", "I'll show you the draft first."); const call = { type: "mcpToolCall", id: `mcp-${turn.id}`, server: "lecturn", tool, status: "inProgress", arguments: args, result: null, error: null, durationMs: null }; notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); let o;
    try { const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } }); await mcpCall(threadId, "notifications/initialized", undefined, init.sid); const r = await mcpCall(threadId, "tools/call", { name: tool, arguments: args }, init.sid); o = r.msg?.result ?? { error: r.msg?.error ?? r.status }; } catch (e) { o = { error: String(e) }; }
    note(`send_to_user -> ${JSON.stringify(o).slice(0, 600)}`); const bad = !!(o?.error || o?.isError); done({ ...call, status: bad ? "failed" : "completed", result: o?.error ? null : { content: o?.content ?? [], structuredContent: o?.structuredContent ?? null }, error: o?.error ? { message: String(JSON.stringify(o.error)).slice(0, 300) } : null, durationMs: 40 });
    await say(`f-${turn.id}`, "final_answer", "The ridge notice is ready."); return finish(); }
  if (/\[theme\]/i.test(text)) { const tool = "lecturn_theme_set", args = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), "..", "theme-args.json"), "utf8")); // batch-b2da7f18a0a5 #35247
    const call = { type: "mcpToolCall", id: `mcp-${turn.id}`, server: "lecturn", tool, status: "inProgress", arguments: { themeId: args.themeId }, result: null, error: null, durationMs: null }; notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); let o;
    try { const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } }); await mcpCall(threadId, "notifications/initialized", undefined, init.sid); const r = await mcpCall(threadId, "tools/call", { name: tool, arguments: args }, init.sid); o = r.msg?.result ?? { error: r.msg?.error ?? r.status }; } catch (e) { o = { error: String(e) }; }
    note(`theme_set -> ${JSON.stringify(o).slice(0, 600)}`); const bad = !!(o?.error || o?.isError); done({ ...call, status: bad ? "failed" : "completed", result: o?.error ? null : { content: o?.content ?? [], structuredContent: o?.structuredContent ?? null }, error: o?.error ? { message: String(JSON.stringify(o.error)).slice(0, 300) } : null, durationMs: 40 });
    await say(`f-${turn.id}`, "final_answer", bad ? "The theme could not be set." : "The Ridge Ice theme is set."); return finish(); }
  if (/\[limit\]/i.test(text)) { await say(`c-${turn.id}`, "commentary", "I'll start on the colony census.");
    notify("account/rateLimits/updated", { rateLimits: { limitId: "codex", limitName: null, primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowS() + 3600 }, secondary: null, credits: null, planType: null, reachedType: "usageLimit" } });
    await sleep(300); return finish("failed", { message: "You've hit your usage limit (synthetic stub error).", codexErrorInfo: "usageLimitExceeded", additionalDetails: null }); }
  if (/\[manyimages\]/i.test(text)) { const call = { type: "mcpToolCall", id: `imgs-${turn.id}`, server: "penguin-board", tool: "colony_photos", status: "inProgress", arguments: { colony: "penguin-lab" }, result: null, error: null, durationMs: null };
    notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); await sleep(300);
    done({ ...call, status: "completed", result: { content: [{ type: "text", text: "Eleven colony photos." }, ...Array.from({ length: 11 }, () => ({ type: "image", mimeType: "image/png", data: TINY_PNG }))], structuredContent: null }, durationMs: 30 });
    await say(`f-${turn.id}`, "final_answer", "The photo tool returned eleven images."); return finish(); }
  if (/\[plan\]/i.test(text)) { await say(`c-${turn.id}`, "commentary", "Here is the census plan.");
    notify("turn/plan/updated", { ...T, explanation: null, plan: [{ step: "Count the north ridge", status: "completed" }, { step: "Count the south shore", status: "completed" }, { step: "Compare with last season", status: "inProgress" }, { step: "Write the census summary", status: "pending" }] }); return; }
  const para = "The colony census continues along the north ridge, where the field team logged every nest and band before the weather turned.";
  await say(`f-${turn.id}`, "final_answer", Array.from({ length: 20 }, (_, i) => `**Section ${i + 1}.** ${para}`).join("\n\n"), 40); finish();
}

// batch-7036fb98bb64: "[question]" (item/tool/requestUserInput with two option questions, shape from plan_questions/codex_transcript.ndjson;
// the turn waits for the answer, then finishes, #23255). "[sharedfiles]": a final answer that shares a workspace WAV and a Markdown file
// with image syntax (inline audio and the file viewer, #21363). The fixture writes assets/colony-call.wav before sending.
// batch-71b81121224c: "[armix]" Arabic paragraph with many English terms (#26095); "[rtlq]" Hebrew/Arabic question (#24050); "[childapprove]" child approval (#28516).
const ARMIX = "We ran pnpm test, git status and git diff on the north ridge and the south shore before the merge. \u0631\u0627\u062c\u0639\u0646\u0627 \u0627\u0644\u0645\u0644\u0641. \u0634\u063a\u0644\u0646\u0627 \u0627\u0644\u0627\u062e\u062a\u0628\u0627\u0631 \u0627\u0644\u0622\u0646. \u0627\u0644\u062a\u0642\u0631\u064a\u0631 \u062c\u0627\u0647\u0632.\n\n\u0627\u0644\u0640 census \u0641\u064a TypeScript \u0648 Rust \u0648 Python \u064a\u0639\u0645\u0644 \u0627\u0644\u0622\u0646 \u0628\u062f\u0648\u0646 errors.\n\nArabic mix done."; // v2: three Arabic sentences after one long English one (#26095 sentence majority)
const RTLQ = [{ id: "ridge", header: "\u05e8\u05db\u05e1", question: "\u05de\u05d0\u05d9\u05d6\u05d4 \u05e8\u05db\u05e1 \u05dc\u05d4\u05ea\u05d7\u05d9\u05dc \u05d0\u05ea \u05d4\u05e1\u05e4\u05d9\u05e8\u05d4?", isOther: true, isSecret: false, options: [
  { label: "\u05d4\u05e8\u05db\u05e1 \u05d4\u05e6\u05e4\u05d5\u05e0\u05d9 (\u05de\u05d5\u05de\u05dc\u05e5)", description: "\u05d4\u05db\u05d9 \u05d4\u05e8\u05d1\u05d4 \u05e7\u05e0\u05d9\u05dd." }, { label: "\u0627\u0644\u0634\u0627\u0637\u0626 \u0627\u0644\u062c\u0646\u0648\u0628\u064a", description: "\u0645\u0633\u062a\u0639\u0645\u0631\u0629 \u0623\u0635\u063a\u0631 \u0642\u0631\u0628 \u0627\u0644\u0645\u062d\u0637\u0629." }] }];
const questionWaiters = new Map();
async function batch98Turn(threadId, turn, text) { const T = { threadId, turnId: turn.id };
  await sleep(300); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  if (/\[rtlq\]/i.test(text)) { const id = `question-${turn.id}`; notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: ["waitingOnUserInput"] } }); const answered = new Promise((r) => questionWaiters.set(id, r));
    send({ jsonrpc: "2.0", id, method: "item/tool/requestUserInput", params: { ...T, itemId: `ask-${turn.id}`, isBlocking: true, autoResolutionMs: null, questions: RTLQ } }); // batch-71b81121224c #24050
    await answered; notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } }); await sayMsg(T, `f-${turn.id}`, "final_answer", "\u05ea\u05d5\u05d3\u05d4, the census starts there."); return finishTurn(threadId, turn); }
  if (/\[question\]/i.test(text)) { await sayMsg(T, `c-${turn.id}`, "commentary", "Two quick questions before I write the census.");
    if (/\[slow\]/i.test(text)) await sleep(12000); // batch-f24a3cebfab7: time to queue a follow-up before the question opens (#25593)
    const id = `question-${turn.id}`; notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: ["waitingOnUserInput"] } });
    const answered = new Promise((r) => questionWaiters.set(id, r));
    send({ jsonrpc: "2.0", id, method: "item/tool/requestUserInput", params: { ...T, itemId: `ask-${turn.id}`, isBlocking: true, autoResolutionMs: null, questions: [
      { id: "ridge", header: "Ridge", question: "Which ridge should the census start with?", isOther: true, isSecret: false, options: [
        { label: "North ridge (Recommended)", description: "Most nests; the team is already there." }, { label: "South shore", description: "Smaller colony, closer to the station." }, { label: "East cliffs", description: "Hard to reach; needs the long ladder." }] },
      { id: "format", header: "Format", question: "How should the census be written?", isOther: false, isSecret: false, options: [
        { label: "Table", description: "One row per ridge." }, { label: "Paragraph", description: "A short summary." }] }] } });
    await answered; notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
    await sayMsg(T, `f-${turn.id}`, "final_answer", "Thanks, the census will start there."); return finishTurn(threadId, turn); }
  await sayMsg(T, `c-${turn.id}`, "commentary", "Sharing the colony call recording and the roster.");
  await sayMsg(T, `f-${turn.id}`, "final_answer", "Here is the colony call:\n\n![colony call](assets/colony-call.wav)\n\nAnd the north ridge roster:\n\n![north ridge roster](docs/colony/north-ridge/roster.md)\n\nShared files end here.");
  finishTurn(threadId, turn); }

// batch-f24a3cebfab7: "[previews]": a final answer that links every synthetic preview file copied into <cwd>/previews (#21362, #21467, #21469, #21466).
const PREVIEW_FILES = ["census-report.docx", "census-counts.xlsx", "census-briefing.pptx", "colony-sans.ttf", "census-flow.mmd", "field-kit.zip", "sightings.sqlite", "penguin-mark.tiff", "penguin-mark.heic", "penguin-mark.bmp", "census-report.odt", "field-notes.epub", "census-report.rtf", "census-analysis.ipynb", "ridge-survey.log", "sightings-large.csv"];
async function batchF24Turn(threadId, turn, text) { const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd();
  await sleep(300); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  await sayMsg(T, `c-${turn.id}`, "commentary", "Sharing the census files.");
  await sayMsg(T, `f-${turn.id}`, "final_answer", "Census files:\n\n" + PREVIEW_FILES.map((f) => `- [${f}](${path.join(cwd, "previews", f)})`).join("\n") + "\n\nPreview files end here.");
  finishTurn(threadId, turn); }

// batch-9fa1824331d0: "[mcplist]" lists Lecturn's MCP tools (runtime smoke after the Effect 4.1.2 bump); "[pdfs]" links a synthetic PDF (#29626).
async function batchYTurn(threadId, turn, text) { const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd();
  await sleep(300); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  if (/\[pdfs\]/i.test(text)) { await sayMsg(T, `f-${turn.id}`, "final_answer", `Census PDF:\n\n- [colony-census.pdf](${path.join(cwd, "previews-y", "colony-census.pdf")})\n\nPDF files end here.`); return finishTurn(threadId, turn); }
  let names = [], err = null; try { const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } });
    await mcpCall(threadId, "notifications/initialized", undefined, init.sid); const r = await mcpCall(threadId, "tools/list", {}, init.sid); names = (r.msg?.result?.tools ?? []).map((t) => t.name); if (!names.length) err = JSON.stringify(r.msg?.error ?? r.status).slice(0, 200); } catch (e) { err = String(e).slice(0, 200); }
  note(`mcplist ${names.length} ${names.join(",")} ${err ?? ""}`);
  await sayMsg(T, `f-${turn.id}`, "final_answer", `MCP tools listed: ${names.length}${err ? ` (error ${err})` : ""}.\n\n${names.slice(0, 12).join(", ")}\n\nMCP list ends here.`); finishTurn(threadId, turn); }

// batch-d18019d02607 "[secret]": an MCP request_secret call (#30257) that waits for the card; the scene only declines it, never types a value.
async function secretTurn(threadId, turn, text) { const T = { threadId, turnId: turn.id };
  await sleep(300); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  await sayMsg(T, `c-${turn.id}`, "commentary", "I need the colony board token from you.");
  const args = { label: "Colony board token", reason: "Fixture card: decline it, no value is needed.", placeholder: "fixture-token", timeoutMs: 600000 };
  const call = { type: "mcpToolCall", id: `sec-${turn.id}`, server: "lecturn", tool: "request_secret", status: "inProgress", arguments: args, result: null, error: null, durationMs: null };
  notify("item/started", { ...T, item: call, startedAtMs: Date.now() }); let outcome;
  try { const init = await mcpCall(threadId, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-fixture-stub", version: VERSION } }); await mcpCall(threadId, "notifications/initialized", undefined, init.sid);
    const r = await mcpCall(threadId, "tools/call", { name: "request_secret", arguments: args }, init.sid); outcome = r.msg?.result ?? { error: r.msg?.error ?? r.status }; } catch (e) { outcome = { error: String(e) }; }
  note(`request_secret -> ${JSON.stringify(outcome).slice(0, 400)}`);
  notify("item/completed", { ...T, item: { ...call, status: outcome?.error || outcome?.isError ? "failed" : "completed", result: outcome?.error ? null : { content: outcome?.content ?? [], structuredContent: outcome?.structuredContent ?? null }, error: outcome?.error ? { message: String(outcome.error?.message ?? JSON.stringify(outcome.error)).slice(0, 300) } : null, durationMs: 40 }, completedAtMs: Date.now() });
  await sayMsg(T, `f-${turn.id}`, "final_answer", "The secret card is closed."); finishTurn(threadId, turn); }

// batch-7c1d58e2a9f4: [bg] leaves a command running after the turn, [bigcmd] prints a long output, [applink] links files, line ranges and an app bundle.
async function batch7cTurn(threadId, turn, text) { const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd(); await sleep(200);
  notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  if (/\[applink\]/i.test(text)) { await sayMsg(T, `f-${turn.id}`, "final_answer", `Open [Calculator](/System/Applications/Calculator.app) to check the sums.\n\nThe roster is in [roster.md](${path.join(cwd, "docs/colony/north-ridge/roster.md")}#L2-L4) and [the feeding notes](docs/colony/north-ridge/feeding.md:3).\n\nThe app link is listed.`); return finishTurn(threadId, turn); }
  const cmd = /\[bg\]/i.test(text) ? "node scripts/watch-census.mjs --ridge north --interval 30 --format json" : "node scripts/print-census.mjs --all";
  const it = { ...cmdItem(`cx-${turn.id}`, `/bin/zsh -lc '${cmd}'`, cwd, "inProgress", null), processId: "5151", source: "unifiedExecStartup" };
  notify("item/started", { ...T, item: it, startedAtMs: Date.now() }); await sleep(200);
  if (/\[bg\]/i.test(text)) { for (const l of ["watching north ridge\n", "06:00 14 penguins\n", "06:30 13 penguins\n"]) { notify("item/commandExecution/outputDelta", { ...T, itemId: it.id, delta: l }); await sleep(150); }
    await sayMsg(T, `f-${turn.id}`, "final_answer", "The census watcher keeps running in the background."); return finishTurn(threadId, turn); }
  const out = Array.from({ length: 24000 }, (_, i) => `row ${String(i + 1).padStart(5, "0")} north ridge nest ${(i * 7) % 311} penguins ${i % 9}`).join("\n") + "\n";
  for (let i = 0; i < out.length; i += 65536) notify("item/commandExecution/outputDelta", { ...T, itemId: it.id, delta: out.slice(i, i + 65536) });
  notify("item/completed", { ...T, item: { ...it, status: "completed", aggregatedOutput: out, exitCode: 0, durationMs: 900 }, completedAtMs: Date.now() });
  await sayMsg(T, `f-${turn.id}`, "final_answer", "The long census output is printed."); finishTurn(threadId, turn); }

// "[report]": a long answer with headings, a table, a task list and code, after several tool rows; "[slowsteer]": works until stopped and never answers a steer.
const REPORT = "# Colony census report\n\nThe north ridge count is done. **Fourteen** penguins were seen, two more than last week.\n\n## What changed\n\n- Added a *roster* section to `README.md`\n- Moved the feeding times into [the schedule](docs/colony/north-ridge/feeding.md)\n\n### Counts by ridge\n\n| Ridge | Penguins | Change |\n| --- | ---: | :---: |\n| North ridge | 14 | +2 |\n| South shore | 9 | 0 |\n| West shelf | 3 | -1 |\n\n#### Open points\n\n1. Check the band of Frost\n2. Ask the station for new batteries\n\n- [x] Count the nests\n- [ ] Compare with last year\n\n> Counts were made at noon, in light snow.\n\n```ts\nexport const total = (rows: readonly number[]): number =>\n  rows.reduce((sum, value) => sum + value, 0);\n```\n\n## Next steps\n\nI can plot the last eight weeks if you like. See #41 and <https://example.invalid/census>.";
async function reportTurn(threadId, turn, text) { const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd(); const both = async (it, ms = 150) => { notify("item/started", { ...T, item: { ...it, ...(it.type === "commandExecution" ? { status: "inProgress", aggregatedOutput: null, exitCode: null, durationMs: null } : {}) }, startedAtMs: Date.now() }); await sleep(ms); notify("item/completed", { ...T, item: it, completedAtMs: Date.now() }); };
  await sleep(200); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() });
  await both({ type: "reasoning", id: `rs-${turn.id}`, summary: ["**Planning the census**\n\nFirst read the roster, then count each ridge."], content: [] });
  await sayMsg(T, `c1-${turn.id}`, "commentary", "I'll read the rosters first, then count each ridge.");
  await both({ ...cmdItem(`r1-${turn.id}`, "cat docs/colony/north-ridge/roster.md", cwd, "completed", "# North ridge roster\n\n- Pip\n- Waddles\n- Frost\n"), commandActions: [{ type: "read", command: "cat docs/colony/north-ridge/roster.md", name: "roster.md", path: "docs/colony/north-ridge/roster.md" }] });
  await both({ ...cmdItem(`r2-${turn.id}`, "rg -n penguin docs", cwd, "completed", "docs/README.md:3:penguin notes\n"), commandActions: [{ type: "search", command: "rg -n penguin docs", query: "penguin", path: "docs" }] });
  await both(cmdItem(`w1-${turn.id}`, "npm run census -- --ridge north", cwd, "completed", "north ridge: 14\nsouth shore: 9\nwest shelf: 3\n"));
  await both({ ...cmdItem(`w2-${turn.id}`, "npm test", cwd, "failed", "1 of 12 checks failed: band of Frost is missing\n"), exitCode: 1, durationMs: 2100 });
  await both({ type: "webSearch", id: `ws-${turn.id}`, query: "penguin band numbers", action: { type: "search", query: "penguin band numbers", queries: ["penguin band numbers"] } });
  await both({ type: "fileChange", id: `fc-${turn.id}`, changes: [{ path: path.join(cwd, "README.md"), kind: { type: "update", move_path: null }, diff: "@@ -1,3 +1,5 @@\n # Penguin Lab\n \n Synthetic fixture repo.\n+\n+Roster: Pip, Waddles, Frost.\n" }, { path: path.join(cwd, "docs/census.md"), kind: { type: "add" }, diff: "# Census\n\nnorth 14\nsouth 9\n" }], status: "completed" });
  await sayMsg(T, `f-${turn.id}`, "final_answer", REPORT); finishTurn(threadId, turn); }
async function slowSteerTurn(threadId, turn, text) { const T = { threadId, turnId: turn.id }; const cwd = cwds.get(threadId) ?? process.cwd(); await sleep(200); notify("item/completed", { ...T, item: { type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, completedAtMs: Date.now() }); await sayMsg(T, `c1-${turn.id}`, "commentary", "Counting the west shelf now. This takes a while."); notify("item/started", { ...T, item: cmdItem(`w1-${turn.id}`, "npm run census -- --ridge west", cwd, "inProgress"), startedAtMs: Date.now() }); mute.add(threadId); }
const mute = new Set();

async function scriptedTurn(threadId, turn, text) {
  if (/\[report\]/i.test(text)) return reportTurn(threadId, turn, text);
  if (/\[slowsteer\]/i.test(text)) return slowSteerTurn(threadId, turn, text);
  if (/\[(bg|bigcmd|applink)\]/i.test(text)) return batch7cTurn(threadId, turn, text);
  if (/\[secret\]/i.test(text)) return secretTurn(threadId, turn, text);
  if (/\[(mcplist|pdfs)\]/i.test(text)) return batchYTurn(threadId, turn, text);
  if (/\[previews\]/i.test(text)) return batchF24Turn(threadId, turn, text);
  if (/\[(question|sharedfiles|rtlq)\]/i.test(text)) return batch98Turn(threadId, turn, text);
  if (/\[childapprove\]/i.test(text)) return subagentTurn(threadId, turn, text); // batch-71b81121224c #28516
  if (/\[approve2?\]/i.test(text)) return approveTurn(threadId, turn, text);
  if (/\[steerable\]/i.test(text)) return steerableTurn(threadId, turn, text);
  if (/\[(quick|math|mermaidstream|paths|table|threadlink|imgline|longcode|blankcode|rtl|quote|armix|chips89|insight|late|mixb)\]/i.test(text)) return quickTurn(threadId, turn, text);
  if (/\[(codeblocks|asm|outsideimg|tallanswer|htmlshot)\]/i.test(text)) return batch199Turn(threadId, turn, text);
  if (/\[(limit|manyimages|plan|longstream|sendto|theme|sendmsg)\]/i.test(text)) return batch40Turn(threadId, turn, text);
  if (/\[mcpapp\]/i.test(text)) return mcpAppTurn(threadId, turn, text);
  if (/\[(html|tallhtml)\]/i.test(text)) return htmlTurn(threadId, turn, text);
  if (/\[fail\]/i.test(text)) return failTurn(threadId, turn, text);
  if (/\[delegate\]/i.test(text)) return delegateTurn(threadId, turn, text);
  if (/\[subagents\]/i.test(text)) return subagentTurn(threadId, turn, text);
  if (/\[live\]/i.test(text)) return liveTurn(threadId, turn, text);
  const cwd = cwds.get(threadId) ?? process.cwd(); const T = { threadId, turnId: turn.id };
  const item = async (it, ms = 250) => { notify("item/started", { ...T, item: { ...it, ...(it.type === "commandExecution" ? { status: "inProgress", aggregatedOutput: null, exitCode: null, durationMs: null } : {}) }, startedAtMs: Date.now() });
    await sleep(ms); notify("item/completed", { ...T, item: it, completedAtMs: Date.now() }); };
  const msg = async (id, phase, body) => { notify("item/started", { ...T, item: { type: "agentMessage", id, text: "", phase, memoryCitation: null, delivery: null, questions: null }, startedAtMs: Date.now() });
    for (const w of body.match(/\S+\s*/g) ?? []) { notify("item/agentMessage/delta", { ...T, itemId: id, delta: w }); await sleep(8); }
    notify("item/completed", { ...T, item: { type: "agentMessage", id, text: body, phase, memoryCitation: null, delivery: null, questions: null }, completedAtMs: Date.now() }); };
  await sleep(300);
  await item({ type: "userMessage", id: `u-${turn.id}`, clientId: null, content: [{ type: "text", text, text_elements: [] }] }, 50);
  await item({ type: "reasoning", id: `rs-${turn.id}`, summary: ["**Checking the penguin roster before editing**"], content: [] }, 300);
  await msg(`c-${turn.id}`, "commentary", "I'll check the repository state, then add the roster note to the README.");
  await item({ type: "commandExecution", id: `exec-${turn.id}`, pluginId: null, scriptPath: null, command: "/bin/zsh -lc 'git status --short && rg -n \"Roster\" README.md || ls -1'", cwd,
    processId: "4242", source: "unifiedExecStartup", status: "completed", commandActions: [{ type: "unknown", command: "git status --short && rg -n \"Roster\" README.md || ls -1" }],
    aggregatedOutput: " M README.md\n3:Roster: Pip, Waddles, Frost.\n", exitCode: 0, durationMs: 41 }, 400);
  await item({ type: "fileChange", id: `fc-${turn.id}`, changes: [{ path: path.join(cwd, "README.md"), kind: { type: "update", move_path: null },
    diff: "@@ -1,3 +1,5 @@\n # Penguin Lab\n \n Synthetic fixture repo.\n+\n+Roster: Pip, Waddles, Frost.\n" }], status: "completed" }, 300);
  const diagram = /\[diagram\]/i.test(text);
  const final = /\[image\]/i.test(text) ? IMAGE_ANSWER : /\[code\]/i.test(text) ? CODE_ANSWER : /\[list\]/i.test(text) ? LIST_ANSWER : diagram ? "Here is the colony feeding flow:\n\n```mermaid\nflowchart LR\n  A[Fish delivery] --> B{Fresh?}\n  B -- yes --> C[Feed Pip and Waddles]\n  B -- no --> D[Return to supplier]\n  C --> E[Log in README]\n```\n\nThe working tree had no other changes." : "Added a **roster** section to `README.md`:\n\n- Pip, Waddles and Frost are listed in arrival order\n- The fixture repo stays otherwise untouched\n\nThe working tree had no other changes.";
  await msg(`f-${turn.id}`, "final_answer", final);
  if (/\[million\]/i.test(text)) notify("thread/tokenUsage/updated", { ...T, tokenUsage: { total: { totalTokens: 999700, inputTokens: 999571, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 },
    last: { totalTokens: 999700, inputTokens: 999571, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 }, modelContextWindow: 1050000 } });
  else notify("thread/tokenUsage/updated", { ...T, tokenUsage: { total: { totalTokens: 21865, inputTokens: 21736, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 },
    last: { totalTokens: 21865, inputTokens: 21736, cachedInputTokens: 6912, cacheWriteInputTokens: 0, outputTokens: 129, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  notify("turn/completed", { threadId, turn: { id: turn.id, items: [], itemsView: "summary", status: "completed", error: null, startedAt: nowS() - 3, completedAt: nowS(), durationMs: 3100 } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === undefined) { note(`response ${m.id} ${JSON.stringify(m.result ?? m.error ?? null).slice(0, 120)}`); const qw = questionWaiters.get(m.id); if (qw) { questionWaiters.delete(m.id); qw(m.result); return; } const a = approvals.get(m.id); if (a) { approvals.delete(m.id);
      const declined = /denied|decline|reject|abort|cancel/i.test(JSON.stringify(m.result ?? "")); notify("item/completed", { ...a.T, item: { ...cmdItem(a.itemId, a.cmd, a.cwd, declined ? "declined" : "completed", declined ? null : "ok\n") }, completedAtMs: Date.now() });
      notify("thread/status/changed", { threadId: a.T.threadId, status: { type: "active", activeFlags: [] } }); } return; } // batch-69a4cedb8202: answers to our own server requests ([approve])
  note(m.method);
  const r = (result) => send({ id: m.id, result });
  switch (m.method) {
    case "initialize": return r({ codexHome: process.env.CODEX_HOME ?? "/tmp/codex-stub", platformFamily: "unix", platformOs: "macos", userAgent: `codex_cli_rs/${VERSION} (fixture)` });
    // batch-f24a3cebfab7: <home>/codex-signed-in (written only by scene 308, removed after) reports a signed-in API key account (#25475 note).
    case "account/read": if (fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "codex-chatgpt"))) return r({ account: { type: "chatgpt", email: "pip@colony.test", planType: "pro" }, requiresOpenaiAuth: true });
      return r({ account: fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "codex-signed-in")) ? { type: "apiKey" } : null, requiresOpenaiAuth: false });
    // batch-f24a3cebfab7: one synthetic user skill ("colony-census") for the skill chip popover (#25432). SKILL.md lives in the fixture CODEX_HOME.
    case "skills/list": { const home = process.env.CODEX_HOME ?? "/tmp/codex-stub"; const f = path.join(home, "skills", "colony-census", "SKILL.md");
      try { fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f)) fs.writeFileSync(f, "---\nname: colony-census\ndescription: Count penguins on each ridge and write the census table.\n---\n\n# Colony census\n\nCount every nest on each ridge, then write one table row per ridge.\n"); } catch {}
      return r({ data: (m.params?.cwds ?? [process.cwd()]).map((cwd) => ({ cwd, errors: [], skills: [{ name: "colony-census", description: "Count penguins on each ridge and write the census table.", shortDescription: "Count penguins per ridge", enabled: true, path: f, scope: "user" }, ...(fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "cwd-skills")) ? [{ name: `folder-${path.basename(cwd)}`, description: `Skill of the folder ${path.basename(cwd)}.`, shortDescription: "Folder skill", enabled: true, path: path.join(cwd, ".codex/skills/folder/SKILL.md"), scope: "repo" }, { name: "ridge-plugin", description: "Skill that a plugin brought.", shortDescription: "Plugin skill", enabled: true, path: path.join(process.env.HOME ?? "/private/tmp", ".codex/plugins/cache/fixture/ridge/SKILL.md"), scope: "user" }] : [])] })) }); }
    // batch-69a4cedb8202: synthetic Codex limits (#22408 pace tick). Reset times are fixed offsets from now, so the pace mark sits at the
    // same spot on both sides: 5h window 62% used, resets in 2h30 (pace 50%); weekly 35% used, resets in 4d (pace ~57%).
    case "account/rateLimits/read": return r({ rateLimits: { limitId: "codex", limitName: null, normalModelSlug: null, credits: null, individualLimit: null, spendControlReached: null,
      planType: "pro", rateLimitReachedType: null, primary: { usedPercent: 62, windowDurationMins: 300, resetsAt: nowS() + 150 * 60 },
      secondary: { usedPercent: 35, windowDurationMins: 10080, resetsAt: nowS() + 4 * 24 * 3600 } }, rateLimitsByLimitId: null });
    // batch-7c1d58e2a9f4: prompt suggestions only while <home>/suggest-on exists, so older scenes stay as they were.
    case "thread/sample": return fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "suggest-on")) ? r({ text: "Now count the south shore too" }) : send({ id: m.id, error: { code: -32601, message: "fixture stub: thread/sample unsupported" } });
    case "model/list": return r({ data: fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "cyber-on")) ? models.map((x, i) => i ? x : { ...x, availableAccessPrograms: { cyber: ["standard", "daybreakBlue", "daybreakRed"] } }) : models, nextCursor: null }); // batch-b2da7f18a0a5: cyber programs
    case "thread/start": case "thread/resume": {
      const id = m.params?.threadId ?? `fixture-thread-${process.pid}-${++seq}`; const cwd = m.params?.cwd ?? process.cwd(); cwds.set(id, cwd);
      const lm = m.params?.config?.["mcp_servers.lecturn"] ?? m.params?.config?.mcp_servers?.lecturn; // batch-92b63e100b46: dotted override key (upstream #15839) note(`${m.method} mcp=${lm ? "yes" : "no"}`);
      if (lm?.url) mcps.set(id, { url: lm.url, headers: lm.http_headers ?? {} });
      return r(threadResult(id, cwd)); }
    case "thread/fork": {
      const id = `fixture-fork-${process.pid}-${++seq}`; const cwd = m.params?.cwd ?? cwds.get(m.params?.threadId) ?? process.cwd(); cwds.set(id, cwd);
      return r(threadResult(id, cwd, m.params?.threadId ?? null)); }
    // batch-e41a7c9d3b60 round 6: one session from a terminal (written by scene s12-import) that can be listed and imported
    case "thread/list": { const x = importable(); return r({ data: x && (!m.params?.cwd || m.params.cwd === x.cwd) ? [{ ...threadObj(x.id, x.cwd), preview: x.user, name: x.title, source: "cli" }] : [], nextCursor: null }); }
    case "thread/read": if (importable() && /^fixture-fork|^[0-9a-f]{8}-/.test(m.params?.threadId ?? "")) { const x = importable(); const t = nowS() - 9000; return r({ thread: { ...threadObj(m.params.threadId, x.cwd), preview: x.user, name: x.title, source: "cli", turns: m.params?.includeTurns ? [{ id: "import-turn-1", items: [{ type: "userMessage", id: "import-u1", clientId: null, content: [{ type: "text", text: x.user, text_elements: [] }] }, { type: "agentMessage", id: "import-a1", text: x.answer, phase: "final_answer", memoryCitation: null, delivery: null, questions: null }], itemsView: "full", status: "completed", error: null, startedAt: t, completedAt: t + 5, durationMs: 5000 }] : [] } }); }
      return r({ thread: threadObj(m.params?.threadId ?? "unknown", cwds.get(m.params?.threadId) ?? process.cwd()) });
    case "thread/inject_items": case "thread/name/set": return r({});
    case "thread/backgroundTerminals/list": return r({ data: [] });
    // batch-59d1eb6ddf37: the MCP App document for "[mcpapp]" (only the synthetic penguin-board server has resources).
    case "mcpServer/resource/read": note(`resource/read ${m.params?.server} ${m.params?.uri}`);
      return m.params?.server === "penguin-board" && m.params?.uri === APP_URI
        ? r({ contents: [{ uri: APP_URI, mimeType: "text/html;profile=mcp-app", text: APP_HTML }] })
        : send({ id: m.id, error: { code: -32602, message: "fixture stub: unknown resource" } });
    case "turn/start": {
      // batch-e41a7c9d3b60 round 6: what the provider got (skills are sent by name, the server fills in the path)
      note(`turn-input ${JSON.stringify(m.params?.input ?? []).slice(0, 900)}`);
      const turn = { id: `fixture-turn-${process.pid}-${++seq}`, items: [], itemsView: "notLoaded", status: "inProgress", error: null, startedAt: null, completedAt: null, durationMs: null };
      const threadId = m.params?.threadId; const text = promptText(m.params);
      r({ turn }); notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
      notify("turn/started", { threadId, turn: { ...turn, startedAt: nowS() } });
      // A thread with a goal set runs the "[live]" turn (goal stays active and Working; objective text stays clean).
      if (goals.has(threadId)) liveTurn(threadId, turn, text).catch((e) => note(`turn error ${e}`));
      else if (!/\[hang\]/i.test(text)) scriptedTurn(threadId, turn, text).catch((e) => note(`turn error ${e}`));
      return; }
    // b2ccbc3-ui-after: native /goal (#15592) for AFTER-only evidence. Synthetic usage so the banner shows its usage suffix.
    case "thread/compact/start": { const turn = { id: `fixture-turn-${process.pid}-${++seq}`, items: [], itemsView: "notLoaded", status: "inProgress", error: null, startedAt: null, completedAt: null, durationMs: null }; const threadId = m.params?.threadId; r({}); notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } }); notify("turn/started", { threadId, turn: { ...turn, startedAt: nowS() } }); compactTurn(threadId, turn).catch((e) => note(`compact error ${e}`)); return; }
    case "thread/goal/get": return r({ goal: goals.get(m.params?.threadId) ?? null });
    case "thread/goal/set": { const tid = m.params?.threadId; const cur = goals.get(tid) ?? { threadId: tid, objective: "", status: "active", tokensUsed: 18400, timeUsedSeconds: 420, tokenBudget: null, createdAt: nowS(), updatedAt: nowS() };
      const g = { ...cur, ...(m.params?.objective != null ? { objective: m.params.objective } : {}), ...(m.params?.status != null ? { status: m.params.status } : {}), updatedAt: nowS() };
      goals.set(tid, g); r({ goal: g }); return notify("thread/goal/updated", { threadId: tid, goal: g }); }
    case "thread/goal/clear": { const tid = m.params?.threadId; const cleared = goals.delete(tid); r({ cleared }); if (cleared) notify("thread/goal/cleared", { threadId: tid }); return; }
    case "turn/steer": { const tid = m.params?.threadId; if (mute.has(tid)) return; const w = steerWaiters.get(tid); r({ turnId: m.params?.expectedTurnId }); if (w) { steerWaiters.delete(tid); w(promptText(m.params)); } return; }
    case "turn/interrupt": r({}); return notify("turn/completed", { threadId: m.params?.threadId, turn: { id: m.params?.turnId, items: [], itemsView: "summary", status: "interrupted", error: null, startedAt: null, completedAt: nowS(), durationMs: null } });
    // batch-7c1d58e2a9f4: Squire homes ask for the config; answered only when the scene wrote the placeholder login file.
    case "config/read": if (fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "codex-chatgpt")) || fs.existsSync(path.join(path.dirname(process.argv[1]), "..", "codex-empty", "auth.json"))) return r({ config: {}, origins: {} });
    default: return send({ id: m.id, error: { code: -32601, message: `fixture stub: ${m.method} unsupported` } });
  }
});
