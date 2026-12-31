// Capture-only (not for merge), F9 start job: runs one side's three showcase servers from its own sources, without an app.
// node scripts/capture-servers.ts <folder>. Writes servers.json when they are up; for a file "pair-<n>" it answers with
// fresh pairing addresses in "pair-<n>.json"; ends when the file "stop" appears.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import NodeProcess from "node:process";
import type * as NodeChildProcess from "node:child_process";

import {
  buildShowcasePairingUrl,
  issuePairingCredential,
  startShowcaseEnvironments,
  stopProcess,
} from "./mobile-showcase.ts";

const folder = NodePath.resolve(NodeProcess.argv[2] ?? "");
const servers: NodeChildProcess.ChildProcess[] = [];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  // A slow hosted Mac can miss the minute that each server has to come up; then all three start anew.
  let environments: Awaited<ReturnType<typeof startShowcaseEnvironments>> = [];
  for (let attempt = 1; environments.length === 0; attempt += 1) {
    try {
      environments = await startShowcaseEnvironments(NodePath.join(folder, `root-${attempt}`), (server) => servers.push(server));
    } catch (error) {
      NodeProcess.stdout.write(`SERVERS attempt ${attempt}: ${String(error)}\n`);
      await Promise.all(servers.splice(0).map((server) => stopProcess(server)));
      if (attempt === 4) throw error;
    }
  }
  const list = environments.map(({ label, port, baseDir, environmentId }) => ({ label, port, baseDir, environmentId }));
  await NodeFSP.writeFile(NodePath.join(folder, "servers.json"), JSON.stringify(list, null, 1));
  NodeProcess.stdout.write(`SERVERS up ${list.map((item) => `${item.label}:${item.port}`).join(", ")}\n`);
  const answered = new Set<string>();
  for (;;) {
    const names = await NodeFSP.readdir(folder);
    if (names.includes("stop")) return;
    for (const name of names) {
      if (!/^pair-\d+$/.test(name) || answered.has(name)) continue;
      answered.add(name);
      try {
        const urls = await Promise.all(
          environments.map(async ({ baseDir, port }) => buildShowcasePairingUrl("127.0.0.1", port, await issuePairingCredential(baseDir))),
        );
        await NodeFSP.writeFile(NodePath.join(folder, `${name}.tmp`), JSON.stringify(urls));
        await NodeFSP.rename(NodePath.join(folder, `${name}.tmp`), NodePath.join(folder, `${name}.json`));
      } catch (error) {
        NodeProcess.stdout.write(`SERVERS ${name} failed: ${String(error)}\n`);
        answered.delete(name);
        await wait(2_000);
      }
    }
    await wait(250);
  }
}

await main()
  .catch((error: unknown) => {
    NodeProcess.stdout.write(`SERVERS failed: ${String(error)}\n`);
    NodeProcess.exitCode = 1;
  })
  .finally(async () => {
    await Promise.all(servers.map((server) => stopProcess(server)));
  });
NodeProcess.exit();
