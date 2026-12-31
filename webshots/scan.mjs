// usage: node scan.mjs <out folder of live.mjs> : searches every recorded frame, body and page text of the guest page
// and of the embed for things of other projects and of this computer, and the owner's stream as the control.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { GUEST_HOST, HOME, readState } from "./lib.mjs";

const out = process.argv[2], S = readState();
const file = (f) => (fs.existsSync(path.join(out, f)) ? fs.readFileSync(path.join(out, f), "utf8") : "");
const lines = (f) => file(f).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const project = (title) => S.projects.find((p) => p.title === title);
const app = S.projects.find((p) => p.app_id), secret = project("ZEPHYR Merger Dossier"), shared = project("Shared Cove");
const others = S.projects.filter((p) => ![app, secret, shared].includes(p));

const common = {
  "second project, words": ["ZEPHYR", "zephyr"],
  "second project, id": [secret.project_id],
  "second project, thread id": [S.threads.secret],
  "second project, path": [secret.workspace_root, path.basename(secret.workspace_root)],
  // The samples of the showcase have plain words as ids.
  "other projects, ids": others.map((p) => p.project_id).filter((x) => x.length > 20),
  "other projects, titles": others.map((p) => p.title).filter((t) => t.length > 8),
  "other threads": Object.entries(S.threads).filter(([k]) => !["app", "shared", "secret"].includes(k)).map(([, t]) => t).concat(Object.values(S.live ?? {})),
  "Squire": ["Rookery Warden"],
  "scheduled tasks": ["Daily penguin count", "fixture-signing-secret"],
  "computer name": [S.label, os.hostname()],
  "home path": [HOME],
  "devices": ["studio-mini", "connectDevices"],
  "theme css": ["MARK-THEME-CSS"],
  "issue title": ["MARK-ISSUE-TITLE"],
  "host settings": ["keepAwakeWhileAgentsWork", "usageHistoryRetentionDays"],
  "provider thread id": ["nativeThreadRef"],
  "tunnel address": [GUEST_HOST],
};
const foreign = (p, k) => [p.project_id, p.workspace_root, p.title, S.threads[k]];
const report = {};
for (const who of ["guest", "embed", "owner"]) {
  // One stream per socket, put together again, so that a word cut into two frames is found.
  const sockets = new Map();
  for (const r of lines(`${who}-frames.ndjson`)) if (r.dir === "in") sockets.set(r.u, (sockets.get(r.u) ?? "") + r.d);
  const parts = [...sockets].map(([u, d]) => [`socket ${u.split(" ")[1]?.split("?")[0]}`, d]);
  for (const r of lines(`${who}-http.ndjson`)) if (r.body != null) parts.push([`${r.m} ${r.url.split("?")[0]}`, r.body]);
  parts.push(["page text and code", file(`${who}-text.txt`)]);
  if (who === "embed") parts.push(["messages to the host page", file("embed-to-host.json")]);
  if (who === "embed") parts.push(["probes with the embed's token", file("embed-probe-raw.txt")]);
  if (who === "owner") parts.push(["owner's stream", file("owner-raw.txt")]);
  const words = { ...common, ...(who === "guest" ? { "the app's project": foreign(app, "app") } : {}), ...(who === "embed" ? { "the shared project": foreign(shared, "shared") } : {}) };
  const found = {};
  for (const [k, list] of Object.entries(words)) {
    const hits = {};
    for (const w of new Set(list.filter(Boolean)))
      for (const [where, body] of parts) {
        const n = body.split(w).length - 1;
        if (!n) continue;
        const i = body.indexOf(w), e = hits[where] ?? { n: 0, example: body.slice(Math.max(0, i - 90), i + w.length + 60).replaceAll(HOME, "<home>").replace(/\s+/g, " ") };
        e.n += n;
        hits[where] = e;
      }
    found[k] = Object.keys(hits).length ? hits : "none";
  }
  report[who] = { sockets: sockets.size, bytes: parts.reduce((n, [, d]) => n + d.length, 0), found };
  console.log(`== ${who}: ${sockets.size} sockets, ${parts.length} parts, ${report[who].bytes} characters`);
  for (const [k, v] of Object.entries(found)) console.log(`  ${k}: ${v === "none" ? "none" : Object.entries(v).map(([w, h]) => `${w} ${h.n} times, e.g. ${h.example}`).join("\n      ")}`);
}
// Which calls the embed made and which were refused.
const names = new Map(), calls = {}, refused = {};
for (const r of lines("embed-frames.ndjson")) {
  let m;
  try { m = JSON.parse(r.d); } catch { continue; }
  for (const x of Array.isArray(m) ? m : [m]) {
    if (r.dir === "out" && x._tag === "Request") {
      names.set(`${r.u} ${x.id}`, x.tag);
      calls[x.tag] = (calls[x.tag] ?? 0) + 1;
    }
    if (r.dir === "in" && x._tag === "Exit" && x.exit?._tag === "Failure") {
      const k = `${names.get(`${r.u} ${x.requestId}`)} ${JSON.stringify(x.exit.cause).slice(0, 160)}`.replaceAll(HOME, "<home>");
      refused[k] = (refused[k] ?? 0) + 1;
    }
  }
}
report.embedCalls = calls;
report.embedRefused = refused;
console.log("embed calls", JSON.stringify(calls));
console.log("embed refused", JSON.stringify(refused, null, 1));
fs.writeFileSync(path.join(out, "scan.json"), JSON.stringify(report, null, 1));
