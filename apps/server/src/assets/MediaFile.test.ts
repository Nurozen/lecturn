// @effect-diagnostics nodeBuiltinImport:off - the tests change folders between the file calls.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { symlinksSupported } from "@lecturn/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import {
  makeServerInternalFiles,
  type ServerInternalFileError,
} from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import { isSamePath, replaceOpenFile } from "../testUtils/openFiles.ts";
import { makeClientFiles } from "./MediaFile.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    stat: vi.fn(actual.stat),
    open: vi.fn(actual.open),
    readdir: vi.fn(actual.readdir),
  };
});

const layerTest = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "lecturn-media-file-",
}).pipe(Layer.provideMerge(NodeServices.layer));

/** The path by which Windows shares its own disks with administrators. */
const toSharedPath = (path: string) => path.replace(/^([a-z]):/iu, "\\\\localhost\\$1$");
const isDiskShared =
  /^[a-z]:/iu.test(NodeOS.tmpdir()) && NodeFS.existsSync(toSharedPath(NodeOS.tmpdir()));

/** A folder with a file of the same name as one of the server's own, and the calls to watch. */
const setup = Effect.gen(function* () {
  const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      native.realpath(await native.mkdtemp(`${await native.realpath(stateDir)}/../files-`)),
    ),
    (folder) => Effect.promise(() => native.rm(folder, { recursive: true })),
  );
  yield* Effect.promise(async () => {
    await native.rm(secretsDir, { recursive: true, force: true });
    await native.mkdir(secretsDir, { recursive: true });
    await native.writeFile(`${secretsDir}/a.png`, "server");
    await native.mkdir(`${root}/folder`);
    await native.writeFile(`${root}/folder/a.png`, "mine");
  });
  const opened: Array<NodeFSP.FileHandle> = [];
  vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
    const handle = await native.open(...args);
    opened.push(handle);
    return handle;
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const name of ["lstat", "stat", "open", "readdir"] as const) {
        vi.mocked(NodeFSP[name]).mockImplementation(native[name] as never);
      }
    }),
  );
  let isLink = false;
  let links = 0;
  const setLink = async (next: boolean) => {
    if (next === isLink) return;
    isLink = next;
    if (next) {
      await native.rename(`${root}/folder`, `${root}/moved`);
      await native.symlink(secretsDir, `${root}/folder`);
      links += 1;
    } else {
      await native.unlink(`${root}/folder`);
      await native.rename(`${root}/moved`, `${root}/folder`);
    }
  };
  const expectClosed = () => expect(opened.map(({ fd }) => fd)).toEqual(opened.map(() => -1));
  return {
    native,
    root,
    // Spelled as the callers do, who pass real paths. Another spelling is not opened.
    file: NodePath.join(root, "folder", "a.png"),
    secret: NodePath.join(yield* Effect.promise(() => native.realpath(secretsDir)), "a.png"),
    hard: NodePath.join(root, "hard.png"),
    secretsDir,
    another: Effect.promise(async () => {
      await native.writeFile(`${root}/another.png`, "mine");
      return `${root}/another.png`;
    }),
    setLink,
    /** How often the folder was a link. */
    links: () => links,
    expectClosed,
    files: yield* makeClientFiles,
    internal: yield* makeServerInternalFiles,
  };
});

type Numbers = { dev: bigint; ino: bigint };
/** Changes what the system says about a file by its name, also of one that a link leads to. */
const setNumbers = (native: typeof NodeFSP, change: (stat: Numbers, path: string) => void) => {
  for (const look of ["lstat", "stat"] as const) {
    vi.mocked(NodeFSP[look]).mockImplementation((async (
      path: string,
      options: NodeFS.BigIntOptions,
    ) => {
      const stat = await native[look](path, options);
      change(stat as unknown as Numbers, path);
      return stat;
    }) as never);
  }
};

describe("makeClientFiles", () => {
  it.effect("opens files of a disk without numbers, but none of the server's own there", () =>
    Effect.gen(function* () {
      const { files, native, file, hard, root, secret, expectClosed } = yield* setup;
      yield* Effect.promise(() => native.link(secret, hard));
      const inode = (yield* Effect.promise(() => native.stat(secret, { bigint: true }))).ino;
      let isServerThere = false;
      const change = (stat: Numbers) => {
        if (stat.ino !== inode) Object.assign(stat, { dev: 77n, ino: 0n });
        else if (isServerThere) Object.assign(stat, { dev: 77n, ino: 0n });
        else stat.dev = 5n;
      };
      // The folders of the server are on its own disk too.
      setNumbers(native, (stat, path) => {
        if (isServerThere || path.startsWith(root) || stat.ino === inode) change(stat);
      });
      const open = vi.mocked(NodeFSP.open).getMockImplementation()!;
      vi.mocked(NodeFSP.open).mockImplementation(async (...args) => {
        const handle = await open(...args);
        const stat = await handle.stat({ bigint: true });
        change(stat);
        handle.stat = (async () => stat) as never;
        return handle;
      });
      const isOpened = (path: string, identity?: { device: string; inode: string }) =>
        files.open(path, identity).pipe(
          Effect.map((opened) => opened !== null),
          Effect.orElseSucceed(() => false),
          Effect.scoped,
        );
      expect(yield* isOpened(file)).toBe(true);
      expect(yield* isOpened(file, { device: "77", inode: "0" })).toBe(true);
      expect(yield* isOpened(hard)).toBe(false);
      isServerThere = true;
      expect(yield* isOpened(file)).toBe(false);
      expect(yield* isOpened(hard)).toBe(false);
      expectClosed();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("opens an ordinary file, and closes it with the scope", () =>
    Effect.gen(function* () {
      const { files, file, expectClosed } = yield* setup;
      const text = yield* files.open(file).pipe(
        Effect.flatMap((open) => Effect.promise(() => open!.handle.readFile("utf8"))),
        Effect.scoped,
      );
      expect(text).toBe("mine");
      expectClosed();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.skipIf(!isDiskShared)("opens a file by its network path, but not a secret", () =>
    Effect.gen(function* () {
      const { files, file, secret } = yield* setup;
      const fs = yield* FileSystem.FileSystem;
      const open = (path: string) =>
        fs.realPath(toSharedPath(path)).pipe(Effect.flatMap(files.open), Effect.scoped);
      expect(yield* open(file)).not.toBeNull();
      expect(yield* open(secret)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("refuses one of the server's own files by its path and as a hard link", () =>
    Effect.gen(function* () {
      const { files, native, file, hard, secret, expectClosed } = yield* setup;
      yield* Effect.promise(() => native.link(secret, hard));
      for (const open of [files.open, files.openStored]) {
        expect(yield* open(file).pipe(Effect.scoped)).not.toBeNull();
        expect(yield* open(secret).pipe(Effect.scoped)).toBeNull();
        expect(yield* open(hard).pipe(Effect.scoped)).toBeNull();
      }
      expectClosed();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(
    symlinksSupported
      ? [
          { name: "at the open and stays", link: { lstat: [false, true], open: true } },
          { name: "only for the open", link: { lstat: [false, false], open: true } },
          // The looks at the path before and after the open then agree with the open file.
          { name: "for the looks and the open", link: { lstat: [true, true], open: true } },
        ]
      : [],
  )("refuses a file whose folder is a link $name", ({ link }) =>
    Effect.gen(function* () {
      const { files, file, native, setLink, links, expectClosed } = yield* setup;
      // Without a link it is opened, so what follows is not about its spelling.
      expect(yield* files.open(file).pipe(Effect.scoped)).not.toBeNull();
      let looks = 0;
      vi.mocked(NodeFSP.lstat).mockImplementation((async (
        path: string,
        options: NodeFS.BigIntOptions,
      ) => {
        if (path === file) await setLink(link.lstat[looks++] ?? false);
        const stat = await native.lstat(path, options);
        // The folder is back whenever its real path is looked up.
        if (path === file && looks === 1) await setLink(false);
        return stat;
      }) as never);
      const open = vi.mocked(NodeFSP.open).getMockImplementation()!;
      vi.mocked(NodeFSP.open).mockImplementation(async (path, ...args) => {
        if (path !== file) return open(path, ...args);
        await setLink(link.open);
        const handle = await open(path, ...args);
        await setLink(false);
        return handle;
      });
      expect(yield* files.open(file).pipe(Effect.scoped)).toBeNull();
      expect(looks).toBeGreaterThan(0);
      expect(links()).toBeGreaterThan(0);
      expectClosed();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([1, 2])("opens a file once more when it was just replaced (%s times)", (times) =>
    Effect.gen(function* () {
      const { files, file, native, expectClosed } = yield* setup;
      const open = vi.mocked(NodeFSP.open).getMockImplementation()!;
      let opens = 0;
      const replaced = async (path: unknown) => {
        if (path === file) await replaceOpenFile(native, file, "theirs");
      };
      // Once inside of the open, and once after it, when the server's own files are looked at.
      vi.mocked(NodeFSP.open).mockImplementation(async (path, ...args) => {
        const handle = await open(path, ...args);
        if (path === file && ++opens <= times - 1) await replaced(path);
        return handle;
      });
      let lists = 0;
      vi.mocked(NodeFSP.readdir).mockImplementation((async (...args: never) => {
        if (++lists === 1) await replaced(file);
        return native.readdir(...(args as Parameters<typeof NodeFSP.readdir>));
      }) as never);
      const text = files.open(file).pipe(
        Effect.flatMap((open) =>
          open === null ? Effect.succeed(null) : Effect.promise(() => open.handle.readFile("utf8")),
        ),
        Effect.scoped,
      );
      if (times === 1) expect(yield* text).toBe("theirs");
      else expect(yield* Effect.flip(text)).toMatchObject({ reason: "replaced" });
      expectClosed();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.skipIf(!symlinksSupported)(
    "opens a stored file in a folder behind a link, but not a link in its place",
    () =>
      Effect.gen(function* () {
        const { files, native, root } = yield* setup;
        yield* Effect.promise(async () => {
          await native.symlink(`${root}/folder`, `${root}/behind`);
          await native.symlink(`${root}/folder/a.png`, `${root}/folder/link.png`);
        });
        expect(yield* files.openStored(`${root}/behind/a.png`).pipe(Effect.scoped)).not.toBeNull();
        expect(yield* files.openStored(`${root}/behind/link.png`).pipe(Effect.scoped)).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("makeServerInternalFiles", () => {
  /** Why the file is refused, or "allowed". `meanwhile` runs when it is open. */
  const verdict = Effect.fn("verdict")(function* (
    { internal, native }: Effect.Success<typeof setup>,
    file: string,
    meanwhile: () => Promise<unknown> = async () => {},
    change: (stat: NodeFS.BigIntStats) => void = () => {},
  ) {
    return yield* Effect.promise(async () => {
      const handle = await native.open(file, "r");
      const stat = await handle.stat({ bigint: true });
      change(stat);
      handle.stat = (async () => stat) as never;
      try {
        await meanwhile();
        return await internal.refuse(handle, file).then(
          () => "allowed" as const,
          (error: ServerInternalFileError) => error.reason,
        );
      } finally {
        await handle.close();
      }
    });
  });
  it.effect("refuses a hard link to a secret, and a secret that is a link itself", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const { native, root, secret, file, secretsDir } = test;
      yield* Effect.promise(() => native.link(secret, `${root}/hard.png`));
      expect(yield* verdict(test, `${root}/hard.png`)).toBe("own");
      expect(yield* verdict(test, file)).toBe("allowed");
      if (!symlinksSupported) return;
      yield* Effect.promise(async () => {
        await native.symlink(file, `${secretsDir}/linked.bin`);
        await native.symlink(`${root}/missing`, `${secretsDir}/dangling.bin`);
      });
      expect(yield* verdict(test, file)).toBe("own");
      expect(yield* verdict(test, yield* test.another)).toBe("allowed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(symlinksSupported ? (["stays", "back", "gone"] as const) : [])(
    "refuses a secret that was opened through a link, replaced or not: the link %s",
    (after) =>
      Effect.gen(function* () {
        const test = yield* setup;
        const { native, root, secret, file, setLink } = test;
        for (const isReplaced of [false, true]) {
          yield* Effect.promise(() => setLink(true));
          const reason = yield* verdict(test, file, async () => {
            if (isReplaced) await replaceOpenFile(native, secret, "next", root);
            if (after !== "stays") await setLink(false);
            if (after === "gone") await native.rename(`${root}/folder`, `${root}/away`);
          });
          expect(reason).toBe(isReplaced ? "replaced" : "own");
          yield* Effect.promise(async () => {
            if (after === "gone") await native.rename(`${root}/away`, `${root}/folder`);
            await setLink(false);
          });
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("looks again when a file went away during the look", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const { native, file, secret } = test;
      const passing = `${secret}.tmp`;
      let looks = 0;
      const lose = (isAlways: boolean) => {
        looks = 0;
        vi.mocked(NodeFSP.readdir).mockImplementation((async (folder: string, options: never) => {
          const names = (await native.readdir(folder, options)) as unknown as Array<string>;
          return isSamePath(`${folder}/a.png`, secret) && (looks++ === 0 || isAlways)
            ? [...names, passing.slice(folder.length + 1)]
            : names;
        }) as never);
      };
      lose(false);
      expect(yield* verdict(test, file)).toBe("allowed");
      expect(looks).toBe(2);
      lose(true);
      expect(yield* verdict(test, file)).toBe("unsure");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("refuses every file when it cannot look at the server's own", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      for (const look of ["readdir", "stat"] as const) {
        // Several folders are looked at side by side, so the error must not be for one call only.
        vi.mocked(NodeFSP[look]).mockRejectedValue(
          Object.assign(new Error("made by the test"), { code: "EACCES" }),
        );
        expect(yield* verdict(test, test.file)).toBe("unsure");
        vi.mocked(NodeFSP[look]).mockImplementation(test.native[look] as never);
      }
      expect(yield* verdict(test, test.file)).toBe("allowed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("compares the whole number of a file, and 32 bits of its device", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const { native, file } = test;
      const high = 1n << 40n;
      setNumbers(native, (stat) => void (stat.dev += high));
      expect(yield* verdict(test, file)).toBe("allowed");
      expect(yield* test.files.open(file).pipe(Effect.scoped)).not.toBeNull();
      setNumbers(native, (stat) => void (stat.ino += high));
      expect(yield* verdict(test, file)).toBe("replaced");
      expect(yield* test.files.open(file).pipe(Effect.scoped)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const DISK = 77n;
  it.effect.each([
    { name: "nowhere", own: false, user: false, device: DISK, ordinary: "allowed" },
    {
      name: "for the server's own files",
      own: true,
      user: false,
      device: DISK,
      ordinary: "allowed",
    },
    { name: "for the user's files", own: false, user: true, device: DISK, ordinary: "allowed" },
    { name: "for both", own: true, user: true, device: DISK, ordinary: "unsure" },
    {
      name: "and no device for the user's files",
      own: false,
      user: true,
      device: 0n,
      ordinary: "unsure",
    },
  ] as const)("never takes a secret for the user's file when the number 0 is given $name", (disk) =>
    Effect.gen(function* () {
      const test = yield* setup;
      const { native, root, secret, file, setLink } = test;
      const secrets = new Set([
        yield* Effect.promise(async () => (await native.stat(secret, { bigint: true })).ino),
      ]);
      const isUsers = new Set(
        yield* Effect.promise(async () => [(await native.stat(file, { bigint: true })).ino]),
      );
      const change = (stat: Numbers) => {
        const isZero = isUsers.has(stat.ino) ? disk.user : disk.own;
        if (isZero) Object.assign(stat, { dev: disk.device, ino: 0n });
        else if (secrets.has(stat.ino)) stat.dev = 5n;
      };
      setNumbers(native, change);
      const open = (meanwhile?: () => Promise<unknown>) => verdict(test, file, meanwhile, change);
      expect(yield* open()).toBe(disk.ordinary);
      if (!symlinksSupported) return;
      for (const isBack of [false, true]) {
        yield* Effect.promise(() => setLink(true));
        expect(yield* open(async () => isBack && setLink(false))).not.toBe("allowed");
        yield* Effect.promise(() => setLink(false));
      }
      // The same when the server has no file with that secret's name anymore.
      yield* Effect.promise(() => setLink(true));
      expect(
        yield* open(async () => {
          await native.rm(secret);
          await setLink(false);
          // Another file of the user has the name now.
          await native.writeFile(`${root}/folder/a.png`, "mine");
        }),
      ).not.toBe("allowed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
