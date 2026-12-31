// How often does the native parts check crash? repeat.mjs --exe <app> --resources <dir> --label <version>
// Counts only. A crash is a result here, not a failed step.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { envOf, here, homeOf, say, win } from "./lib.mjs";

const { values } = parseArgs({ options: { exe: { type: "string" }, resources: { type: "string" }, label: { type: "string" }, times: { type: "string", default: "1" } } });
const home = homeOf("repeat");
mkdirSync(join(home, "lecturn", "userdata"), { recursive: true });
const factor = Number(values.times);
// The parts, how often, and how long the test stays after a terminal has ended. The clean-up of a terminal comes after 0.1 s or 1 s.
const groups = [
  { what: "all parts, as in the check", only: ".", stay: 500, times: 40 },
  { what: "no part, only the end", only: "^none$", stay: 0, times: 20 },
  { what: "terminals, stay 0.5 s", only: "server pty", stay: 500, times: 40 },
  { what: "terminals, stay 2 s", only: "server pty", stay: 2000, times: 20 },
  { what: "file search", only: "server fff", stay: 0, times: 20 },
  { what: "speech", only: "server speech", stay: 0, times: 20 },
  { what: "passkeys, keys, screen", only: "^app |server keyring|server ffi", stay: 0, times: 20 },
];
say("repeat", values.label);
for (const { what, only, stay, times } of groups) {
  const ends = {};
  const started = Date.now();
  for (let i = 0; i < Math.ceil(times * factor); i += 1) {
    const result = spawnSync(values.exe, [join(here, "natives.cjs"), values.resources, only, String(stay)], {
      cwd: home, env: envOf("repeat", { ELECTRON_RUN_AS_NODE: "1" }), encoding: "utf8", timeout: 60_000,
    });
    const code = result.status ?? result.signal ?? result.error?.code;
    const last = (result.stdout ?? "").trim().split(/\r?\n/).at(-1)?.slice(0, 120);
    const end = code === 0 ? "good" : `${typeof code === "number" ? `0x${code.toString(16)}` : code} after "${last}"`;
    ends[end] = (ends[end] ?? 0) + 1;
  }
  say(`${values.label} | ${what} |`, JSON.stringify(ends), `| ${Math.round((Date.now() - started) / 1000)} s`);
}
if (win) {
  const events = spawnSync("powershell", ["-NoProfile", "-Command", "Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Application Error'} -MaxEvents 20 -ErrorAction SilentlyContinue | ForEach-Object { $_.TimeCreated.ToString('HH:mm:ss') + ' ' + ($_.Message -replace '\\s+', ' ') }"], { encoding: "utf8" });
  say("crashes in the Windows event log:", events.stdout?.trim() || "none");
}
