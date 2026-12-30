import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import packageJson from "../../package.json" with { type: "json" };
import { posixLauncherScript } from "../cloud/pinnedRuntime.ts";
import { installCli, isForegroundProcStat, isForegroundPs, offerCliInstall } from "./install.ts";

const VERSION = packageJson.version;

/** A standalone runtime in a temp Lecturn home, started by the npm launcher from an npx cache. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-install-" });
  const runtimeDir = path.join(root, ".lecturn/runtime");
  const executable = path.join(runtimeDir, "versions", VERSION, "lecturn");
  yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
  yield* fs.writeFileString(executable, "");
  const npmPackage = path.join(root, ".npm/_npx/abc/node_modules/lecturn");
  yield* fs.makeDirectory(path.join(npmPackage, "bin"), { recursive: true });
  yield* fs.writeFileString(
    path.join(npmPackage, "package.json"),
    JSON.stringify({ name: "lecturn", version: VERSION }),
  );
  const binDir = path.join(root, "bin");
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>, env: NodeJS.ProcessEnv = {}) =>
    effect.pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.HomeDirectory, root),
      Effect.provideService(HostProcess.IsExecutable, true),
      Effect.provideService(HostProcess.ExecutablePath, executable),
      Effect.provideService(HostProcess.Environment, {
        PATH: "/usr/bin",
        SHELL: "/bin/zsh",
        LECTURN_INSTALL_BIN_DIR: binDir,
        LECTURN_NPM_LAUNCHER_PATH: path.join(npmPackage, "bin/lecturn.mjs"),
        ...env,
      }),
    );
  return { root, npmPackage, runtimeDir, executable, link: path.join(binDir, "lecturn"), provide };
});

it.layer(NodeServices.layer)("lecturn install", (it) => {
  it.effect("installs the running runtime, records it, and never replaces another lecturn", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, runtimeDir, executable, link, provide } = yield* setup;

      const older = path.join(runtimeDir, "versions/0.0.1/lecturn");
      yield* fs.makeDirectory(path.dirname(link), { recursive: true });
      yield* fs.symlink(older, link);
      const installed = yield* provide(installCli());
      assert.equal(yield* fs.readFileString(link), posixLauncherScript(executable));
      assert.isFalse(installed.onPath);
      assert.include(installed.pathCommand, "$HOME/bin");

      // A link written through a symlinked Lecturn home is still ours.
      const alias = path.join(root, "alias");
      yield* fs.symlink(path.join(root, ".lecturn"), alias);
      yield* fs.remove(link);
      yield* fs.symlink(path.join(alias, "runtime/versions", VERSION, "lecturn"), link);
      const onPath = yield* provide(installCli(), { PATH: `/usr/bin:${path.join(root, "bin")}/` });
      assert.isTrue(onPath.onPath);
      // Another lecturn earlier on PATH still runs first, so `lecturn` would not run this one.
      const binDir = path.join(root, "bin");
      const otherBin = path.join(root, "other-bin");
      yield* fs.makeDirectory(otherBin);
      yield* fs.writeFileString(path.join(otherBin, "lecturn"), "", { mode: 0o755 });
      const installIn = (cwd: string, PATH: string) =>
        provide(installCli().pipe(Effect.provideService(HostProcess.WorkingDirectory, cwd)), {
          PATH,
        });
      const assertShadowed = (result: Effect.Success<ReturnType<typeof installCli>>) => {
        assert.isFalse(result.onPath);
        assert.equal(result.shadowedBy, path.join(otherBin, "lecturn"));
        assert.isUndefined(result.pathCommand);
      };
      assertShadowed(yield* provide(installCli(), { PATH: `${otherBin}:${binDir}` }));
      // Relative and empty entries resolve against the working directory.
      assertShadowed(yield* installIn(root, `other-bin:${binDir}`));
      assertShadowed(yield* installIn(otherBin, `:${binDir}`));
      // An empty PATH is not the working directory.
      const offPath = yield* installIn(otherBin, "");
      assert.isUndefined(offPath.shadowedBy);
      assert.isDefined(offPath.pathCommand);
      // A symlink to binDir, or a relative entry to it that wins first, is this install.
      yield* fs.remove(alias);
      yield* fs.symlink(binDir, alias);
      for (const pathEnv of [`${alias}:${otherBin}`, `bin:other-bin:${binDir}`]) {
        const installedOnPath = yield* installIn(root, pathEnv);
        assert.isTrue(installedOnPath.onPath);
        assert.isUndefined(installedOnPath.shadowedBy);
      }
      yield* fs.remove(alias);
      yield* fs.remove(path.join(otherBin, "lecturn"));
      yield* fs.makeDirectory(path.join(otherBin, "lecturn"));
      const directory = yield* provide(installCli(), {
        PATH: `${otherBin}:${path.join(root, "bin")}`,
      });
      assert.isTrue(directory.onPath);
      assert.isUndefined(directory.shadowedBy);
      const recorded = yield* fs.readFileString(path.join(runtimeDir, "launchers"));
      assert.equal(recorded, `\n${yield* fs.realPath(path.join(root, "bin"))}/lecturn\n`);

      yield* fs.remove(link);
      yield* fs.writeFileString(link, "#!/bin/sh\n");
      const error = yield* provide(installCli()).pipe(Effect.flip);
      assert.include(error.message, "Another lecturn is already at");
      assert.equal(yield* fs.readFileString(link), "#!/bin/sh\n");

      // Only `<version>/lecturn` is ours, not another program inside a version.
      yield* fs.remove(link);
      yield* fs.symlink(path.join(runtimeDir, "versions/0.0.1/node"), link);
      const sibling = yield* provide(installCli()).pipe(Effect.flip);
      assert.include(sibling.message, "Another lecturn is already at");
      // This home's desktop launcher is replaced, as install.sh does.
      yield* fs.remove(link);
      yield* fs.symlink(path.join(root, ".lecturn/bin/lecturn"), link);
      yield* provide(installCli());
      assert.equal(yield* fs.readFileString(link), posixLauncherScript(executable));

      // A script an earlier install wrote is ours too.
      yield* fs.writeFileString(link, posixLauncherScript(older));
      yield* provide(installCli());
      assert.equal(yield* fs.readFileString(link), posixLauncherScript(executable));

      // An empty spot is created exclusively: a file that appears first is kept.
      yield* fs.remove(link);
      const racing = installCli().pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          link: (from, to) =>
            fs
              .writeFileString(to, "#!/bin/sh\necho raced\n")
              .pipe(Effect.andThen(fs.link(from, to))),
        }),
      );
      assert.include((yield* provide(racing).pipe(Effect.flip)).message, "Could not write");
      assert.equal(yield* fs.readFileString(link), "#!/bin/sh\necho raced\n");
      yield* fs.remove(link);

      // Windows writes a lecturn.cmd: only over its own, and only for paths cmd can run.
      const shim = path.join(root, "bin", "lecturn.cmd");
      const windows = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        provide(effect.pipe(Effect.provideService(HostProcess.Platform, "win32")));
      const desktopShim =
        '@echo off\r\nrem Written by Lecturn\r\n"C:\\Lecturn\\Lecturn.exe" "x" %*\r\n';
      yield* fs.writeFileString(shim, desktopShim);
      const foreignShim = yield* windows(installCli()).pipe(Effect.flip);
      assert.include(foreignShim.message, "Another lecturn is already at");
      assert.equal(yield* fs.readFileString(shim), desktopShim);
      // A user's wrapper that also runs a managed lecturn.exe is still theirs.
      const wrapper = `@echo off\r\nset FOO=1\r\n"${path.join(runtimeDir, "versions/0.0.1/lecturn.exe")}" %*`;
      yield* fs.writeFileString(shim, wrapper);
      yield* windows(installCli()).pipe(Effect.flip);
      assert.equal(yield* fs.readFileString(shim), wrapper);
      // A dangling symlink is not free; writing through it would land outside the bin folder.
      const elsewhere = path.join(root, "elsewhere.cmd");
      yield* fs.remove(shim);
      yield* fs.symlink(elsewhere, shim);
      yield* windows(installCli()).pipe(Effect.flip);
      assert.isFalse(yield* fs.exists(elsewhere));
      yield* fs.remove(shim);
      yield* fs.writeFileString(
        shim,
        `@echo off\r\n"${path.join(runtimeDir, "versions/0.0.1/lecturn.exe")}" %*`,
      );
      const windowsInstalled = yield* windows(installCli());
      assert.equal(yield* fs.readFileString(shim), `@echo off\r\n"${executable}" %*`);
      // A PowerShell command for this window; the saved PATH is left to the user.
      assert.equal(windowsInstalled.pathCommand, `$env:Path += ';${path.join(root, "bin")}'`);
      const unrunnable = yield* windows(
        installCli().pipe(
          Effect.provideService(
            HostProcess.ExecutablePath,
            path.join(runtimeDir, "versions/100%/lecturn"),
          ),
        ),
      ).pipe(Effect.flip);
      assert.include(unrunnable.message, "has % or non-ASCII characters");
    }),
  );

  it.effect(
    "never offers to install the lecturn command, since its npm package is no launcher",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, npmPackage, runtimeDir, link, provide } = yield* setup;
        let asked = 0;
        const offer = (
          answer: boolean | undefined | Effect.Effect<boolean>,
          options: {
            readonly args?: ReadonlyArray<string>;
            readonly env?: NodeJS.ProcessEnv;
            readonly interactive?: boolean;
            readonly foreground?: boolean;
          } = {},
        ) =>
          provide(
            offerCliInstall({
              args: options.args ?? ["connect"],
              interactive: options.interactive ?? true,
              foreground: Effect.succeed(options.foreground ?? true),
              confirm: Effect.andThen(
                Effect.sync(() => (asked += 1)),
                Effect.isEffect(answer) ? answer : Effect.succeed(answer),
              ),
            }),
            options.env,
          );

        // Scripts, CI, sudo, dumb terminals, background jobs, and help never ask.
        yield* offer(false, { interactive: false });
        yield* offer(false, { env: { CI: "true" } });
        yield* offer(false, { env: { SUDO_USER: "theo" } });
        yield* offer(false, { env: { TERM: "dumb" } });
        yield* offer(false, { env: { npm_config_yes: "true" } });
        yield* offer(false, { args: ["--completions", "zsh"] });
        yield* offer(false, { foreground: false });
        yield* offer(false, { args: ["connect", "--help"] });
        yield* offer(false, { args: ["--log-level", "debug", "install"] });
        yield* offer(false, { args: ["status", "--json"] });
        yield* offer(false, { args: ["up", "--yes"] });
        yield* offer(false, { args: ["status", "--json=true"] });
        const globalBin = path.join(root, "global-bin");
        yield* fs.makeDirectory(globalBin);
        yield* fs.writeFileString(path.join(globalBin, "lecturn"), "");
        yield* offer(false, { env: { PATH: globalBin } });
        assert.equal(asked, 0);
        assert.isFalse(yield* fs.exists(link));

        // Lecturn's npm package is no launcher (`resolveEntryPath`), so even an npx run with its
        // variable set never asks, writes no decline record, and links nothing.
        const npxBin = path.join(npmPackage, "../.bin");
        yield* fs.makeDirectory(npxBin, { recursive: true });
        yield* fs.writeFileString(path.join(npxBin, "lecturn"), "");
        assert.isTrue(yield* offer(true, { env: { PATH: npxBin } }));
        assert.isTrue(yield* offer(true));
        assert.equal(asked, 0);
        assert.isFalse(yield* fs.exists(link));
        assert.isFalse(yield* fs.exists(path.join(runtimeDir, "install-prompt-declined")));
      }).pipe(Effect.scoped),
  );

  it.effect("reads the terminal's foreground group from /proc and ps", () =>
    Effect.sync(() => {
      // The command name can hold spaces and parentheses.
      const stat = (pgrp: number, tpgid: number) =>
        `4242 (lecturn (serve) x) S 100 ${pgrp} 100 34816 ${tpgid} 4194560 0 0`;
      assert.isTrue(isForegroundProcStat(stat(4242, 4242)));
      assert.isFalse(isForegroundProcStat(stat(4242, 4300)));
      assert.isFalse(isForegroundProcStat(stat(4242, -1)));
      assert.isFalse(isForegroundProcStat(""));
      assert.isTrue(isForegroundPs("  4242  4242\n"));
      assert.isFalse(isForegroundPs(" 4300  4242\n"));
      assert.isFalse(isForegroundPs("   -1  4242\n"));
      assert.isFalse(isForegroundPs(""));
    }),
  );
});
