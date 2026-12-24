#!/usr/bin/env node
// Applies the Windows payload file budget from any host, so a dependency that adds loose files
// fails a pull request instead of the release build. Stages the real win32-x64 server sidecar and
// the real compile cache; the files outside the server are a fixed count.

import * as HostProcess from "@lecturn/shared/HostProcess";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";

import serverPackageJson from "../apps/server/package.json" with { type: "json" };
import {
  describePayloadFileGroups,
  listPayloadFiles,
  readWorkspaceConfig,
  runCommand,
  stageWindowsServerSidecar,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_PAYLOAD_FILES_OUTSIDE_SERVER,
  WindowsPackagedPayloadValidationError,
} from "./build-desktop-artifact.ts";
import { selectCliRuntimeExternalDependencies } from "./lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "./lib/resolve-catalog.ts";

const checkWindowsPayload = Effect.fn("checkWindowsPayload")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const serverDir = path.join(repoRoot, "apps/server");
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "lecturn-windows-payload-" })
    .pipe(Effect.flatMap(fs.realPath));

  // The cache generator reads app.asar as a directory here; host addons resolve through the link.
  const cacheResources = path.join(root, "cache-resources");
  const bundledServerDir = path.join(cacheResources, "app.asar/apps/server");
  const serverDistDir = path.join(bundledServerDir, "dist");
  yield* fs.makeDirectory(bundledServerDir, { recursive: true });
  yield* fs.symlink(
    path.join(serverDir, "node_modules"),
    path.join(bundledServerDir, "node_modules"),
  );
  yield* runCommand(
    ChildProcess.make("vp", ["pack", "--out-dir", serverDistDir], { cwd: serverDir }),
    { label: "vp pack (server)", verbose: false },
  );
  const cacheModule = yield* path.toFileUrl(
    path.join(repoRoot, "scripts/lib/server-compile-cache.ts"),
  );
  // The server's modules read their environment at import, so give them an empty home and, as the
  // packaging hook does, none of the caller's Node or Lecturn settings.
  const inheritedEnv = Object.fromEntries(
    Object.entries(yield* HostProcess.Environment).filter(
      ([name]) => !name.startsWith("NODE_") && !name.startsWith("LECTURN_"),
    ),
  );
  yield* runCommand(
    ChildProcess.make(
      yield* HostProcess.ExecutablePath,
      [
        "--input-type=module",
        "--eval",
        `const { generatePreparedServerCache } = await import(process.argv[1]);
         await generatePreparedServerCache(process.argv[2]);
         process.exit(0);`,
        cacheModule.href,
        cacheResources,
      ],
      {
        cwd: root,
        env: { ...inheritedEnv, LECTURN_HOME: path.join(root, "home") },
        extendEnv: false,
      },
    ),
    { label: "server compile cache", verbose: false },
  );

  const workspace = yield* readWorkspaceConfig();
  const catalog = workspace.catalog ?? {};
  const asarPath = path.join(root, "resources/server.asar");
  yield* stageWindowsServerSidecar({
    stageRoot: path.join(root, "stage"),
    repoRoot,
    serverDistDir,
    arch: "x64",
    appVersion: serverPackageJson.version,
    runtimeExternalDependencies: selectCliRuntimeExternalDependencies(
      resolveCatalogDependencies(serverPackageJson.dependencies, catalog, "apps/server"),
    ),
    fffNodeVersion: serverPackageJson.dependencies["@ff-labs/fff-node"],
    allowBuilds: workspace.allowBuilds ?? {},
    patchedDependencies: workspace.patchedDependencies ?? {},
    overrides: resolveCatalogDependencies(workspace.overrides ?? {}, catalog, "apps/desktop"),
    asarPath,
    verbose: false,
  });

  const natives = yield* listPayloadFiles(`${asarPath}.unpacked`);
  const cacheFiles = yield* listPayloadFiles(path.join(cacheResources, "server-compile-cache"));
  const serverFiles = [
    ...natives.map((file) => `resources/server.asar.unpacked/${file}`),
    ...cacheFiles.map((file) => `resources/server-compile-cache/${file}`),
  ];
  const fileCount = serverFiles.length + WINDOWS_PAYLOAD_FILES_OUTSIDE_SERVER;
  const fileGroups = `${String(WINDOWS_PAYLOAD_FILES_OUTSIDE_SERVER)} outside the server, ${describePayloadFileGroups(serverFiles)}`;
  if (fileCount > WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "file-limit-exceeded",
      packagedAppDir: root,
      fileCount,
      fileLimit: WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
      fileGroups,
    });
  }
  yield* Effect.log(
    `[windows-payload] ${String(fileCount)} of ${String(WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT)} files. ${fileGroups}.`,
  );
});

checkWindowsPayload().pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain);
