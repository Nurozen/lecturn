// usage: node second.mjs <tree> : a second made-up computer for the sidebar, with its own SHOTS_WORK and SHOTS_PORT.
// Prints one JSON line with a pairing link. stop.mjs, run with the same two variables, ends it.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BIN, HERE, HOME, NODE, OWNER, PORT, SAFE, UH, WORK, WS, cli, connect, env, startServer, token, tools } from "./lib.mjs";

const tree = path.resolve(process.argv[2]);
for (const d of [UH, BIN, WS, ...["tmp", "gh-empty", "codex-empty", "claude-empty", "ag-empty", "userdata"].map((d) => path.join(HOME, d))])
  fs.mkdirSync(d, { recursive: true });
for (const f of [".zprofile", ".zshrc", ".bash_profile", ".profile", ".bashrc"]) fs.writeFileSync(path.join(UH, f), `export PATH="${SAFE}"\n`);
fs.copyFileSync(path.join(HERE, "codex-stub.mjs"), path.join(BIN, "codex-stub.mjs"));
fs.writeFileSync(path.join(BIN, "codex"), `#!/bin/sh\nexec "${NODE}" "${path.join(BIN, "codex-stub.mjs")}" "$@"\n`, { mode: 0o755 });
for (const n of ["claude", "gh", "grok", "opencode", "cursor-agent", "agy", "security", "op"]) fs.writeFileSync(path.join(BIN, n), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
for (const n of ["scutil", "hostnamectl"]) fs.writeFileSync(path.join(BIN, n), "#!/bin/sh\necho 'Ridge Station'\n", { mode: 0o755 });

const git = (cwd, ...a) => cp.execFileSync("/usr/bin/git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...a], { cwd, env, stdio: "ignore" });
const root = path.join(WS, "ridge-station");
fs.mkdirSync(root, { recursive: true });
fs.writeFileSync(path.join(root, "README.md"), "# Ridge Station\n\nSynthetic fixture repo.\n");
git(root, "init", "-q", "-b", "main");
git(root, "add", "-A");
git(root, "commit", "-qm", "Initial fixture commit");
const worktree = path.join(HOME, "worktrees", "ridge-station", "repair-the-antenna");
fs.mkdirSync(path.dirname(worktree), { recursive: true });
git(root, "worktree", "add", "-q", "-b", "repair-the-antenna", worktree);

const server = await startServer(tree, path.join(WORK, "server.log"));
fs.writeFileSync(path.join(WORK, "server.pid"), String(server.pid));
cli(tree, "project", "add", "--base-dir", HOME, "--title", "Ridge Station", root);
const c = await connect(PORT, token(tree, null, OWNER));
const T = tools(c, (x) => console.error(x));
const db = new DatabaseSync(path.join(HOME, "userdata", "statev2.sqlite"), { timeout: 30000 });
const projectId = db.prepare("SELECT project_id FROM projection_projects WHERE title = ?").get("Ridge Station")?.project_id;
db.close();
if (!projectId) throw new Error("no project on the second computer");
for (const [id, title, x] of [
  ["second-branch", "Repair the antenna", { branch: "repair-the-antenna", worktreePath: worktree }],
  ["second-plain", "Read the ridge thermometer", {}],
]) {
  await T.create(id, projectId, title, x);
  await T.say(id, `[quick] ${title}`);
  await T.done(id);
}
c.close();
const o = cli(tree, "auth", "pairing", "create", "--base-dir", HOME, "--ttl", "1h", "--json");
const j = JSON.parse(o.slice(o.indexOf("{")));
console.log(JSON.stringify({ label: server.env.label, link: `http://127.0.0.1:${PORT}/pair#token=${j.credential ?? j.token}` }));
process.exit(0);
