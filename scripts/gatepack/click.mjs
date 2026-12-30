// Does one click on a thread in the sidebar open it? click.mjs --exe <app> --resources <dir> --home <name>
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";
import { PORT, check, cli, connect, dbOf, envOf, environment, finish, mac, makeHome, makeRepo, outDir, query, say, sleep, until, win } from "./lib.mjs";
import { clickStudy, passWelcome } from "./window.mjs";
const { values } = parseArgs({ options: { exe: { type: "string" }, resources: { type: "string" }, home: { type: "string" } } });
const name = values.home;
const app = { exe: values.exe, nodeExe: values.exe, resources: values.resources };
const TITLE = "Made-up thread";
makeHome(name);
const repo = makeRepo(name);
const electron = await _electron.launch({ executablePath: app.exe, args: mac ? ["--use-mock-keychain"] : [], env: envOf(name), timeout: 120_000 });
const page = await electron.firstWindow({ timeout: 120_000 });
try {
  const info = await until("the server answers", 120, environment);
  say("version", info.serverVersion);
  await passWelcome(page);
  cli(app, name, ["project", "add", repo]);
  const projectId = query(dbOf(name), "SELECT project_id FROM projection_projects WHERE deleted_at IS NULL")[0].project_id;
  const api = await connect(app, name);
  const threadId = randomUUID();
  await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "thread.create", threadId, projectId, title: TITLE, modelSelection: { instanceId: "mock", model: "echo" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
  await api.must("orchestration.dispatchCommand", { commandId: randomUUID(), createdBy: "user", creationSource: "web", type: "message.dispatch", threadId, messageId: randomUUID(), text: "MSG first made-up message", attachments: [], dispatchMode: { type: "start_immediately" } });
  await sleep(4000);
  await check("one click by the test tool opens the thread, 4 of 4", async () => {
    const lost = await clickStudy(page, TITLE, { rounds: 4, say, name: "tool", press: (row) => row.click({ timeout: 15_000 }) });
    if (lost > 0) throw new Error(`${lost} of 4 clicks were lost`);
  });
  await page.screenshot({ path: join(outDir, `${name}-click-tool.jpg`), type: "jpeg", quality: 45 }).catch(() => {});
  if (win) {
    // The computer's own mouse: the way a person clicks, through Windows and not through the debugger.
    const press = async (row) => {
      await electron.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.show(); window.focus(); });
      await sleep(800);
      const box = await row.boundingBox();
      const point = await electron.evaluate(({ BrowserWindow, screen }, at) => { const area = BrowserWindow.getAllWindows()[0].getContentBounds(); return screen.dipToScreenPoint({ x: Math.round(area.x + at.x), y: Math.round(area.y + at.y) }); }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      const script = `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);' -Name M -Namespace G; [void][G.M]::SetCursorPos(${point.x}, ${point.y}); Start-Sleep -Milliseconds 400; [G.M]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80; [G.M]::mouse_event(4,0,0,0,[UIntPtr]::Zero)`;
      const result = spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });
      if (result.status !== 0) say("the mouse did not work:", result.stderr.slice(0, 400));
    };
    await check("one click by the computer's mouse opens the thread, 4 of 4", async () => {
      const lost = await clickStudy(page, TITLE, { rounds: 4, say, name: "mouse", press });
      if (lost > 0) throw new Error(`${lost} of 4 clicks were lost`);
    });
    await page.screenshot({ path: join(outDir, `${name}-click-mouse.jpg`), type: "jpeg", quality: 45 }).catch(() => {});
  }
  api.close();
} finally {
  await Promise.race([electron.close().catch(() => {}), sleep(30_000)]);
  electron.process().kill("SIGKILL");
  await until("port free", 20, async () => !(await environment())).catch((error) => say(error.message));
}
say("port", PORT, "is free again");
finish();
