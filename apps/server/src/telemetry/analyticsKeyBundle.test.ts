// @effect-diagnostics nodeBuiltinImport:off -- the bundler API reads and writes a real temporary output directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { build } from "vite-plus/pack";
import { afterEach, assert, it, vi } from "vite-plus/test";

const serverRoot = NodeURL.fileURLToPath(new URL("../..", import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The PostHog keys in AnalyticsService once it is built with the server's own build definition. */
async function bundledKeys(key: string): Promise<ReadonlyArray<string>> {
  // An empty value also hides a key from the developer's own .env file.
  vi.stubEnv("LECTURN_POSTHOG_KEY", key);
  vi.resetModules();
  const { default: serverConfig } = await import("../../vite.config.ts");
  assert.ok(serverConfig.pack && !Array.isArray(serverConfig.pack), "server pack config");
  const outDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lecturn-analytics-key-"));
  try {
    await build({
      ...serverConfig.pack,
      entry: ["src/telemetry/AnalyticsService.ts"],
      deps: { neverBundle: (id: string) => !id.endsWith("/AnalyticsService.ts") },
      config: false,
      cwd: serverRoot,
      outDir,
      sourcemap: false,
      logLevel: "silent",
    });
    const source = await NodeFSP.readFile(NodePath.join(outDir, "AnalyticsService.mjs"), "utf8");
    return source.match(/phc_\w+/g) ?? [];
  } finally {
    await NodeFSP.rm(outDir, { recursive: true, force: true });
  }
}

it("builds without any analytics key when none is configured", async () => {
  assert.deepStrictEqual(await bundledKeys(""), []);
});

it("builds in the configured analytics key", async () => {
  assert.deepStrictEqual(await bundledKeys("phc_made_up_build_key"), ["phc_made_up_build_key"]);
});
