// Stops the one server that stage2.mjs started, by the number it wrote down, after a look whether that number is
// still a server on this run's own scratch home.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { HOME, WORK, stopServer } from "./lib.mjs";
const f = path.join(WORK, "server.pid");
if (!fs.existsSync(f)) {
  console.log("no server");
} else {
  const pid = Number(fs.readFileSync(f, "utf8"));
  const command = cp.spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  if (command.includes(`serve --base-dir ${HOME} `)) console.log(`server ${pid}`, await stopServer(pid));
  else console.log(`${pid} is not our server, left alone`);
}
