import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { posixLauncherScript, RuntimeReleaseArchivesPublished } from "../cloud/pinnedRuntime.ts";
import {
  formatCliCommand,
  resolveHostCliCommand,
  resolveRootCliCommand,
  resolveServerInstallation,
  hostShellWord,
} from "./invocation.ts";

it("never suggests package runner commands from cache entry paths", () => {
  for (const entryPath of [
    "/home/theo/.npm/_npx/abc123/node_modules/lecturn/dist/bin.mjs",
    "C:\\Users\\theo\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\lecturn\\dist\\bin.mjs",
    "/home/theo/.cache/pnpm/dlx/abc/node_modules/lecturn/dist/bin.mjs",
    "/home/theo/.local/share/pnpm/.pnpm/dlx/abc/node_modules/lecturn/dist/bin.mjs",
    "C:\\Users\\theo\\AppData\\Local\\pnpm-cache\\dlx\\abc\\node_modules\\lecturn\\dist\\bin.mjs",
    "/home/theo/.bun/install/cache/lecturn@0.0.31/dist/bin.mjs",
    "/tmp/bunx-1000-lecturn@latest/node_modules/lecturn/dist/bin.mjs",
    "C:\\Users\\theo\\AppData\\Local\\Temp\\bunx-0-lecturn@latest\\node_modules\\lecturn\\dist\\bin.mjs",
  ]) {
    assert.equal(
      formatCliCommand({ subcommand: "serve", entryPath, version: "0.0.31" }),
      "lecturn serve",
    );
  }
});

it("never re-suggests a prerelease channel, even for prerelease builds", () => {
  for (const version of [
    "0.0.31-nightly.20260729",
    "0.0.31-preview.20260729.1",
    "0.0.31-foo-preview.20260729.1",
    "0.0.31",
  ]) {
    assert.equal(
      formatCliCommand({
        subcommand: "serve",
        entryPath: "/home/theo/.npm/_npx/abc123/node_modules/lecturn/dist/bin.mjs",
        version,
      }),
      "lecturn serve",
    );
  }
});

it("formats the requested subcommand", () => {
  assert.equal(
    formatCliCommand({
      subcommand: "connect",
      entryPath: "/tmp/bunx-1000-lecturn@latest/node_modules/lecturn/dist/bin.mjs",
      version: "0.0.31",
    }),
    "lecturn connect",
  );
});

it.layer(NodeServices.layer)("root CLI commands", (it) => {
  const rootCommand = (input: {
    readonly node: string;
    readonly entry: string;
    readonly path?: string;
    readonly env?: Record<string, string>;
    readonly executable?: boolean;
    readonly args?: ReadonlyArray<string>;
  }) =>
    resolveRootCliCommand("browser setup", input.args).pipe(
      Effect.provideService(HostProcess.ExecutablePath, input.node),
      Effect.provideService(HostProcess.Arguments, [input.node, input.entry]),
      Effect.provideService(HostProcess.IsExecutable, input.executable ?? false),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: input.path ?? "", ...input.env }),
    );

  const pathWithLecturn = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bin = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(bin, "lecturn"), "#!/bin/sh\n", { mode: 0o755 });
    return bin;
  });

  it.effect("keeps a user-installed Node reachable when the command runs under sudo", () =>
    Effect.gen(function* () {
      const npx = "/home/theo/.npm/_npx/abc/node_modules/lecturn/dist/bin.mjs";
      expect(yield* rootCommand({ node: "/usr/bin/node", entry: npx })).toBe(
        "sudo lecturn browser setup",
      );
      expect(
        yield* rootCommand({ node: "/home/theo/.nvm/versions/node/v24/bin/node", entry: npx }),
      ).toBe('sudo env "PATH=$PATH" lecturn browser setup');
      expect(
        yield* rootCommand({
          node: "/home/theo/.local/node/bin/node",
          entry: "/home/theo/.local/lib/node_modules/lecturn/dist/bin.mjs",
          path: yield* pathWithLecturn,
        }),
      ).toBe('sudo env "PATH=$PATH" lecturn browser setup');
    }),
  );

  it.effect("keeps the arguments, so root runs setup on the same Lecturn home", () =>
    Effect.gen(function* () {
      const args = ["--base-dir", "/srv/lecturn home"];
      expect(
        yield* rootCommand({
          node: "/home/theo/.local/node/bin/node",
          entry: "/home/theo/.local/lib/node_modules/lecturn/dist/bin.mjs",
          path: yield* pathWithLecturn,
          args,
        }),
      ).toBe(`sudo env "PATH=$PATH" lecturn browser setup --base-dir '/srv/lecturn home'`);
      expect(
        yield* rootCommand({
          node: "/opt/lecturn/lecturn",
          entry: "/opt/lecturn/lecturn",
          executable: true,
          args,
        }),
      ).toBe("sudo /opt/lecturn/lecturn browser setup --base-dir '/srv/lecturn home'");
    }),
  );

  it.effect("names this install's launcher when lecturn is not on PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const shim = path.join(home, ".local bin", "lecturn");
      yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
      yield* fs.writeFileString(shim, "#!/bin/sh\n", { mode: 0o755 });
      const desktop = {
        node: "/tmp/.mount_Lecturnabc/lecturn",
        entry: "/tmp/.mount_Lecturnabc/resources/app.asar/apps/server/dist/bin.mjs",
        env: { LECTURN_CLI_PATH: shim },
      };

      expect(yield* rootCommand(desktop)).toBe(`sudo '${shim}' browser setup`);

      // An unrelated `lecturn` on PATH, such as an older npm global, is another install's CLI.
      expect(yield* rootCommand({ ...desktop, path: yield* pathWithLecturn })).toBe(
        `sudo '${shim}' browser setup`,
      );

      // The link the app installs onto PATH leads to its own launcher, so plain `lecturn` is right.
      const linked = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(shim, path.join(linked, "lecturn"));
      expect(yield* rootCommand({ ...desktop, path: linked })).toBe(
        'sudo env "PATH=$PATH" lecturn browser setup',
      );

      expect(
        yield* rootCommand({
          node: "/opt/lecturn/lecturn",
          entry: "/opt/lecturn/lecturn",
          executable: true,
        }),
      ).toBe("sudo /opt/lecturn/lecturn browser setup");

      // A standalone executable started directly (systemd, no launcher) is still this install.
      expect(
        yield* rootCommand({
          node: "/opt/lecturn/lecturn",
          entry: "/opt/lecturn/lecturn",
          executable: true,
          path: yield* pathWithLecturn,
        }),
      ).toBe("sudo /opt/lecturn/lecturn browser setup");

      expect(
        yield* rootCommand({ ...desktop, env: { LECTURN_CLI_PATH: path.join(home, "gone") } }),
      ).toBe('sudo env "PATH=$PATH" lecturn browser setup');
    }),
  );
});

it.layer(NodeServices.layer)("host CLI commands", (it) => {
  it.effect("renders a PowerShell command line on Windows", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const shim = path.join(home, "lecturn.cmd");
      yield* fs.writeFileString(shim, "@echo off\r\n");
      const hostCommand = (platform: NodeJS.Platform, env: Record<string, string>) =>
        resolveHostCliCommand("doctor", ["--base-dir", "C:\\Users\\Jane Doe\\.lecturn"]).pipe(
          Effect.provideService(
            HostProcess.ExecutablePath,
            "C:\\Program Files\\Lecturn\\lecturn.exe",
          ),
          Effect.provideService(HostProcess.Arguments, [
            "C:\\Program Files\\Lecturn\\lecturn.exe",
            "C:\\Program Files\\Lecturn\\resources\\app.asar\\apps\\server\\dist\\bin.mjs",
          ]),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Environment, { PATH: "", ...env }),
        );
      expect((yield* hostCommand("win32", { LECTURN_CLI_PATH: shim })).command).toBe(
        `& "${shim}" doctor "--base-dir" "C:\\Users\\Jane Doe\\.lecturn"`,
      );
      expect((yield* hostCommand("win32", {})).command).toBe(
        'lecturn doctor "--base-dir" "C:\\Users\\Jane Doe\\.lecturn"',
      );
      expect(
        (yield* resolveHostCliCommand("doctor", [
          "--base-dir",
          "C:\\Lecturn\\\u201CArchive\u201D",
        ]).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.Environment, { PATH: "" }),
          Effect.provideService(HostProcess.ExecutablePath, "C:\\lecturn.exe"),
          Effect.provideService(HostProcess.Arguments, ["C:\\lecturn.exe", "C:\\bin.mjs"]),
          Effect.provideService(HostProcess.IsExecutable, false),
        )).command,
      ).toBe('lecturn doctor "--base-dir" "C:\\Lecturn\\\u201C\u201CArchive\u201D\u201D"');
      expect((yield* hostCommand("linux", { LECTURN_CLI_PATH: shim })).command).toMatch(
        / doctor --base-dir 'C:\\Users\\Jane Doe\\\.lecturn'$/,
      );
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "names the absolute path of a lecturn found through a relative PATH entry",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const bin = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(path.join(bin, "lecturn"), "#!/bin/sh\n", { mode: 0o755 });
        const hostCommand = (searchPath: string) =>
          resolveHostCliCommand("doctor").pipe(
            Effect.provideService(HostProcess.ExecutablePath, "/usr/bin/node"),
            Effect.provideService(HostProcess.Arguments, [
              "/usr/bin/node",
              "/opt/lecturn/lib/node_modules/lecturn/dist/bin.mjs",
            ]),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.provideService(HostProcess.Environment, { PATH: searchPath }),
          );

        // A relative entry was searched from this process's directory, unlike the user's shell.
        expect(yield* hostCommand(path.relative(process.cwd(), bin))).toEqual({
          command: `${hostShellWord("linux", path.join(bin, "lecturn"))} doctor`,
          launcher: false,
        });
        // An empty entry makes the shell search its own directory first, wherever that is.
        expect(yield* hostCommand(`:${bin}`)).toEqual({
          command: `${hostShellWord("linux", path.join(bin, "lecturn"))} doctor`,
          launcher: false,
        });
        expect(yield* hostCommand(bin)).toEqual({ command: "lecturn doctor", launcher: false });
      }),
  );
});

it.layer(NodeServices.layer)("manual server installation ownership", (it) => {
  it.effect("names the launcher that started a downloaded runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      // The install script's launcher names ~/.lecturn, which here links to a home elsewhere.
      const executable = path.join(root, "data/lecturn/runtime/versions/1.0.0/lecturn");
      const launcher = path.join(root, "bin/lecturn");
      const copy = path.join(root, "bin/lecturn-copy");
      yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(executable, "", { mode: 0o755 });
      yield* fs.writeFileString(copy, "", { mode: 0o755 });
      yield* fs.symlink(path.join(root, "data/lecturn"), path.join(root, ".lecturn"));
      yield* fs.symlink(path.join(root, ".lecturn/runtime/versions/1.0.0/lecturn"), launcher);
      // Earlier PATH entries hold a directory and a non-executable file named lecturn.
      yield* fs.makeDirectory(path.join(root, "shadow-dir/lecturn"), { recursive: true });
      yield* fs.makeDirectory(path.join(root, "shadow-file"));
      yield* fs.writeFileString(path.join(root, "shadow-file/lecturn"), "");
      const resolve = (
        invokedAs: string,
        { PATH = "shadow-dir:shadow-file:bin", archivesPublished = true } = {},
      ) =>
        resolveServerInstallation.pipe(
          Effect.provideService(HostProcess.ExecutablePath, executable),
          Effect.provideService(HostProcess.IsExecutable, true),
          Effect.provideService(HostProcess.InvokedAs, invokedAs),
          Effect.provideService(HostProcess.WorkingDirectory, root),
          Effect.provideService(HostProcess.Environment, { PATH }),
          Effect.provideService(HostProcess.HomeDirectory, root),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(RuntimeReleaseArchivesPublished, archivesPublished),
        );
      const baseDir = path.join(root, ".lecturn");

      expect(yield* resolve("lecturn")).toEqual({ kind: "lecturn-launcher", launcher, baseDir });
      expect(yield* resolve(launcher)).toEqual({ kind: "lecturn-launcher", launcher, baseDir });
      expect(yield* resolve(executable)).toBeNull();
      expect(yield* resolve(copy)).toBeNull();
      // `lecturn update` refuses until release archives exist, so clients get no command for it.
      expect(yield* resolve(launcher, { archivesPublished: false })).toBeNull();

      // The script launcher execs the runtime by absolute path, so argv0 names the runtime.
      yield* fs.remove(launcher);
      yield* fs.writeFileString(
        launcher,
        posixLauncherScript(path.join(root, ".lecturn/runtime/versions/1.0.0/lecturn")),
        { mode: 0o755 },
      );
      expect(yield* resolve(executable, { PATH: path.join(root, "bin") })).toEqual({
        kind: "lecturn-launcher",
        launcher,
        baseDir,
      });
    }),
  );

  it.effect("leaves npm, runner, and source installs unknown", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      for (const relative of [
        "npm/_npx/hash/node_modules/lecturn/dist/bin.mjs",
        "pnpm/dlx/hash/node_modules/lecturn/dist/bin.mjs",
        ".bun/install/cache/lecturn/dist/bin.mjs",
        "prefix/lib/node_modules/lecturn/dist/bin.mjs",
        "project/apps/server/dist/bin.mjs",
        ".lecturn/runtime/0.0.45/lecturn",
      ]) {
        const entry = path.join(root, relative);
        yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
        yield* fs.writeFileString(entry, "");
        const installation = yield* resolveServerInstallation.pipe(
          Effect.provideService(HostProcess.Arguments, ["node", entry]),
          Effect.provideService(HostProcess.ExecutablePath, entry),
          Effect.provideService(HostProcess.IsExecutable, entry.endsWith("/lecturn")),
          Effect.provideService(HostProcess.Platform, "linux"),
        );
        expect(installation).toBeNull();
      }
    }),
  );
});
