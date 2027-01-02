// @effect-diagnostics nodeBuiltinImport:off - Reads spy on native lstat, and a lock holder is killed hard.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@lecturn/shared/HostProcess";
import { symlinksSupported } from "@lecturn/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { makeFindServerFolder, makeHoldsServerFiles } from "./serverInternalPaths.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return { ...actual, lstat: vi.fn(actual.lstat) };
});

const FORCES = [false, true] as const;

/** A home inside a repository, with the check of the server that runs there. */
const makeHome = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const top = yield* fileSystem.makeTempDirectoryScoped({ prefix: "server-files-" });
  const repository = path.join(top, "repository");
  const home = path.join(repository, "home");
  const check = (baseDir = home) =>
    makeHoldsServerFiles.pipe(
      Effect.map(
        (why): ((...input: Parameters<typeof why>) => Effect.Effect<boolean>) =>
          (...input) =>
            Effect.map(why(...input), (reason) => reason !== null),
      ),
      Effect.provide(ServerConfig.layerTest(top, baseDir)),
    );
  const makeDirectory = (...names: ReadonlyArray<string>) => {
    const folder = path.join(top, ...names);
    return fileSystem.makeDirectory(folder, { recursive: true }).pipe(Effect.as(folder));
  };
  const holds = yield* check();
  return { top, repository, home, check, holds, makeDirectory, fileSystem, path };
});

const layer = NodeServices.layer;

describe("holdsServerFiles for this server", () => {
  it.effect("keeps a folder that is, holds or lies in the state folder", () =>
    Effect.gen(function* () {
      const { top, repository, home, holds, makeDirectory, path } = yield* makeHome;
      const inside = yield* makeDirectory("repository", "home", "userdata", "themes");
      for (const force of FORCES)
        for (const folder of [top, repository, home, path.join(home, "userdata"), inside, "/"])
          expect([folder, yield* holds(folder, { force })]).toEqual([folder, true]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("lets folders beside the state folder go", () =>
    Effect.gen(function* () {
      const { holds, makeDirectory, home, path } = yield* makeHome;
      for (const folder of [
        yield* makeDirectory("repository", "home", "worktrees", "project", "task"),
        yield* makeDirectory("repository", "home", "userdata-old"),
        yield* makeDirectory("other"),
        path.join(home, "missing"),
        path.join(home, "missing", "below"),
        path.join(home, "userdata", "missing"),
      ])
        expect([folder, yield* holds(folder, { force: false })]).toEqual([folder, false]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.skipIf(!symlinksSupported)("follows links to and on the way to the state folder", () =>
    Effect.gen(function* () {
      const { top, home, check, makeDirectory, fileSystem, path } = yield* makeHome;
      // The home is named through a link that lies in another folder.
      const checkout = yield* makeDirectory("checkout");
      const homeLink = path.join(checkout, "home");
      yield* fileSystem.symlink(home, homeLink);
      const holds = yield* check(homeLink);
      const alias = path.join(top, "alias");
      yield* fileSystem.symlink(path.join(top, "repository"), alias);
      for (const folder of [checkout, homeLink, home, alias, path.join(alias, "home", "userdata")])
        expect([folder, yield* holds(folder, { force: true })]).toEqual([folder, true]);

      // Deleting a folder that only links to the home leaves the home alone.
      const linking = yield* makeDirectory("linking");
      yield* fileSystem.symlink(home, path.join(linking, "home"));
      yield* fileSystem.symlink(".", path.join(linking, "self"));
      const broken = path.join(top, "broken");
      yield* fileSystem.symlink(path.join(top, "nowhere"), broken);
      for (const folder of [linking, path.join(linking, "self"), broken])
        expect([folder, yield* holds(folder, { force: false })]).toEqual([folder, false]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps everything that is there while the state folder is not at its place", () =>
    Effect.gen(function* () {
      const { top, home, holds, makeDirectory, fileSystem, path } = yield* makeHome;
      const other = yield* makeDirectory("other");
      const find = yield* makeFindServerFolder.pipe(
        Effect.provide(ServerConfig.layerTest(top, home)),
      );
      yield* fileSystem.rename(path.join(home, "userdata"), path.join(other, "moved"));
      expect(yield* find([other], { force: true })).toEqual({
        path: other,
        reason: "cannot be checked because Lecturn cannot find its own data folder",
      });
      for (const force of FORCES) {
        expect(yield* holds(other, { force })).toBe(true);
        expect(yield* holds(path.join(top, "missing"), { force })).toBe(false);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("knows the folder in another letter case", () =>
    Effect.gen(function* () {
      const { top, holds, fileSystem, path } = yield* makeHome;
      const other = path.join(top, "REPOSITORY");
      if (!(yield* fileSystem.exists(other))) return;
      expect(yield* holds(other, { force: true })).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("knows the folder by a second real path", () =>
    Effect.gen(function* () {
      const { repository, holds, fileSystem, path } = yield* makeHome;
      // macOS serves one volume below two folders; realpath keeps whichever was asked for.
      const second = path.join("/System/Volumes/Data", yield* fileSystem.realPath(repository));
      if (!(yield* fileSystem.exists(second))) return;
      expect(yield* holds(second, { force: true })).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps a folder that is there although its path cannot be followed", () =>
    Effect.gen(function* () {
      const { top, home, makeDirectory, fileSystem, path } = yield* makeHome;
      const find = yield* makeFindServerFolder.pipe(
        Effect.provide(ServerConfig.layerTest(top, home)),
      );
      const other = yield* makeDirectory("way", "other");
      const { lstat } = yield* Effect.promise(() =>
        vi.importActual<typeof NodeFSP>("node:fs/promises"),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi
            .mocked(NodeFSP.lstat)
            .mockImplementation(((target: string, options: never) =>
              target.endsWith("way")
                ? Promise.reject(Object.assign(new Error("missing"), { code: "ENOENT" }))
                : lstat(target, options)) as never),
        ),
        () => Effect.sync(() => vi.mocked(NodeFSP.lstat).mockImplementation(lstat)),
      );
      const reason =
        "cannot be checked because Lecturn cannot follow this path to it (use the folder's usual path)";
      const names = [other];
      // macOS opens a folder by its numbers, but the folders above that name do not exist.
      const { dev, ino } = yield* Effect.promise(() => lstat(home));
      const byNumber = `/.vol/${dev}/${ino}`;
      if (yield* fileSystem.exists(byNumber)) names.push(byNumber);
      for (const force of FORCES) {
        for (const name of names)
          expect(yield* find([name], { force })).toEqual({ path: name, reason });
        expect(yield* find([path.join(top, "way", "missing")], { force })).toBeNull();
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps a folder whose path cannot be read", () =>
    Effect.gen(function* () {
      const { holds, makeDirectory } = yield* makeHome;
      const folder = yield* makeDirectory("other");
      const { lstat } = yield* Effect.promise(() =>
        vi.importActual<typeof NodeFSP>("node:fs/promises"),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi
            .mocked(NodeFSP.lstat)
            .mockImplementation(((target: string, options: never) =>
              target.endsWith("other")
                ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }))
                : lstat(target, options)) as never),
        ),
        () => Effect.sync(() => vi.mocked(NodeFSP.lstat).mockImplementation(lstat)),
      );
      expect(yield* holds(folder, { force: true })).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("holdsServerFiles for a worktree", () => {
  it.effect("finds this server's home in it, mounted from there to another place", () =>
    Effect.gen(function* () {
      const { top, makeDirectory, path } = yield* makeHome;
      const worktree = yield* makeDirectory("worktree");
      const home = yield* makeDirectory("worktree", "home");
      const state = yield* makeDirectory("worktree", "home", "userdata");
      // The system gives the same numbers for both places.
      const mounted = yield* makeDirectory("mounted");
      const holds = yield* makeHoldsServerFiles.pipe(
        Effect.provide(ServerConfig.layerTest(top, mounted)),
      );
      const { lstat } = yield* Effect.promise(() =>
        vi.importActual<typeof NodeFSP>("node:fs/promises"),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi
            .mocked(NodeFSP.lstat)
            .mockImplementation(((target: string, options: never) =>
              lstat(target.replace(mounted, home), options)) as never),
        ),
        () => Effect.sync(() => vi.mocked(NodeFSP.lstat).mockImplementation(lstat)),
      );
      yield* holdServerOwnershipLock(path.join(state, "server-runtime.json"));
      for (const force of FORCES) {
        expect(yield* holds(home, { force })).toBe("holds Lecturn's own files");
        expect(yield* holds(worktree, { force, worktrees: [worktree] })).toBe(
          "holds Lecturn's own files",
        );
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("lets only its own dev home go without force once that server has stopped", () =>
    Effect.gen(function* () {
      const { top, home, makeDirectory, fileSystem, path } = yield* makeHome;
      const holds = yield* makeHoldsServerFiles.pipe(
        Effect.provide(ServerConfig.layerTest(top, home)),
      );
      const worktree = yield* makeDirectory("worktree");
      const look = (force: boolean) => holds(worktree, { force, worktrees: [worktree] });
      const held = "holds Lecturn's own files";
      const ownDevHome = yield* makeDirectory("worktree", ".lecturn", "dev");
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* holdServerOwnershipLock(path.join(ownDevHome, "server-runtime.json"));
          expect(yield* look(true)).toBe(held);
        }),
      );
      expect(yield* look(false)).toBeNull();
      const other = yield* makeDirectory("worktree", "other", "userdata");
      yield* Effect.scoped(holdServerOwnershipLock(path.join(other, "server-runtime.json")));
      expect(yield* look(false)).toBe(held);
      expect(yield* look(true)).toBeNull();
      yield* fileSystem.remove(path.dirname(other), { recursive: true });
      expect(yield* look(false)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("holdsServerFiles for another server", () => {
  const PLACES = [[], ["userdata"], ["dev"], [".lecturn", "userdata"], [".lecturn", "dev"]];
  const inDevHome = (names: ReadonlyArray<string>) => names[0] === ".lecturn";

  it.effect("keeps the folder while that server runs", () =>
    Effect.gen(function* () {
      const { holds, makeDirectory, path } = yield* makeHome;
      for (const [index, names] of PLACES.entries()) {
        const state = yield* makeDirectory(`other-${index}`, ...names);
        const folder = path.join(state, ...names.map(() => ".."));
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* holdServerOwnershipLock(path.join(state, "server-runtime.json"));
            for (const force of FORCES)
              expect([names, yield* holds(folder, { force })]).toEqual([names, true]);
          }),
        );
        // Stopped: only force takes its state along, except for a worktree's own dev home.
        expect([names, yield* holds(folder, { force: true })]).toEqual([names, false]);
        expect([names, yield* holds(folder, { force: false })]).toEqual([names, !inDevHome(names)]);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("counts a lock that cannot be read as a running server", () =>
    Effect.gen(function* () {
      const { holds, makeDirectory, fileSystem, path } = yield* makeHome;
      for (const [index, names] of PLACES.entries()) {
        const state = yield* makeDirectory(`other-${index}`, ...names);
        yield* fileSystem.writeFileString(
          path.join(state, "server-owner.sqlite"),
          "not a database",
        );
        const folder = path.join(state, ...names.map(() => ".."));
        expect([names, yield* holds(folder, { force: true })]).toEqual([names, true]);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("counts a lock that is no regular file as a running server", () =>
    Effect.gen(function* () {
      if (yield* HostProcess.isWindows) return;
      const { holds, makeDirectory, path } = yield* makeHome;
      const free = yield* makeDirectory("free");
      yield* Effect.scoped(holdServerOwnershipLock(path.join(free, "server-runtime.json")));
      const pipe = (target: string) => NodeChildProcess.execFileSync("mkfifo", [target]);
      const makers: ReadonlyArray<(lock: string) => unknown> = [
        (lock) => NodeFS.mkdirSync(lock),
        (lock) => NodeFS.symlinkSync(path.join(free, "server-owner.sqlite"), lock),
        pipe,
        // SQLite reads the journal beside the lock, too.
        (lock) => {
          NodeFS.copyFileSync(path.join(free, "server-owner.sqlite"), lock);
          pipe(`${lock}-journal`);
        },
      ];
      for (const [index, make] of makers.entries()) {
        const state = yield* makeDirectory(`other-${index}`, ".lecturn", "dev");
        make(path.join(state, "server-owner.sqlite"));
        const folder = path.join(state, "..", "..");
        expect([index, yield* holds(folder, { force: true })]).toEqual([index, true]);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("lets the dev home of a server that was killed go", () =>
    Effect.gen(function* () {
      const { top, holds, makeDirectory, fileSystem, path } = yield* makeHome;
      const state = yield* makeDirectory("worktree", ".lecturn", "dev");
      const lock = path.join(state, "server-owner.sqlite");
      const script = path.join(top, "hold.mjs");
      yield* fileSystem.writeFileString(
        script,
        `import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[2]);
db.exec("BEGIN EXCLUSIVE");
console.log("held");
setInterval(() => db, 1000);`,
      );
      const child = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeChildProcess.spawn(process.execPath, [script, lock], {
            stdio: ["ignore", "pipe", "inherit"],
          }),
        ),
        (child) => Effect.sync(() => child.kill("SIGKILL")),
      );
      yield* Effect.promise(() => new Promise((resolve) => child.stdout.once("data", resolve)));
      const worktree = path.join(top, "worktree");
      expect(yield* holds(worktree, { force: true })).toBe(true);
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGKILL");
      yield* Effect.promise(() => exited);
      expect(yield* fileSystem.exists(`${lock}-journal`)).toBe(true);
      expect(yield* holds(worktree, { force: false })).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.skipIf(!symlinksSupported)("finds that server in a direct child folder only", () =>
    Effect.gen(function* () {
      const { top, makeDirectory, fileSystem, path } = yield* makeHome;
      const find = yield* makeFindServerFolder.pipe(
        Effect.provide(ServerConfig.layerTest(top, path.join(top, "home"))),
      );
      const space = yield* makeDirectory("space");
      const options = { force: false, childrenOf: [space, path.join(space, "missing")] };
      const state = yield* makeDirectory("elsewhere", ".lecturn", "dev");
      const deeper = yield* makeDirectory("space", "group", "repository", ".lecturn", "dev");
      yield* fileSystem.symlink(path.join(top, "elsewhere"), path.join(space, "link"));
      yield* fileSystem.writeFileString(path.join(space, "file"), "");
      for (const folder of [state, deeper])
        yield* holdServerOwnershipLock(path.join(folder, "server-runtime.json"));
      expect(yield* find([space], options)).toBeNull();

      const child = yield* makeDirectory("space", "repository", ".lecturn", "dev");
      const held = path.join(space, "repository");
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* holdServerOwnershipLock(path.join(child, "server-runtime.json"));
          expect(yield* find([space], { ...options, force: true })).toEqual({
            path: held,
            reason: "holds Lecturn's own files",
          });
        }),
      );
      expect(yield* find([space], options)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.skipIf(!symlinksSupported)("lets a link to that server's home go", () =>
    Effect.gen(function* () {
      const { holds, makeDirectory, fileSystem, path } = yield* makeHome;
      const state = yield* makeDirectory("other", "userdata");
      const worktree = yield* makeDirectory("worktree");
      yield* fileSystem.symlink(path.dirname(state), path.join(worktree, ".lecturn"));
      yield* holdServerOwnershipLock(path.join(state, "server-runtime.json"));
      expect(yield* holds(worktree, { force: false })).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
