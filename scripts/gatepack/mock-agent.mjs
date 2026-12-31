// Fixture ACP agent: echoes, and runs "TOOL <name> <json>" through the MCP server Lecturn gave it.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
const log = (x) => { try { appendFileSync(process.env.MOCK_LOG ?? "/dev/null", JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ...x }) + "\n"); } catch {} };
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const sessions = new Map();
function mcp(server) {
  const child = spawn(server.command, server.args, { env: { ...process.env, ...Object.fromEntries((server.env ?? []).map((e) => [e.name, e.value])) }, stdio: ["pipe", "pipe", "ignore"] });
  const wait = new Map(); let id = 1;
  createInterface({ input: child.stdout }).on("line", (l) => { try { const m = JSON.parse(l); wait.get(m.id)?.(m); wait.delete(m.id); } catch {} });
  const req = (method, params) => new Promise((r) => { const i = id++; wait.set(i, r); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
  const ready = req("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mock-agent", version: "1" } }).then(() => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"));
  return { call: async (m, p) => { await ready; return req(m, p); }, stop: () => child.kill() };
}
const say = (sessionId, text) => send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const MODELS = { currentModelId: "echo", availableModels: [{ modelId: "echo", name: "Echo" }] };
async function handle(m) {
  const p = m.params ?? {};
  switch (m.method) {
    case "initialize": return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, authMethods: [], agentInfo: { name: "mock-agent", version: "1" } };
    case "session/new": case "session/load": {
      const id = m.method === "session/load" ? p.sessionId : randomUUID();
      const s = (p.mcpServers ?? []).find((x) => x.name === "lecturn" && x.command);
      sessions.set(id, { server: s, n: 0 });
      return { ...(m.method === "session/new" ? { sessionId: id } : {}), models: MODELS };
    }
    case "session/prompt": {
      const s = sessions.get(p.sessionId); s.n++;
      const text = (p.prompt ?? []).map((b) => b.text ?? b.resource?.text ?? "").join("\n");
      log({ prompt: text });
      const calls = [...text.matchAll(/^TOOL (\S+) (\{.*\})\s*$/gm)];
      const many = /^MANY (\d+)/m.exec(text);
      if (many) {
        for (let i = 1; i <= +many[1]; i++) {
          say(p.sessionId, `Part ${i} of ${many[1]}`);
          send({ method: "session/update", params: { sessionId: p.sessionId, update: { sessionUpdate: "tool_call", toolCallId: randomUUID(), title: `step ${i}`, kind: "other", status: "completed" } } });
          if (i % 20 === 0) await new Promise((r) => setTimeout(r, 100));
        }
        say(p.sessionId, `FINAL ANSWER after ${many[1]}`);
      } else if (calls.length === 0) {
        const last = text.split(String.fromCharCode(10)).map((l) => l.trim()).findLast((l) => /^MSG/.test(l)) ?? "no MSG line";
        say(p.sessionId, `Echo ${s.n}: `); await new Promise((r) => setTimeout(r, 300)); say(p.sessionId, last);
      } else {
        s.mcp ??= mcp(s.server);
        for (const [, name, json] of calls) {
          const r = name === "LIST" ? await s.mcp.call("tools/list", {}) : await s.mcp.call("tools/call", { name, arguments: JSON.parse(json) });
          log({ tool: name, args: json, answer: r });
          const res = r.result ?? { isError: true, error: r.error };
          say(p.sessionId, `\nRESULT ${name} ${res.isError ? "ERROR" : "OK"} ${JSON.stringify(name === "LIST" ? res.tools?.map((t) => t.name) : res.structuredContent ?? res.content ?? res.error).slice(0, 12000)}\n`);
        }
      }
      return { stopReason: "end_turn" };
    }
    case "session/close": sessions.get(p.sessionId)?.mcp?.stop(); sessions.delete(p.sessionId); return {};
    case "authenticate": case "session/set_mode": case "session/set_model": return {};
    default: throw Object.assign(new Error(`Method not found: ${m.method}`), { code: -32601 });
  }
}
createInterface({ input: process.stdin }).on("line", (l) => { let m; try { m = JSON.parse(l); } catch { return; } if (m.method === undefined || m.id == null) return;
  handle(m).then((result) => send({ id: m.id, result }), (e) => send({ id: m.id, error: { code: e.code ?? -32603, message: e.message } })); });
process.stdin.on("end", () => { for (const s of sessions.values()) s.mcp?.stop(); process.exit(0); });
