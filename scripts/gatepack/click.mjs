// Does one click on a thread in the sidebar open it, right after its first run on a new home?
//   click.mjs --exe <app> --resources <dir> --home <name> [--rounds 5]
// Each round is a new start on a new home, step by step as `app.mjs use` does it, with the window's events written down.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";
import { check, cli, connect, dbOf, envOf, environment, finish, mac, makeHome, makeRepo, outDir, query, say, sleep, until } from "./lib.mjs";
import { addressOf, mainWindow, passWelcome, record } from "./window.mjs";
const { values } = parseArgs({ options: { exe: { type: "string" }, resources: { type: "string" }, home: { type: "string" }, rounds: { type: "string", default: "5" } } });
const app = { exe: values.exe, nodeExe: values.exe, resources: values.resources };
const TITLE = "Made-up thread";
const rounds = Number(values.rounds);
const round = async (name) => {
  makeHome(name);
  const repo = makeRepo(name);
  const electron = await _electron.launch({ executablePath: app.exe, args: mac ? ["--use-mock-keychain"] : [], env: envOf(name), timeout: 120_000 });
  const child = electron.process();
  try {
    const page = await mainWindow(electron);
    const info = await until("the server answers", 120, environment);
    await passWelcome(page);
    cli(app, name, ["project", "add", repo]);
    const projectId = query(dbOf(name), "SELECT project_id FROM projection_projects WHERE deleted_at IS NULL")[0].project_id;
    const api = await connect(app, name);
    const threadId = randomUUID();
    await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "thread.create", threadId, projectId, title: TITLE, modelSelection: { instanceId: "mock", model: "echo" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
    for (const [index, text] of ["MSG first made-up message", "MANY 3"].entries()) {
      await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "message.dispatch", threadId, messageId: randomUUID(), text, attachments: [], dispatchMode: { type: "start_immediately" } });
      await until("the made-up agent answers", 90, async () => { const runs = query(dbOf(name), "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ?", threadId); return runs.length === index + 1 && runs.every((run) => run.status === "completed"); });
    }
    api.close();
    const row = page.locator("[data-thread-item]", { hasText: TITLE }).first();
    await row.waitFor({ timeout: 60_000 });
    const before = await addressOf(page);
    await record(page);
    await row.click({ timeout: 15_000 });
    await sleep(4000);
    const after = await addressOf(page);
    const opened = after.includes(threadId);
    const events = await page.evaluate(() => window.gateEvents);
    say(`${info.serverVersion} ${name}: ${before.slice(0, 18)} -> ${after.slice(0, 18)}, one click opened the thread: ${opened}`);
    say("  events:", events.join(" | ").slice(0, 2500));
    if (!opened) {
      await page.screenshot({ path: join(outDir, `${name}-lost.jpg`), type: "jpeg", quality: 45 }).catch(() => {});
      await row.click({ timeout: 15_000 });
      await sleep(3000);
      say("  a second click opened it:", (await addressOf(page)).includes(threadId));
    }
    return opened;
  } finally {
    await Promise.race([electron.close().catch(() => {}), sleep(20_000)]);
    child.kill("SIGKILL");
    await until("port free", 20, async () => !(await environment())).catch((error) => say(error.message));
  }
};
let lost = 0, done = 0;
for (let i = 1; i <= rounds; i += 1) {
  await check(`round ${i} ran`, async () => { if (!(await round(`${values.home}${i}`))) lost += 1; done += 1; });
}
await check("no click was lost", async () => { if (lost > 0 || done < rounds) throw new Error(`${lost} of ${done} clicks were lost`); return `${done} of ${rounds}`; });
finish();
