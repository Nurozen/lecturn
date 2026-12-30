const { createRequire } = require("node:module");
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const resources = process.argv[2];
const win = process.platform === "win32";
const app = createRequire(join(resources, "app.asar", "package.json"));
const sidecar = existsSync(join(resources, "server.asar"));
const serverRoot = join(resources, sidecar ? "server.asar" : "app.asar");
const server = createRequire(join(serverRoot, "package.json"));
const pty = (useConptyDll) => new Promise((resolve, reject) => {
  let out = "";
  const [file, args] = win ? ["cmd.exe", ["/c", "echo pty-ok"]] : ["/bin/sh", ["-c", "echo pty-ok"]];
  const child = server("node-pty").spawn(file, args, win ? { useConptyDll } : {});
  child.onData((data) => { out += data; });
  child.onExit(() => setTimeout(() => out.includes("pty-ok") ? resolve("ok") : reject(new Error(out)), 500));
  setTimeout(() => reject(new Error("timeout: " + out)), 20000);
});
const fn = (value) => { if (typeof value !== "function") throw new Error("not a function"); return "ok"; };
const checks = {
  "app keyring": () => fn(app("@napi-rs/keyring").Entry),
  "app ffi-rs": () => fn(app("ffi-rs").load),
  "app xa11y App": () => fn(app("@crowecawcaw/xa11y").App),
  "app xa11y screenshot": () => fn(app("@crowecawcaw/xa11y").screenshot),
  "server keyring": () => fn(server("@napi-rs/keyring").Entry),
  "server ffi-rs": () => fn(server("ffi-rs").load),
  "server pty": () => pty(false),
  "server fff async": async () => {
    const { FileFinder } = server("@ff-labs/fff-node");
    const base = mkdtempSync(join(tmpdir(), "fff-probe-"));
    for (const dir of ["alpha", "\u65e5\u672c\u8a9e"]) { mkdirSync(join(base, dir)); writeFileSync(join(base, dir, "one.ts"), "marker\n"); }
    const unwrap = (result) => { if (!result.ok) throw new Error(result.error); return result.value; };
    const finder = unwrap(FileFinder.create({ basePath: base, disableWatch: true, disableMmapCache: true }));
    try {
      if (!unwrap(await finder.waitForIndexReady(10000))) throw new Error("index not ready");
      unwrap(await finder.getScanProgressAsync());
      const files = unwrap(await finder.fileSearchAsync("", { pageSize: 10 })).items.length;
      const lines = unwrap(await finder.grepAsync("marker", { mode: "plain", pageSize: 10 })).items.length;
      if (files !== 2 || lines !== 2) throw new Error(`files ${files}, lines ${lines}`);
      return `files ${files}, lines ${lines}`;
    } finally { await finder.destroy(); }
  },
  "server speech": () => {
    const speech = server(join(serverRoot, "node_modules", "transcribe-cpp", "dist", "index.js"));
    const name = win ? "transcribe.dll" : process.platform === "darwin" ? "libtranscribe.dylib" : "libtranscribe.so";
    process.env.TRANSCRIBE_LIBRARY = join(speech.artifactDir().replace(/\.asar([\\/])/g, ".asar.unpacked$1"), name);
    return JSON.stringify(speech.getAvailableBackends());
  },
};
if (win) {
  checks["server pty bundled conpty"] = () => pty(true);
  checks["app passkeys"] = () => {
    if (!app("@clerk/electron-passkeys").isAvailable()) throw new Error("unavailable");
    return "ok";
  };
}
(async () => {
  let failed = 0;
  for (const [name, check] of Object.entries(checks)) {
    try { console.log("PROBE", name, await check()); }
    catch (error) { failed += 1; console.log("PROBE FAILED", name, error); }
  }
  for (const file of process.report.getReport().sharedObjects)
    if (/asar\.unpacked/.test(file)) console.log("loaded", file.replace(resources, ""));
  process.exit(failed ? 1 : 0);
})();
