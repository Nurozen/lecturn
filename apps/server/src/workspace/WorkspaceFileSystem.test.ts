// @effect-diagnostics nodeBuiltinImport:off - FileSystem cannot create a FIFO, and reads spy on native realpath.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";

import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import { PROJECT_FILE_ABSENT_VERSION } from "@lecturn/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { makeFakeWslHost } from "../testUtils/fakeWsl.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import { symlinksSupported } from "@lecturn/shared/testing/symlinks";
import { vi } from "vite-plus/test";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return {
    ...actual,
    realpath: vi.fn(actual.realpath),
    lstat: vi.fn(actual.lstat),
    chmod: vi.fn(actual.chmod),
    open: vi.fn(actual.open),
    writeFile: vi.fn(actual.writeFile),
  };
});

/** Runs `before` between the check of the next write and the write itself. */
const beforeNextWrite = Effect.fn("beforeNextWrite")(function* (
  before: (native: typeof NodeFSP) => Promise<void>,
) {
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  let waiting = true;
  const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
    if (waiting && opensForWriting(flags)) {
      waiting = false;
      await before(native);
    }
    return native.open(path, flags, mode);
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
});

const opensForWriting = (flags: unknown) =>
  typeof flags === "number" &&
  (flags & (NodeFSP.constants.O_WRONLY | NodeFSP.constants.O_RDWR)) !== 0;

const withCode = (code: string) => Object.assign(new Error(`${code}: made by the test`), { code });

/** The next write to `target` gets `bytes` through, waits for `until`, and fails as on a full disk. */
const stopNextWrite = Effect.fn("stopNextWrite")(function* (
  target: string,
  bytes: number,
  options: {
    /** So much of the old text can be written again, and no more. */
    readonly undoneBytes?: number;
    readonly until?: Promise<void>;
  } = {},
) {
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  const stopped = yield* Deferred.make<void>();
  const stop = async () => {
    Deferred.doneUnsafe(stopped, Effect.void);
    await options.until;
    return withCode("ENOSPC");
  };
  const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
    const handle = await native.open(path, flags, mode);
    if (path !== target || !opensForWriting(flags)) return handle;
    const write = handle.write.bind(handle) as (
      ...args: ReadonlyArray<unknown>
    ) => Promise<{ bytesWritten: number }>;
    const { undoneBytes } = options;
    const rooms = undoneBytes === undefined ? [bytes, 0] : [bytes, 0, undoneBytes, 0];
    Object.defineProperty(handle, "write", {
      value: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
        const room = rooms.shift() ?? length;
        if (room === 0) throw await stop();
        return write(buffer, offset, Math.min(length, room), position);
      },
    });
    return handle;
  });
  // A save that hands the whole file to `writeFile` is stopped the same way.
  const writeFile = vi
    .mocked(NodeFSP.writeFile)
    .mockImplementation(async (path, data, writeOptions) => {
      if (path !== target) return native.writeFile(path, data, writeOptions);
      const { flag } = writeOptions as { readonly flag: number };
      const handle = await native.open(target, flag);
      await handle.write(data as Buffer, 0, bytes, 0);
      await handle.close();
      throw await stop();
    });
  const end = Effect.sync(() => {
    open.mockImplementation(native.open);
    writeFile.mockImplementation(native.writeFile);
  });
  yield* Effect.addFinalizer(() => end);
  return { end, stopped: Deferred.await(stopped) };
});

/** Files whose path passes `isHooked` are changed by `hook` after each open for writing. */
const hookHandles = Effect.fn("hookHandles")(function* (
  isHooked: (path: string) => boolean,
  hook: (handle: NodeFSP.FileHandle, native: typeof NodeFSP, path: string) => void,
) {
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
    const handle = await native.open(path, flags, mode);
    if (isHooked(String(path)) && (flags === "wx" || opensForWriting(flags))) {
      hook(handle, native, String(path));
    }
    return handle;
  });
  const end = Effect.sync(() => open.mockImplementation(native.open));
  yield* Effect.addFinalizer(() => end);
  return { end };
});

const makeFifo = (fifoPath: string) =>
  Effect.promise(
    () =>
      new Promise<void>((resolve, reject) =>
        NodeChildProcess.execFile("mkfifo", [fifoPath], (error) =>
          error ? reject(error) : resolve(),
        ),
      ),
  );

const injectShortReads = Effect.fn("injectShortReads")(function* (target: string) {
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
    const handle = await native.open(path, flags, mode);
    if (path === target) {
      const read = handle.read.bind(handle);
      Object.defineProperty(handle, "read", {
        value: (buffer: Uint8Array, offset: number, length: number, position: number) =>
          read(buffer, offset, Math.min(length, 2), position),
      });
    }
    return handle;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
});

const whitespaceFilePaths =
  HostProcess.Platform.defaultValue() === "win32"
    ? [" report.txt"]
    : [" report.txt", "report.txt ", "\treport.txt\t", " "];

const UNKNOWN_WORKSPACE_PREFIX = "lecturn-unknown-workspace-";
const layerKnownWorkspacesTest = Layer.mock(KnownWorkspaces.KnownWorkspaces)({
  assertContains: (cwd) =>
    cwd.includes(UNKNOWN_WORKSPACE_PREFIX)
      ? Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd }))
      : Effect.void,
});

const layerProject = WorkspaceFileSystem.layer.pipe(
  Layer.provide(layerKnownWorkspacesTest),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
);

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(layerProject),
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "lecturn-workspace-files-test-",
    }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "lecturn-workspace-files-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents = "",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

const makeWslHost = Effect.gen(function* () {
  const { mountRoot, underWsl } = yield* makeFakeWslHost;
  const service = yield* underWsl(
    WorkspaceFileSystem.make.pipe(Effect.provide(layerKnownWorkspacesTest)),
  );
  return { mountRoot, service, underWsl };
});

it.layer(layerTest, { excludeTestServices: true })("WorkspaceFileSystemLive", (it) => {
  describe("getMetadata", () => {
    it.effect(
      "reports actual kinds for extensionless files, dotfiles, and dotted directories",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "custom-name", "hello");
          yield* writeTextFile(cwd, ".npmrc", "registry=test");
          yield* fs.makeDirectory(path.join(cwd, "folder.ts"));
          const file = path.join(cwd, "custom-name");
          const result = yield* service.getMetadata({
            paths: [
              file,
              path.join(cwd, ".npmrc"),
              path.join(cwd, "folder.ts"),
              file,
              path.join(cwd, "missing"),
              "relative-path",
            ],
          });
          expect(result.entries).toEqual([
            { kind: "file", byteLength: 5 },
            { kind: "file", byteLength: 13 },
            { kind: "directory" },
            { kind: "file", byteLength: 5 },
            null,
            null,
          ]);
        }),
    );

    it.effect("detects an extensionless script and image without returning their contents", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const script = "#!/usr/bin/env python3\nprint('hello')\n";
        yield* writeTextFile(cwd, "run", script);
        const image = path.join(cwd, "image");
        yield* fs.writeFile(
          image,
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        );
        expect(
          (yield* service.getMetadata({ paths: [path.join(cwd, "run"), image] })).entries,
        ).toEqual([
          { kind: "file", byteLength: script.length, mimeType: "text/x-python" },
          { kind: "file", byteLength: 8, mimeType: "image/png" },
        ]);
      }),
    );

    // A file chip for `file://attacker.test/s/a.ts` in an agent's message sent
    // the Windows user's NTLM credentials to attacker.test as it rendered.
    it.effect("never stats a network path", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const statted: Array<string> = [];
        const service = yield* WorkspaceFileSystem.make.pipe(
          Effect.provideService(
            FileSystem.FileSystem,
            FileSystem.FileSystem.of({
              ...fs,
              stat: (requestedPath) => {
                statted.push(requestedPath);
                return fs.stat(requestedPath);
              },
            }),
          ),
          Effect.provide(layerKnownWorkspacesTest),
        );
        const paths = [
          "\\\\attacker.test\\s\\a.ts",
          "//attacker.test/s/a.ts",
          "/\\attacker.test\\s",
        ];
        expect((yield* service.getMetadata({ paths })).entries).toEqual([null, null, null]);
        expect(statted).toEqual([]);
      }),
    );

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "reports a Windows drive path under WSL as the file it maps to",
      () =>
        Effect.gen(function* () {
          const { mountRoot, service, underWsl } = yield* makeWslHost;
          yield* writeTextFile(mountRoot, "c/Users/me/Documents/notes.md", "# Notes\n");

          const { entries } = yield* underWsl(
            service.getMetadata({
              paths: [
                "C:\\Users\\me\\Documents\\notes.md",
                "C:/Users/me/Documents/notes.md",
                "C:/Users/me/Documents/notes\u0000.md",
              ],
            }),
          );

          expect(entries).toEqual([
            { kind: "file", byteLength: 8 },
            { kind: "file", byteLength: 8 },
            null,
          ]);
        }),
    );
  });

  describe("readFile", () => {
    it.effect("reads UTF-8 files relative to the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/index.ts", "export const answer = 42;\n");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "src/index.ts",
        });

        expect(result).toEqual({
          relativePath: "src/index.ts",
          contents: "export const answer = 42;\n",
          byteLength: 26,
          truncated: false,
          version: expect.any(String),
        });

        const bomContents = "\uFEFFexport const answer = 42;\n";
        yield* writeTextFile(cwd, "bom.ts", bomContents);
        const bomRead = yield* workspaceFileSystem.readFile({ cwd, relativePath: "bom.ts" });
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "bom.ts",
          contents: bomRead.contents.replace("42", "43"),
        });
        const fs = yield* FileSystem.FileSystem;
        const saved = yield* fs.readFile(`${cwd}/bom.ts`);
        expect([...saved]).toEqual([...new TextEncoder().encode(bomContents.replace("42", "43"))]);

        yield* writeTextFile(cwd, "report.txt", "ordinary file");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(cwd, relativePath, "whitespace file");
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(relativePath);
        }
      }),
    );

    it.effect("reports an optional file as absent when the workspace root was removed", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = path.join(yield* makeTempDir, "removed-worktree");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "lecturn.json",
          allowMissing: true,
        });
        expect(result).toEqual({
          relativePath: "lecturn.json",
          contents: "",
          byteLength: 0,
          truncated: false,
          exists: false,
        });

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "lecturn.json" })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ operation: "realpath-workspace-root" });
      }),
    );

    it.effect("finishes short reads before decoding UTF-8 text", () =>
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        const contents = "A café 🐈\n";
        yield* writeTextFile(cwd, "short.txt", contents);
        const target = yield* fs.realPath(`${cwd}/short.txt`);
        yield* injectShortReads(target);
        expect(yield* files.readFile({ cwd, relativePath: "short.txt" })).toEqual({
          relativePath: "short.txt",
          contents,
          byteLength: Buffer.byteLength(contents),
          truncated: false,
          version: expect.any(String),
        });
      }),
    );

    it.effect("rejects binary bytes delivered after an initial short read", () =>
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "short.txt", "ab\0cd");
        const target = yield* fs.realPath(`${cwd}/short.txt`);
        yield* injectShortReads(target);
        const error = yield* files.readFile({ cwd, relativePath: "short.txt" }).pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
      }),
    );

    it.effect("reads host files outside the workspace root by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "cleanup-report.md", "# Report\n");
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: absolutePath,
        });

        expect(result).toEqual({
          relativePath: absolutePath,
          contents: "# Report\n",
          byteLength: 9,
          truncated: false,
          version: expect.any(String),
        });

        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(outsideDir, relativePath, "whitespace file");
          const requestedPath = path.join(outsideDir, relativePath);
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath: requestedPath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(requestedPath);
        }
      }),
    );

    it.effect.each(["~/.claude/CLAUDE.md", "~\\.claude/CLAUDE.md"])(
      "reads %s from the server home outside the workspace",
      (relativePath) =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const cwd = yield* makeTempDir;
          const home = yield* makeTempDir;
          yield* writeTextFile(home, ".claude/CLAUDE.md", "# Notes\n");
          yield* writeTextFile(cwd, "~/.claude/CLAUDE.md", "Workspace decoy\n");

          const result = yield* workspaceFileSystem
            .readFile({ cwd, relativePath })
            .pipe(Effect.provideService(HostProcess.HomeDirectory, home));

          expect(result).toEqual({
            relativePath,
            contents: "# Notes\n",
            byteLength: 8,
            truncated: false,
            version: expect.any(String),
          });
        }),
    );

    it.effect("does not read server state files", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(config.secretsDir, "example.bin", "example\n");
        yield* writeTextFile(config.stateDir, "statev2.sqlite", "example\n");

        for (const input of [
          { cwd, relativePath: path.join(config.secretsDir, "example.bin") },
          { cwd: config.stateDir, relativePath: "statev2.sqlite" },
        ]) {
          const error = yield* workspaceFileSystem.readFile(input).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }
        const metadata = yield* workspaceFileSystem.getMetadata({
          paths: [
            path.join(config.secretsDir, "example.bin"),
            path.join(config.stateDir, "statev2.sqlite"),
            config.stateDir,
          ],
        });
        expect(metadata.entries).toEqual([null, null, { kind: "directory" }]);
      }),
    );

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "rejects a FIFO without blocking on open",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          const fifoPath = path.join(outsideDir, "pipe");
          yield* makeFifo(fifoPath);

          const error = yield* workspaceFileSystem
            .readFile({ cwd, relativePath: fifoPath })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspacePathNotFileError);
          expect((yield* workspaceFileSystem.getMetadata({ paths: [fifoPath] })).entries).toEqual([
            { kind: "other" },
          ]);
        }),
    );

    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads a Windows drive path under WSL from where wslpath mounts it",
      () =>
        Effect.gen(function* () {
          const { mountRoot, service, underWsl } = yield* makeWslHost;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(mountRoot, "c/Users/me/Documents/notes.md", "# Notes\n");

          for (const relativePath of [
            "C:\\Users\\me\\Documents\\notes.md",
            "C:/Users/me/Documents/notes.md",
          ]) {
            const result = yield* underWsl(service.readFile({ cwd, relativePath }));
            expect(result).toMatchObject({ contents: "# Notes\n", truncated: false });
          }
        }),
    );

    // Agents on Windows copy paths from Git Bash, which prints `C:\x` as `/c/x`.
    it.effect.runIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads a Git Bash drive path on Windows",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const filePath = path.join(yield* fs.realPath(yield* makeTempDir), "notes.md");
          yield* fs.writeFileString(filePath, "# Notes\n");
          const gitBashPath = `/${filePath[0]!.toLowerCase()}${filePath.slice(2).replaceAll("\\", "/")}`;

          expect((yield* service.getMetadata({ paths: [gitBashPath] })).entries).toEqual([
            { kind: "file", byteLength: 8 },
          ]);
          const result = yield* service.readFile({ cwd, relativePath: gitBashPath });
          expect(result).toMatchObject({ contents: "# Notes\n", truncated: false });
        }),
    );

    it.effect("refuses a network path outside the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;

        const error = yield* workspaceFileSystem
          .readFile({ cwd: "//nas.test/share/project", relativePath: "//attacker.test/s/a.md" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    // This resolves inside the project, but Windows reads `\\?\` paths as
    // written, so realpath on the raw string signed in to attacker.test.
    it.effect("reads the network path it checked", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.make.pipe(
          Effect.provide(Layer.merge(layerKnownWorkspacesTest, NodePath.layerWin32)),
        );
        // Rejects without touching the filesystem, so a Windows runner never looks the share up.
        const realpath = vi
          .mocked(NodeFSP.realpath)
          .mockClear()
          .mockRejectedValueOnce(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

        yield* workspaceFileSystem
          .readFile({
            cwd: "\\\\?\\UNC\\nas.test\\share\\project",
            relativePath: "\\\\?\\UNC\\attacker.test\\s\\..\\..\\nas.test\\share\\project\\a.md",
          })
          .pipe(Effect.exit);

        expect(realpath.mock.calls.map(([target]) => target)).toEqual([
          "\\\\?\\UNC\\nas.test\\share\\project\\a.md",
        ]);
      }),
    );

    // Resolving `..` before realpath would read beside the link instead of its target.
    // Windows collapses `..` before the filesystem sees a path, so it has no such reads.
    it.effect.skipIf(!symlinksSupported || HostProcess.Platform.defaultValue() === "win32")(
      "reads `..` after a link from the link's target",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* makeTempDir;
          yield* writeTextFile(root, "target/parent.md", "beside the target\n");
          yield* writeTextFile(root, "parent.md", "beside the link\n");
          yield* fs.makeDirectory(path.join(root, "target", "child"));
          yield* fs.symlink(path.join(root, "target", "child"), path.join(root, "link"));

          const result = yield* workspaceFileSystem.readFile({
            cwd: root,
            relativePath: `${root}/link/../parent.md`,
          });

          expect(result.contents).toBe("beside the target\n");
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects symlinks that resolve outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "secret.txt", "outside\n");
          yield* fileSystem.symlink(
            path.join(outsideDir, "secret.txt"),
            path.join(cwd, "linked-secret.txt"),
          );

          const error = yield* workspaceFileSystem
            .readFile({ cwd, relativePath: "linked-secret.txt" })
            .pipe(Effect.flip);
          const resolvedWorkspaceRoot = yield* fileSystem.realPath(cwd);
          const resolvedPath = yield* fileSystem.realPath(path.join(outsideDir, "secret.txt"));

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          expect(error).toMatchObject({
            workspaceRoot: cwd,
            relativePath: "linked-secret.txt",
            resolvedWorkspaceRoot,
            resolvedPath,
          });
          expect("cause" in error).toBe(false);

          yield* fileSystem.symlink(outsideDir, path.join(cwd, "linked-dir"));
          const missingChildError = yield* workspaceFileSystem
            .readFile(
              Object.assign(
                { cwd, relativePath: "linked-dir/missing/lecturn.json" },
                { allowMissing: true },
              ),
            )
            .pipe(Effect.flip);
          expect(missingChildError).toBeInstanceOf(
            WorkspaceFileSystem.WorkspaceFilePathEscapeError,
          );
        }),
    );

    it.effect("drops a multibyte character split by the read limit", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const limit = 1024 * 1024;
        const euro = new TextEncoder().encode("€");
        const bytes = new Uint8Array(limit - 1 + euro.length).fill(0x61);
        bytes.set(euro, limit - 1);
        yield* fileSystem.writeFile(path.join(cwd, "large.txt"), bytes);

        const result = yield* workspaceFileSystem.readFile({ cwd, relativePath: "large.txt" });

        expect(result.truncated).toBe(true);
        expect(result.byteLength).toBe(bytes.length);
        expect(result.contents).toBe("a".repeat(limit - 1));
      }),
    );

    it.effect.each([
      { name: "a NUL byte", bytes: [0x61, 0, 0x62] },
      { name: "invalid UTF-8", bytes: [0x63, 0x61, 0x66, 0xe9] },
    ])("rejects files with $name without leaking their contents", ({ bytes }) =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const absolutePath = path.join(cwd, "asset.bin");
        yield* fileSystem.writeFile(absolutePath, Uint8Array.from(bytes));

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "asset.bin" })
          .pipe(Effect.flip);
        const resolvedPath = yield* fileSystem.realPath(absolutePath);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        expect(error).toMatchObject({
          workspaceRoot: cwd,
          relativePath: "asset.bin",
          resolvedPath,
        });
        expect("cause" in error).toBe(false);
        expect("contents" in error).toBe(false);
      }),
    );
  });

  describe("writeFile", () => {
    it.effect("rejects writes outside a known workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({
          prefix: UNKNOWN_WORKSPACE_PREFIX,
        });

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: "plan.md", contents: "# nope\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(KnownWorkspaces.UnknownWorkspaceError);
        expect(yield* fileSystem.readDirectory(cwd)).toEqual([]);
      }),
    );

    describe("the server's own files", () => {
      /** A workspace around the state folder, with `folder` standing for its secrets folder. */
      const makeStateWorkspace = Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const cwd = path.dirname(config.stateDir);
        yield* writeTextFile(config.secretsDir, "example.bin", "example\n");
        yield* writeTextFile(config.stateDir, "statev2.sqlite", "example\n");
        yield* writeTextFile(config.stateDir, "unfinished-saves/example.bin", "example\n");
        return { config, cwd, secrets: path.relative(cwd, config.secretsDir) };
      });
      const expectRefused = (error: unknown) => {
        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        expect(error).not.toHaveProperty("currentVersion");
      };

      it.effect.each([undefined, "0".repeat(64), PROJECT_FILE_ABSENT_VERSION])(
        "are neither replaced nor created by a save based on version %s",
        (expectedVersion) =>
          Effect.gen(function* () {
            const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const { config, cwd, secrets } = yield* makeStateWorkspace;
            const state = path.basename(config.stateDir);
            const links = yield* fs.makeTempDirectoryScoped({ directory: cwd });
            const linkNames: Array<string> = [];
            if (symlinksSupported) {
              yield* fs.symlink(path.join(config.secretsDir, "example.bin"), `${links}/file`);
              yield* fs.symlink(config.secretsDir, `${links}/folder`);
              yield* fs.symlink(config.stateDir, `${links}/state`);
              linkNames.push(
                "file",
                "folder/example.bin",
                "folder/new.bin",
                "state/secrets/new.bin",
              );
            }
            const ignoresCase = yield* fs.exists(config.secretsDir.toUpperCase());
            const relativePaths = [
              `${secrets}/example.bin`,
              `${secrets}/new.bin`,
              `${secrets}/new/deep.bin`,
              `${state}/unfinished-saves/example.bin`,
              `${state}/unfinished-saves/new/deep.bin`,
              `${state}/statev2.sqlite`,
              `${state}/statev2.sqlite-new`,
              `${state}/statev2.SQLITE-new`,
              ...linkNames.map((name) => `${path.basename(links)}/${name}`),
              ...(ignoresCase ? [`${state}/SECRETS/example.bin`, `${state}/SECRETS/new.bin`] : []),
            ];
            const before = (yield* fs.readDirectory(cwd, { recursive: true })).toSorted();
            for (const relativePath of relativePaths) {
              expectRefused(
                yield* service
                  .writeFile({ cwd, relativePath, contents: "changed", expectedVersion })
                  .pipe(Effect.flip),
              );
            }
            expect((yield* fs.readDirectory(cwd, { recursive: true })).toSorted()).toEqual(before);
            for (const file of [
              `${config.secretsDir}/example.bin`,
              `${config.stateDir}/statev2.sqlite`,
              `${config.stateDir}/unfinished-saves/example.bin`,
            ]) {
              expect(yield* fs.readFileString(file)).toBe("example\n");
            }
          }),
      );

      it.effect.each([
        ["before the save", 0],
        ...(symlinksSupported
          ? ([
              ["when the file is read", 1],
              ["when the copy is written", 2],
              ["when the file is opened for the write", 3],
            ] as const)
          : []),
      ] as const)("are never copied, and stay as they are: a link made %s", ([, moment]) =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const { config, cwd: around, secrets } = yield* makeStateWorkspace;
          const copiesFolder = `${config.stateDir}/unfinished-saves`;
          const native = yield* Effect.promise(() =>
            vi.importActual<typeof NodeFSP>("node:fs/promises"),
          );
          const copies = fs
            .readDirectory(copiesFolder)
            .pipe(Effect.map((names) => names.filter((name) => name !== ".gitignore").toSorted()));
          for (const isChecked of [false, true]) {
            const own = yield* makeTempDir;
            const relativePath = "folder/example.bin";
            yield* writeTextFile(own, relativePath, "mine\n");
            const { version } = yield* service.readFile({ cwd: own, relativePath });
            const expectedVersion = isChecked ? version : undefined;
            const before = yield* copies;
            const copied: Array<string> = [];
            let opens = 0;
            const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
              opens += 1;
              if (opens === moment) {
                await native.rename(`${own}/folder`, `${own}/moved`);
                await native.symlink(config.secretsDir, `${own}/folder`);
              }
              const handle = await native.open(path, flags, mode);
              if (!String(path).startsWith(copiesFolder)) return handle;
              const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
              return Object.defineProperty(handle, "write", {
                value: (bytes: Buffer, ...rest: Array<unknown>) => {
                  copied.push(bytes.toString());
                  return write(bytes, ...rest);
                },
              });
            });
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => open.mockImplementation(native.open)),
            );
            const input =
              moment === 0
                ? { cwd: around, relativePath: `${secrets}/example.bin` }
                : { cwd: own, relativePath };
            expectRefused(
              yield* service
                .writeFile({ ...input, contents: "changed", expectedVersion })
                .pipe(Effect.flip),
            );
            open.mockImplementation(native.open);

            expect(opens).toBeGreaterThanOrEqual(moment);
            expect(copied.join("")).not.toContain("example\n");
            expect(yield* copies).toEqual(before);
            expect(yield* fs.readFileString(`${config.secretsDir}/example.bin`)).toBe("example\n");
            if (moment > 0) {
              expect(yield* fs.readFileString(`${own}/moved/example.bin`)).toBe("mine\n");
            }
          }
        }),
      );

      it.effect.skipIf(!symlinksSupported)(
        "stay as they are when a folder becomes a link during the save",
        () =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const { config } = yield* makeStateWorkspace;
            const cwd = yield* makeTempDir;
            const swap = fs
              .remove(`${cwd}/folder`, { recursive: true })
              .pipe(Effect.andThen(fs.symlink(config.secretsDir, `${cwd}/folder`)));
            const native = yield* Effect.promise(() =>
              vi.importActual<typeof NodeFSP>("node:fs/promises"),
            );
            const service = yield* WorkspaceFileSystem.make.pipe(
              Effect.provideService(FileSystem.FileSystem, {
                ...fs,
                makeDirectory: (...args) => fs.makeDirectory(...args).pipe(Effect.andThen(swap)),
              }),
              Effect.provide(layerKnownWorkspacesTest),
            );
            const save = (name: string, expectedVersion?: string) =>
              service
                .writeFile({
                  cwd,
                  relativePath: `folder/${name}`,
                  contents: "changed",
                  expectedVersion,
                })
                .pipe(Effect.flip);

            for (const name of ["example.bin", "new.bin"]) {
              expectRefused(yield* save(name));
              yield* fs.remove(`${cwd}/folder`);
              yield* fs.makeDirectory(`${cwd}/folder`);

              vi.mocked(NodeFSP.open).mockImplementationOnce(async (...open) => {
                await native.rmdir(`${cwd}/folder`);
                await native.symlink(config.secretsDir, `${cwd}/folder`);
                return native.open(...open);
              });
              expectRefused(yield* save(name, "0".repeat(64)));
              yield* fs.remove(`${cwd}/folder`);
            }

            expect(yield* fs.readDirectory(config.secretsDir)).toEqual(["example.bin"]);
            expect(yield* fs.readFileString(`${config.secretsDir}/example.bin`)).toBe("example\n");
          }),
      );
    });

    it.effect("rejects writes by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: absolutePath, contents: "# Edited\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    it.effect("invalidates workspace entry search cache after writes", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/existing.ts", "export {};\n");

        const beforeWrite = yield* workspaceEntries.list({ cwd });
        expect(beforeWrite.entries.some((entry) => entry.path === "plans/effect-rpc.md")).toBe(
          false,
        );

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "plans/effect-rpc.md",
          contents: "# Plan\n",
        });

        const afterWrite = yield* workspaceEntries.list({ cwd });
        expect(afterWrite.entries).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "plans/effect-rpc.md" })]),
        );
        expect(afterWrite.truncated).toBe(false);
      }),
    );

    it.effect("saves over an existing file without rescanning the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/main.ts", "export {};\n");

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "src/main.ts",
          contents: "export const edited = true;\n",
        });

        expect(yield* fileSystem.readFileString(path.join(cwd, "src/main.ts"))).toBe(
          "export const edited = true;\n",
        );

        yield* writeTextFile(cwd, "report.txt", "ordinary file");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(cwd, relativePath, "whitespace file");
          const written = yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath,
            contents: "edited",
          });
          expect(yield* fileSystem.readFileString(path.join(cwd, "report.txt"))).toBe(
            "ordinary file",
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("edited");
          expect(written.relativePath).toBe(relativePath);
        }
      }).pipe(
        Effect.provide(
          Layer.fresh(WorkspaceFileSystem.layer).pipe(
            Layer.provide(layerKnownWorkspacesTest),
            Layer.provide(WorkspacePaths.layer),
            Layer.provide(
              Layer.mock(WorkspaceEntries.WorkspaceEntries)({
                refresh: () => Effect.die("An overwrite rescanned the workspace."),
              }),
            ),
          ),
        ),
      ),
    );

    describe("based on a version", () => {
      const setup = Effect.fn("setupVersionedFile")(function* (contents: string) {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const relativePath = "docs/note.md";
        yield* writeTextFile(cwd, relativePath, contents);
        const { version } = yield* files.readFile({ cwd, relativePath });
        const absolutePath = path.join(cwd, relativePath);
        return {
          version,
          absolutePath,
          read: files.readFile({ cwd, relativePath }),
          // Decoding would drop a BOM.
          onDisk: Effect.map(fileSystem.readFile(absolutePath), (bytes) =>
            Buffer.from(bytes).toString(),
          ),
          changeOnDisk: (next: string) => writeTextFile(cwd, relativePath, next),
          removeFolder: fileSystem.remove(path.dirname(absolutePath), { recursive: true }),
          folderExists: fileSystem.exists(path.dirname(absolutePath)),
          link: (name: string) => fileSystem.symlink(relativePath, path.join(cwd, name)),
          save: (next: string, expectedVersion?: string, name = relativePath) =>
            files.writeFile({ cwd, relativePath: name, contents: next, expectedVersion }),
        };
      });

      it.effect("writes nothing when the file changed since it was read", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.changeOnDisk("theirs\n");

          const error = yield* file.save("mine\n", file.version).pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
          expect(error).toMatchObject({ currentVersion: (yield* file.read).version });
          expect(yield* file.onDisk).toBe("theirs\n");
        }),
      );

      it.effect("accepts a chain of saves, each based on the result of the last", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          const first = yield* file.save("first\n", file.version);
          const second = yield* file.save("second\n", first.version);
          expect(yield* file.onDisk).toBe("second\n");
          expect(second.version).toBe((yield* file.read).version);
        }),
      );

      it.effect("accepts text that is already on disk", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.changeOnDisk("same\n");
          const saved = yield* file.save("same\n", file.version);
          expect(saved.version).toBe((yield* file.read).version);
        }),
      );

      it.effect("writes without a check when no version is sent", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.changeOnDisk("theirs\n");
          yield* file.save("mine\n");
          expect(yield* file.onDisk).toBe("mine\n");
        }),
      );

      it.effect("treats new line endings as a change", () =>
        Effect.gen(function* () {
          const file = yield* setup("a\nb\n");
          yield* file.changeOnDisk("a\r\nb\r\n");
          yield* file.save("a\nb\nc\n", file.version).pipe(Effect.flip);
          expect(yield* file.onDisk).toBe("a\r\nb\r\n");
        }),
      );

      it.effect("ignores a BOM that came or went, and keeps what the file has", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.changeOnDisk("\uFEFFold\n");
          const first = yield* file.save("first\n", file.version);
          expect(yield* file.onDisk).toBe("\uFEFFfirst\n");
          yield* file.save("second\n", first.version);
          expect(yield* file.onDisk).toBe("\uFEFFsecond\n");
        }),
      );

      it.effect("does not bring back a deleted file or its folder", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.removeFolder;
          const error = yield* file.save("mine\n", file.version).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
          expect(error).toMatchObject({ currentVersion: PROJECT_FILE_ABSENT_VERSION });
          expect(yield* file.folderExists).toBe(false);

          yield* file.changeOnDisk("recreated\n");
          yield* file.save("mine\n", file.version).pipe(Effect.flip);
          expect(yield* file.onDisk).toBe("recreated\n");
        }),
      );

      it.effect("brings a deleted file back on request, but only while there is none", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.changeOnDisk("theirs\n");
          const error = yield* file.save("mine\n", PROJECT_FILE_ABSENT_VERSION).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
          expect(error).toMatchObject({ currentVersion: (yield* file.read).version });
          expect(yield* file.onDisk).toBe("theirs\n");

          yield* file.removeFolder;
          const saved = yield* file.save("mine\n", PROJECT_FILE_ABSENT_VERSION);
          expect(yield* file.onDisk).toBe("mine\n");
          expect(saved.version).toBe((yield* file.read).version);
        }),
      );

      it.effect("does not replace a file made between the check and bringing one back", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.removeFolder;
          yield* beforeNextWrite((native) => native.writeFile(file.absolutePath, "theirs\n"));
          const error = yield* file.save("mine\n", PROJECT_FILE_ABSENT_VERSION).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
          expect(yield* file.onDisk).toBe("theirs\n");
        }),
      );

      it.effect("refuses a folder in place of the file, whatever the version", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.remove(file.absolutePath);
          yield* fileSystem.makeDirectory(file.absolutePath);
          for (const version of [file.version, PROJECT_FILE_ABSENT_VERSION]) {
            const error = yield* file.save("mine\n", version).pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
            expect(error).toMatchObject({ currentVersion: undefined });
          }

          // A save that failed does not hold up the next one.
          yield* file.save("mine\n").pipe(Effect.flip);
          yield* fileSystem.remove(file.absolutePath, { recursive: true });
          yield* file.save("mine\n", PROJECT_FILE_ABSENT_VERSION);
          expect(yield* file.onDisk).toBe("mine\n");
        }),
      );

      it.effect("refuses a file that cannot be read", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          const native = yield* Effect.promise(() =>
            vi.importActual<typeof NodeFSP>("node:fs/promises"),
          );
          const open = vi
            .mocked(NodeFSP.open)
            .mockRejectedValue(Object.assign(new Error("denied"), { code: "EACCES" }));
          yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
          for (const version of [file.version, PROJECT_FILE_ABSENT_VERSION]) {
            const error = yield* file.save("mine\n", version).pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
            expect(error).toMatchObject({ currentVersion: undefined });
          }
          expect(yield* file.onDisk).toBe("old\n");
        }),
      );

      it.effect("accepts only one of two saves made from one version at the same moment", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          let version = file.version;
          for (let round = 0; round < 20; round++) {
            const saves = yield* Effect.forEach(
              ["one", "two"],
              (name) => Effect.exit(file.save(`${name} ${round}\n`, version)),
              { concurrency: "unbounded" },
            );
            expect(saves.map((save) => save._tag).toSorted()).toEqual(["Failure", "Success"]);
            version = (yield* file.read).version;
          }
        }),
      );

      it.effect("finishes a stopped write before it checks the next save", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          const started = yield* Deferred.make<void>();
          const finish = Promise.withResolvers<void>();
          yield* beforeNextWrite(() => {
            Deferred.doneUnsafe(started, Effect.void);
            return finish.promise;
          });
          const first = yield* Effect.forkChild(file.save("first\n", file.version));
          yield* Deferred.await(started);
          const stop = yield* Effect.forkChild(Fiber.interrupt(first), { startImmediately: true });
          const second = yield* Effect.forkChild(Effect.flip(file.save("second\n", file.version)), {
            startImmediately: true,
          });
          // Started later, so an unhindered second save would be done by now too.
          yield* file.save("other\n", undefined, "docs/other.md");
          expect(second.pollUnsafe()).toBeUndefined();
          finish.resolve();
          yield* Fiber.join(stop);
          expect(yield* Fiber.join(second)).toBeInstanceOf(
            WorkspaceFileSystem.WorkspaceFileChangedError,
          );
          expect(yield* file.onDisk).toBe("first\n");
        }),
      );

      it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
        "refuses a pipe at once, with and without a reader",
        () =>
          Effect.gen(function* () {
            const file = yield* setup("old\n");
            const fifoPath = `${file.absolutePath}.pipe`;
            yield* makeFifo(fifoPath);
            const save = Effect.exit(file.save("mine\n", undefined, "docs/note.md.pipe"));
            const unread = yield* Effect.forkChild(save, { startImmediately: true });
            yield* file.save("other\n", undefined, "docs/other.md");
            // Lets a save that does wait finish, so that this test fails and does not hang.
            yield* Effect.acquireRelease(
              Effect.promise(() =>
                NodeFSP.open(fifoPath, NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NONBLOCK),
              ),
              (reader) => Effect.promise(() => reader.close()),
            );
            expect((yield* Fiber.join(unread))._tag).toBe("Failure");
            expect((yield* save)._tag).toBe("Failure");
          }),
      );

      it.effect(
        "leaves files past the read limit without a version, and never overwrites them",
        () =>
          Effect.gen(function* () {
            const file = yield* setup("old\n");
            const large = "x".repeat(1024 * 1024 + 1);
            yield* file.changeOnDisk(large);
            expect((yield* file.read).version).toBeUndefined();
            yield* file.save(`${large}y`, file.version).pipe(Effect.flip);
            expect(yield* file.onDisk).toBe(large);
          }),
      );

      it.effect("goes on checking a draft that grew past the read limit", () =>
        Effect.gen(function* () {
          const file = yield* setup("\uFEFFold\n");
          const large = "x".repeat(1024 * 1024 + 1);
          const first = yield* file.save(large, file.version);
          const second = yield* file.save(`${large}y`, first.version);
          expect(yield* file.onDisk).toBe(`\uFEFF${large}y`);

          yield* file.changeOnDisk(`${large}theirs`);
          const error = yield* file.save(`${large}yz`, second.version).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
          expect(error).toMatchObject({ currentVersion: expect.any(String) });
          expect(yield* file.onDisk).toBe(`${large}theirs`);
        }),
      );

      it.effect.skipIf(!symlinksSupported)("checks the file that a symlink writes to", () =>
        Effect.gen(function* () {
          const file = yield* setup("old\n");
          yield* file.link("alias.md");
          yield* file.changeOnDisk("theirs\n");
          yield* file.save("mine\n", file.version, "alias.md").pipe(Effect.flip);
          expect(yield* file.onDisk).toBe("theirs\n");
          yield* file.save("mine\n", (yield* file.read).version, "alias.md");
          expect(yield* file.onDisk).toBe("mine\n");
        }),
      );
    });

    describe("that stops half way", () => {
      const OLD = "line 1\nline 2\nline 3\n";
      const NEW = "LINE 1\nline 2\nLINE 3\n";
      /** A new server on the same state folder. */
      const startServer = WorkspaceFileSystem.make.pipe(Effect.provide(layerKnownWorkspacesTest));

      const setup = Effect.fn("setupStoppedSave")(function* (contents = OLD) {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const cwd = yield* Effect.flatMap(makeTempDir, fileSystem.realPath);
        const relativePath = "docs/note.md";
        const target = path.join(cwd, relativePath);
        yield* writeTextFile(cwd, relativePath, contents);
        const { version } = yield* files.readFile({ cwd, relativePath });
        const copiesFolder = path.join(stateDir, "unfinished-saves");
        const readRaw = (file: string) =>
          Effect.map(fileSystem.readFile(file), (bytes) => Buffer.from(bytes).toString());
        const others = new Set(
          yield* fileSystem.readDirectory(copiesFolder).pipe(Effect.orElseSucceed(() => [])),
        );
        const copies = fileSystem.readDirectory(copiesFolder).pipe(
          Effect.orElseSucceed(() => []),
          Effect.map((names) =>
            names
              .filter((name) => name !== ".gitignore" && !others.has(name))
              .map((name) => path.join(copiesFolder, name)),
          ),
        );
        const save = (next: string, expectedVersion = version, server = files) =>
          server.writeFile({ cwd, relativePath, contents: next, expectedVersion });
        return {
          cwd,
          relativePath,
          target,
          version,
          copiesFolder,
          copies,
          save,
          onDisk: readRaw(target),
          readRaw,
          changeOnDisk: (next: string) => writeTextFile(cwd, relativePath, next),
          read: (server: typeof files) =>
            Effect.map(server.readFile({ cwd, relativePath }), (result) => result.contents),
          /** The old text cannot be put back, so the copy outlives the save. */
          failForGood: Effect.fn("failForGood")(function* (next = NEW, bytes = 7, undoneBytes = 0) {
            const write = yield* stopNextWrite(target, bytes, { undoneBytes });
            yield* save(next).pipe(Effect.flip);
            yield* write.end;
          }),
          /** The save never ends for this test, as when its server was killed. */
          kill: Effect.fn("killDuringSave")(function* (next = NEW) {
            const { promise, resolve } = Promise.withResolvers<void>();
            const write = yield* stopNextWrite(target, 7, { undoneBytes: 0, until: promise });
            yield* Effect.forkScoped(Effect.exit(save(next)));
            yield* Effect.addFinalizer(() => Effect.sync(resolve));
            yield* write.stopped;
            yield* write.end;
          }),
        };
      });
      const HALF = "LINE 1\nline 2\nline 3\n";

      /** Waits until the next server went through all copies. It looks at their age last. */
      const watchSettling = Effect.fn("watchSettling")(function* (copiesFolder: string) {
        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const settled = yield* Deferred.make<void>();
        const lstat = vi.mocked(NodeFSP.lstat).mockImplementation(((path: string) => {
          if (path.startsWith(copiesFolder)) Deferred.doneUnsafe(settled, Effect.void);
          return native.lstat(path);
        }) as never);
        yield* Effect.addFinalizer(() => Effect.sync(() => lstat.mockImplementation(native.lstat)));
        return Deferred.await(settled);
      });

      /** The next put-back of `target` hangs in its first look, until `release`. */
      const holdPutBack = Effect.fn("holdPutBack")(function* (target: string) {
        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const { promise, resolve } = Promise.withResolvers<void>();
        const hanging = yield* Deferred.make<void>();
        let held = true;
        const realpath = vi.mocked(NodeFSP.realpath).mockImplementation((async (path: string) => {
          if (held && path === target) {
            held = false;
            Deferred.doneUnsafe(hanging, Effect.void);
            await promise;
          }
          return native.realpath(path);
        }) as never);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => realpath.mockImplementation(native.realpath)),
        );
        return { hanging: Deferred.await(hanging), release: Effect.sync(resolve) };
      });

      it.effect.each([
        ["longer text", OLD, `${NEW}and more\n`],
        ["shorter text", OLD, "only this\n"],
        ["a BOM", `\uFEFF${OLD}`, NEW],
      ] as const)("keeps the old text: %s", ([, old, next]) =>
        Effect.gen(function* () {
          const file = yield* setup(old);
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.link(file.target, `${file.target}.hard`);
          yield* stopNextWrite(file.target, 8);
          const error = yield* file.save(next).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileSystemOperationError);
          expect(yield* file.onDisk).toBe(old);
          expect(yield* file.readRaw(`${file.target}.hard`)).toBe(old);
          expect(yield* file.copies).toEqual([]);
        }),
      );

      it.effect("leaves no part of a new file, so the next try works", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.remove(file.target);
          const write = yield* stopNextWrite(file.target, 7);
          yield* file.save(NEW, PROJECT_FILE_ABSENT_VERSION).pipe(Effect.flip);
          expect(yield* fileSystem.exists(file.target)).toBe(false);
          yield* write.end;
          yield* file.save(NEW, PROJECT_FILE_ABSENT_VERSION);
          expect(yield* file.onDisk).toBe(NEW);
        }),
      );

      it.effect("puts the old text back when its request was given up in the middle", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const { promise, resolve } = Promise.withResolvers<void>();
          const write = yield* stopNextWrite(file.target, 7, { until: promise });
          const save = yield* Effect.forkChild(file.save(NEW));
          yield* write.stopped;
          const stop = yield* Effect.forkChild(Fiber.interrupt(save), { startImmediately: true });
          resolve();
          yield* Fiber.join(stop);
          expect(yield* file.onDisk).toBe(OLD);
          expect(yield* file.copies).toEqual([]);
        }),
      );

      it.effect.each(["kill", "failForGood"] as const)(
        "puts the old text back at the next start, once, and keeps both texts: %s",
        (end) =>
          Effect.gen(function* () {
            const file = yield* setup();
            const fileSystem = yield* FileSystem.FileSystem;
            yield* file[end]();
            expect(yield* file.onDisk).toBe(HALF);

            const server = yield* startServer;
            expect(yield* file.read(server)).toBe(OLD);
            const [copy, ...more] = yield* file.copies;
            expect(more).toEqual([]);
            const kept = yield* file.readRaw(copy!);
            expect(kept).toContain(OLD);
            expect(kept).toContain(NEW);

            yield* file.changeOnDisk(HALF);
            expect(yield* file.read(yield* startServer)).toBe(HALF);
            expect(yield* fileSystem.exists(copy!)).toBe(true);
          }),
      );

      it.effect("keeps a later save with the same text as a stopped one, and drops the copy", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const server = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          yield* file.failForGood();
          const { version } = yield* server.readFile(file);
          const saved = yield* file.save("something else\n", version);
          yield* file.save(HALF, saved.version);
          expect(yield* file.copies).toEqual([]);
          expect(yield* file.read(yield* startServer)).toBe(HALF);
        }),
      );

      it.effect("touches nothing that another program wrote later, and keeps the copy", () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const replace = Effect.fn("replace")(function* (target: string, text: string) {
            yield* fileSystem.writeFileString(`${target}.new`, text);
            yield* fileSystem.rename(`${target}.new`, target);
          });

          const failed = yield* setup();
          yield* failed.failForGood();
          yield* failed.changeOnDisk(NEW);
          yield* failed.changeOnDisk(HALF);
          expect(yield* failed.read(yield* startServer)).toBe(HALF);
          expect(yield* failed.copies).toHaveLength(1);

          const replaced = yield* setup();
          yield* replaced.kill();
          yield* replace(replaced.target, HALF);
          expect(yield* replaced.read(yield* startServer)).toBe(HALF);
          expect(yield* replaced.copies).toHaveLength(1);

          const other = yield* setup();
          yield* other.kill();
          yield* other.changeOnDisk("other text\n");
          expect(yield* other.read(yield* startServer)).toBe("other text\n");
          expect(yield* other.copies).toHaveLength(1);
        }),
      );

      // HFS+ and FAT round times down, to one and two seconds.
      it.effect.each([
        ["rounded down", -1.5, OLD],
        ["5 seconds before its copy", -5, HALF],
        ["5 seconds after its copy", 5, HALF],
      ] as const)("goes by the time of the stopped write: %s", ([, seconds, expected]) =>
        Effect.gen(function* () {
          const file = yield* setup();
          yield* file.kill();
          const [copy] = yield* file.copies;
          const { ctimeMs } = yield* Effect.promise(() => NodeFSP.stat(file.target));
          const copyTime = ctimeMs / 1_000 - seconds;
          yield* Effect.promise(() => NodeFSP.utimes(copy!, copyTime, copyTime));
          expect(yield* file.read(yield* startServer)).toBe(expected);
        }),
      );

      it.effect("does not undo a save that was complete when the server stopped", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const complete = yield* Deferred.make<void>();
          const { promise, resolve } = Promise.withResolvers<void>();
          const hooked = yield* hookHandles(
            (path) => path === file.target,
            (handle) =>
              Object.defineProperty(handle, "sync", {
                value: () => {
                  Deferred.doneUnsafe(complete, Effect.void);
                  return promise;
                },
              }),
          );
          yield* Effect.forkScoped(Effect.exit(file.save(NEW)));
          yield* Effect.addFinalizer(() => Effect.sync(resolve));
          yield* Deferred.await(complete);
          yield* hooked.end;
          expect(yield* file.copies).toHaveLength(1);
          expect(yield* file.read(yield* startServer)).toBe(NEW);
          expect(yield* file.copies).toEqual([]);
        }),
      );

      it.effect.skipIf(!symlinksSupported)("leaves a file alone that was moved", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* file.kill();
          const folder = path.dirname(file.target);
          yield* fileSystem.rename(folder, `${folder}-moved`);
          yield* fileSystem.symlink(`${folder}-moved`, folder);
          const [copy] = yield* file.copies;
          const settled = yield* watchSettling(file.copiesFolder);
          yield* startServer;
          yield* settled;
          expect(yield* file.onDisk).toBe(HALF);
          expect(yield* file.copies).toEqual([copy]);
        }),
      );

      it.effect("leaves a file alone that is among the server's own files today", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;
          yield* file.kill();
          const [copy] = yield* file.copies;
          const settled = yield* watchSettling(file.copiesFolder);
          yield* startServer.pipe(
            Effect.provideService(ServerConfig.ServerConfig, {
              ...config,
              secretsDir: path.dirname(file.target),
            }),
          );
          yield* settled;
          expect(yield* file.onDisk).toBe(HALF);
          expect(yield* file.copies).toEqual([copy]);
        }),
      );

      it.effect("puts back a text of more than 64 MB", () =>
        Effect.gen(function* () {
          const old = Buffer.alloc(65 * 1024 * 1024, "old text\n").toString();
          const file = yield* setup(old);
          yield* file.kill();
          expect((yield* file.onDisk) === old).toBe(false);
          yield* file.read(yield* startServer);
          expect((yield* file.onDisk) === old).toBe(true);
          const fileSystem = yield* FileSystem.FileSystem;
          for (const copy of yield* file.copies) yield* fileSystem.remove(copy);
        }),
      );

      it.effect("syncs the copy before the first write, and the file before it is done", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const steps: Array<string> = [];
          const logSteps = (code?: string) =>
            hookHandles(
              (path) => path === file.target || path.startsWith(file.copiesFolder),
              (handle, _, path) => {
                const name = path === file.target ? "file" : "copy";
                const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
                const sync = handle.sync.bind(handle);
                Object.defineProperties(handle, {
                  write: {
                    value: (...args: Array<unknown>) => {
                      steps.push(`write ${name}`);
                      return write(...args);
                    },
                  },
                  sync: {
                    value: async () => {
                      steps.push(`sync ${name}`);
                      if (code) throw withCode(code);
                      await sync();
                    },
                  },
                });
              },
            );
          yield* logSteps();
          let { version } = yield* file.save(NEW);
          expect(steps).toEqual(["write copy", "sync copy", "write file", "sync file"]);

          // Some network and FUSE folders cannot sync.
          for (const code of ["EINVAL", "ENOTSUP", "ENOSYS"]) {
            yield* logSteps(code);
            ({ version } = yield* file.save(`${code}\n`, version));
            expect(yield* file.onDisk).toBe(`${code}\n`);
          }
          yield* logSteps("EIO");
          yield* file.save(NEW, version).pipe(Effect.flip);
          expect(yield* file.onDisk).toBe("ENOSYS\n");
          expect(yield* file.copies).toEqual([]);
        }),
      );

      it.effect("leaves no tail of a longer text that another program writes just before", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          yield* hookHandles(
            (path) => path === file.target,
            (handle, native) => {
              const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
              Object.defineProperty(handle, "write", {
                value: async (...args: Array<unknown>) => {
                  await native.writeFile(file.target, `${OLD}and a longer text\n`);
                  return write(...args);
                },
              });
            },
          );
          yield* file.save(NEW);
          expect(yield* file.onDisk).toBe(NEW);
        }),
      );

      it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
        "saves without chmod only when others cannot open the copies anyway",
        () =>
          Effect.gen(function* () {
            const file = yield* setup();
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const stateDir = path.dirname(file.copiesFolder);
            const { mode } = yield* fileSystem.stat(stateDir);
            const native = yield* Effect.promise(() =>
              vi.importActual<typeof NodeFSP>("node:fs/promises"),
            );
            const chmod = vi
              .mocked(NodeFSP.chmod)
              .mockImplementation(() => Promise.reject(withCode("ENOTSUP")));
            yield* Effect.addFinalizer(() =>
              Effect.andThen(
                Effect.sync(() => chmod.mockImplementation(native.chmod)),
                Effect.orDie(fileSystem.chmod(stateDir, mode & 0o777)),
              ),
            );
            // The server makes the folder itself.
            yield* fileSystem.remove(file.copiesFolder, { recursive: true, force: true });
            yield* fileSystem.chmod(stateDir, 0o755);
            const first = yield* file.save("first\n");

            yield* fileSystem.chmod(file.copiesFolder, 0o755);
            yield* fileSystem.chmod(stateDir, 0o700);
            const second = yield* file.save("second\n", first.version);

            yield* fileSystem.chmod(stateDir, 0o755);
            const error = yield* file.save(NEW, second.version).pipe(Effect.flip);
            expect(error).toMatchObject({ operation: "write-file" });
            expect(error).toHaveProperty("serverDiskUnwritable", undefined);
            expect(yield* file.onDisk).toBe("second\n");
            expect(yield* file.copies).toEqual([]);
          }),
      );

      it.effect("finishes at the next start what an undo left half way", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const fileSystem = yield* FileSystem.FileSystem;
          yield* file.failForGood("LINE 1\nLINE 2\nLINE 3\n", 16, 9);
          expect(yield* file.onDisk).toBe("line 1\nliNE 2\nLIne 3\n");
          expect(yield* file.read(yield* startServer)).toBe(OLD);

          // The new text is shorter, and the file was already cut to it.
          const cut = yield* setup();
          const hooked = yield* hookHandles(
            (path) => path === cut.target,
            (handle) => {
              const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
              const rooms = [3, 12, 0];
              Object.defineProperties(handle, {
                sync: { value: () => Promise.reject(withCode("EIO")) },
                write: {
                  value: async (bytes: Buffer, offset: number, _: number, position: number) => {
                    const room = rooms.shift();
                    if (!room) throw withCode("EIO");
                    return write(bytes, offset, room, position);
                  },
                },
              });
            },
          );
          yield* cut.save("XYZ").pipe(Effect.flip);
          yield* hooked.end;
          expect(yield* cut.onDisk).toBe(OLD.slice(0, 12));
          expect(yield* cut.read(yield* startServer)).toBe(OLD);

          // Times are coarse on some disks, so the text must fit as well.
          for (const theirs of ["other text\n", "", `${NEW}and more\n`]) {
            const other = yield* setup();
            yield* other.failForGood();
            yield* other.changeOnDisk(theirs);
            const [copy] = yield* other.copies;
            const { ctimeNs } = yield* Effect.promise(() =>
              NodeFSP.stat(other.target, { bigint: true }),
            );
            yield* fileSystem.rename(copy!, copy!.replace(/\.\d+$/, `.${ctimeNs}`));
            expect(yield* other.read(yield* startServer)).toBe(theirs);
          }
        }),
      );

      it.effect("puts the old text back after the folder went away during a save", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const hooked = yield* hookHandles(
            (path) => path === file.target,
            (handle) => {
              const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
              const gone = { value: () => Promise.reject(withCode("EIO")) };
              Object.defineProperty(handle, "write", {
                configurable: true,
                value: async (bytes: Buffer) => {
                  const written = await write(bytes, 0, 7, 0);
                  Object.defineProperties(handle, { write: gone, stat: gone });
                  return written;
                },
              });
            },
          );
          yield* file.save(NEW).pipe(Effect.flip);
          yield* hooked.end;
          expect(yield* file.onDisk).toBe(HALF);
          expect(yield* file.read(yield* startServer)).toBe(OLD);
        }),
      );

      it.effect("touches nothing that another program writes after an undo failed", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const hooked = yield* hookHandles(
            (path) => path === file.target,
            (handle, native) => {
              const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
              let calls = 0;
              Object.defineProperty(handle, "write", {
                value: async (bytes: Buffer) => {
                  calls += 1;
                  if (calls === 1) return write(bytes, 0, 7, 0);
                  if (calls === 3) await native.writeFile(file.target, "written just now\n");
                  throw withCode("ENOSPC");
                },
              });
            },
          );
          yield* file.save(NEW).pipe(Effect.flip);
          yield* hooked.end;
          expect(yield* file.copies).toEqual([expect.stringMatching(/\.done$/)]);
          expect(yield* file.read(yield* startServer)).toBe("written just now\n");
        }),
      );

      it.effect.each([
        ["other text", OLD, NEW, "written just now\n"],
        ["text that fits", "v1", "line a\nline b\n", "line a\n"],
      ] as const)("touches nothing that is written during an undo: %s", ([, old, next, theirs]) =>
        Effect.gen(function* () {
          const file = yield* setup(old);
          const native = yield* Effect.promise(() =>
            vi.importActual<typeof NodeFSP>("node:fs/promises"),
          );
          const write = yield* stopNextWrite(file.target, 7);
          const stopped = vi.mocked(NodeFSP.open).getMockImplementation()!;
          vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
            const handle = await stopped(path, flags, mode);
            if (path !== file.target || !opensForWriting(flags)) return handle;
            const createReadStream = handle.createReadStream.bind(handle);
            return Object.defineProperty(handle, "createReadStream", {
              value: async function* (options: Parameters<typeof createReadStream>[0]) {
                yield* createReadStream(options);
                await native.writeFile(file.target, theirs);
              },
            });
          });
          yield* file.save(next).pipe(Effect.flip);
          yield* write.end;
          expect(yield* file.onDisk).toBe(theirs);
          const copies = yield* file.copies;
          expect(yield* file.read(yield* startServer)).toBe(theirs);
          expect(copies).toEqual([expect.stringMatching(/\.done$/)]);
          // Also days later.
          const { mtimeMs } = yield* Effect.promise(() => NodeFSP.stat(copies[0]!));
          const earlier = mtimeMs / 1_000 - 3 * 24 * 60 * 60;
          yield* Effect.promise(() => NodeFSP.utimes(copies[0]!, earlier, earlier));
          expect(yield* file.read(yield* startServer)).toBe(theirs);
        }),
      );

      it.effect("touches nothing that another program writes while it is being compared", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          yield* file.kill();
          const native = yield* Effect.promise(() =>
            vi.importActual<typeof NodeFSP>("node:fs/promises"),
          );
          const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
            const handle = await native.open(path, flags, mode);
            if (path !== file.target || !opensForWriting(flags)) return handle;
            const readFile = handle.readFile.bind(handle);
            return Object.defineProperty(handle, "readFile", {
              value: async () => {
                const bytes = await readFile();
                await native.writeFile(file.target, "written just now\n");
                return bytes;
              },
            });
          });
          yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
          expect(yield* file.read(yield* startServer)).toBe("written just now\n");
          expect(yield* file.copies).toHaveLength(1);
        }),
      );

      it.effect("starts with cut-off, foreign, broken and oversized entries", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* file.kill();
          const [copy] = yield* file.copies;
          const name = path.basename(copy!);
          const raw = yield* file.readRaw(copy!);
          const entry = (digit: string) => path.join(file.copiesFolder, name.slice(0, -1) + digit);
          yield* fileSystem.remove(copy!);
          yield* fileSystem.writeFileString(entry("a"), raw.slice(0, -1));
          yield* fileSystem.writeFileString(entry("b"), `not a copy\n${raw}`);
          yield* fileSystem.writeFileString(entry("c"), raw);
          yield* fileSystem.truncate(entry("c"), 1024 * 1024 * 1024);
          yield* fileSystem.writeFileString(path.join(file.copiesFolder, "foreign"), "x");
          yield* fileSystem.makeDirectory(entry("d"));

          const settled = yield* watchSettling(file.copiesFolder);
          expect(yield* file.read(yield* startServer)).toBe(HALF);
          yield* settled;
          expect(yield* file.onDisk).toBe(HALF);
          expect((yield* file.copies).toSorted()).toEqual(
            [
              entry("b"),
              entry("c"),
              entry("d"),
              path.join(file.copiesFolder, "foreign"),
            ].toSorted(),
          );
          yield* fileSystem.remove(file.copiesFolder, { recursive: true });
        }),
      );

      it.effect("removes a kept copy after 30 days", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          yield* file.failForGood();
          yield* file.changeOnDisk("other text\n");
          yield* file.read(yield* startServer);
          const copies = yield* file.copies;
          expect(copies).toHaveLength(1);
          const { mtimeMs } = yield* Effect.promise(() => NodeFSP.stat(copies[0]!));
          yield* TestClock.setTime(mtimeMs + 31 * 24 * 60 * 60 * 1000);
          yield* file.read(yield* startServer);
          expect(yield* file.copies).toEqual([]);
        }).pipe(Effect.provide(TestClock.layer())),
      );

      it.effect("refuses the save and touches nothing when the copy cannot be written", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const native = yield* Effect.promise(() =>
            vi.importActual<typeof NodeFSP>("node:fs/promises"),
          );
          for (const [code, serverDiskUnwritable, isCutOff] of [
            ["ENOSPC", true, false],
            ["ENOSPC", true, true],
            ["EROFS", true, false],
            ["EIO", undefined, true],
          ] as const) {
            const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
              if (!String(path).startsWith(file.copiesFolder)) {
                return native.open(path, flags, mode);
              }
              if (!isCutOff) throw withCode(code);
              const handle = await native.open(path, flags, mode);
              const write = handle.write.bind(handle) as (...args: Array<unknown>) => unknown;
              return Object.defineProperty(handle, "write", {
                value: async (bytes: Buffer) => {
                  await write(bytes, 0, 5, 0);
                  throw withCode(code);
                },
              });
            });
            const error = yield* file.save(NEW).pipe(Effect.flip);
            open.mockImplementation(native.open);
            expect(error).toMatchObject({ operation: "write-file" });
            expect(error).toHaveProperty("serverDiskUnwritable", serverDiskUnwritable);
            expect(yield* file.copies).toEqual([]);
          }
          expect(yield* file.onDisk).toBe(OLD);
          yield* stopNextWrite(file.target, 7);
          expect(yield* file.save(NEW).pipe(Effect.flip)).toHaveProperty(
            "serverDiskUnwritable",
            undefined,
          );
        }),
      );

      it.effect("refuses a file that changes or goes away while its copy is written", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          yield* beforeNextWrite((native) => native.writeFile(file.target, "theirs\n"));
          const changed = yield* file.save(NEW).pipe(Effect.flip);
          expect(changed).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFileChangedError);
          expect(yield* file.onDisk).toBe("theirs\n");

          const gone = yield* setup();
          yield* beforeNextWrite((native) => native.rm(gone.target));
          expect(yield* gone.save(NEW).pipe(Effect.flip)).toMatchObject({
            currentVersion: PROJECT_FILE_ABSENT_VERSION,
          });
          expect([...(yield* file.copies), ...(yield* gone.copies)]).toEqual([]);
        }),
      );

      it.effect("does not put the old text over another program's in the middle of a save", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const { promise, resolve } = Promise.withResolvers<void>();
          const write = yield* stopNextWrite(file.target, 7, { until: promise });
          const save = yield* Effect.forkChild(Effect.exit(file.save(NEW)));
          yield* write.stopped;
          yield* file.changeOnDisk("theirs\n");
          resolve();
          expect((yield* Fiber.join(save))._tag).toBe("Failure");
          expect(yield* file.onDisk).toBe("theirs\n");
          expect(yield* file.copies).toEqual([expect.stringMatching(/\.done$/)]);
        }),
      );

      it.effect("changes the file itself, and keeps its copies private", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem.chmod(file.target, 0o755);
          const before = yield* fileSystem.stat(file.target);
          const folder = path.dirname(file.target);
          yield* Effect.acquireRelease(fileSystem.chmod(folder, 0o555), () =>
            Effect.orDie(fileSystem.chmod(folder, 0o755)),
          );
          yield* fileSystem.makeDirectory(file.copiesFolder, { recursive: true });
          yield* fileSystem.chmod(file.copiesFolder, 0o777);

          yield* file.save(NEW);
          const after = yield* fileSystem.stat(file.target);
          expect(after).toMatchObject({ ino: before.ino, mode: before.mode });
          expect(yield* fileSystem.readDirectory(folder)).toEqual(["note.md"]);
          expect(yield* file.copies).toEqual([]);

          const next = yield* setup();
          yield* next.failForGood();
          if (HostProcess.Platform.defaultValue() === "win32") return;
          expect((yield* fileSystem.stat(next.copiesFolder)).mode & 0o777).toBe(0o700);
          expect((yield* fileSystem.stat((yield* next.copies)[0]!)).mode & 0o777).toBe(0o600);
        }),
      );

      it.effect("logs paths and never text", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const logged: Array<string> = [];
          const collect = Effect.provide(
            Logger.layer([
              Logger.make((entry) => logged.push(Logger.formatLogFmt.log(entry as never))),
            ]),
          );
          yield* file.failForGood().pipe(collect);
          yield* file.read(yield* startServer.pipe(collect));
          // The suite shares one state folder, so other tests' copies are logged as well.
          expect(logged.filter((line) => line.includes(file.target))).toHaveLength(2);
          for (const line of logged) {
            expect(line).toContain("unfinished-saves");
            expect(line).not.toMatch(/line \d/i);
          }
        }),
      );

      const COPY_PATHS = [
        "absolute",
        "parent steps",
        "workspace is the folder",
        "above it",
      ] as const;
      it.effect.each([
        ...COPY_PATHS,
        ...(symlinksSupported ? (["link to the folder", "link to the copy"] as const) : []),
        ...(HostProcess.Platform.defaultValue() === "linux" ? [] : (["other case"] as const)),
      ])("does not serve a copy: %s", (way) =>
        Effect.gen(function* () {
          const file = yield* setup();
          const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* file.failForGood();
          const copy = (yield* file.copies)[0]!;
          const name = path.basename(copy);
          const stateDir = path.dirname(file.copiesFolder);
          const above = path.dirname(stateDir);
          const { cwd } = file;
          if (way === "link to the folder") {
            yield* fileSystem.symlink(file.copiesFolder, path.join(cwd, "link"));
          }
          if (way === "link to the copy") yield* fileSystem.symlink(copy, path.join(cwd, "link"));
          const input = {
            absolute: { cwd, relativePath: copy },
            "parent steps": {
              cwd,
              relativePath: `${stateDir}/logs/../unfinished-saves/${name}`,
            },
            "workspace is the folder": { cwd: file.copiesFolder, relativePath: name },
            "above it": { cwd: above, relativePath: path.relative(above, copy) },
            "link to the folder": { cwd, relativePath: path.join(cwd, "link", name) },
            "link to the copy": { cwd, relativePath: path.join(cwd, "link") },
            "other case": {
              cwd,
              relativePath: path.join(stateDir, "UNFINISHED-SAVES", name.toUpperCase()),
            },
          }[way];
          yield* fileSystem.makeDirectory(path.join(stateDir, "logs"), { recursive: true });
          const error = yield* files.readFile(input).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }),
      );

      it.effect("keeps its copies out of search in a workspace around them", () =>
        Effect.gen(function* () {
          const file = yield* setup("needle old\n");
          const entries = yield* WorkspaceEntries.WorkspaceEntries;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = path.dirname(file.copiesFolder);
          yield* file.failForGood();
          yield* fileSystem.writeFileString(path.join(cwd, "seen.txt"), "needle\n");
          const options = {
            limit: 50,
            caseSensitive: false,
            wholeWord: false,
            useRegex: false,
          };
          const found = yield* entries.searchContents({ cwd, query: "needle", ...options });
          expect(found.matches.map((match) => match.path)).toEqual(["seen.txt"]);
          const listings = [
            yield* entries.list({ cwd }),
            yield* entries.search({
              cwd,
              query: path.basename((yield* file.copies)[0]!),
              limit: 50,
            }),
          ];
          const names = listings.flatMap((listing) => listing.entries.map((entry) => entry.path));
          expect(names.filter((name) => name.includes("unfinished-saves"))).toEqual([]);
          for (const input of [
            { cwd, directoryPath: "unfinished-saves" },
            { cwd: file.copiesFolder, directoryPath: "" },
          ]) {
            expect((yield* entries.list(input)).entries).toEqual([]);
          }
          if (symlinksSupported) {
            yield* fileSystem.symlink(file.copiesFolder, path.join(file.cwd, "link"));
            yield* fileSystem.symlink((yield* file.copies)[0]!, path.join(file.cwd, "link.txt"));
          }
          // Git lists the ignored files of a folder one by one when it tracks another file in it.
          yield* Effect.addFinalizer(() =>
            Effect.orDie(
              fileSystem.remove(path.join(cwd, ".git"), { recursive: true, force: true }),
            ),
          );
          for (const args of [
            ["init", "--quiet"],
            ["add", "--force", "unfinished-saves/.gitignore"],
          ]) {
            yield* Effect.promise(
              () =>
                new Promise<void>((resolve, reject) =>
                  NodeChildProcess.execFile("git", ["-C", cwd, ...args], (error) =>
                    error ? reject(error) : resolve(),
                  ),
                ),
            );
          }
          for (const around of [file.copiesFolder, file.cwd]) {
            const inside = yield* entries.searchContents({ cwd: around, query: "old", ...options });
            const hits = inside.matches.map((match) => match.path);
            expect(hits.filter((hit) => hit !== "docs/note.md")).toEqual([]);
            const ignored = yield* entries.listIgnoredFiles({ cwd: around });
            expect(ignored.files).toEqual([]);
          }
        }),
      );

      it.effect(
        "lets reads and saves go on when putting back hangs, and never undoes the save",
        () =>
          Effect.gen(function* () {
            const file = yield* setup();
            const unrelated = yield* setup("unrelated\n");
            // Its copy stays, so that there is one to look at last.
            yield* (yield* setup()).failForGood();
            yield* file.kill();
            const { hanging, release } = yield* holdPutBack(file.target);
            const settled = yield* watchSettling(file.copiesFolder);

            const server = yield* startServer;
            yield* hanging;
            expect(yield* unrelated.read(server)).toBe("unrelated\n");
            const read = yield* Effect.forkChild(file.read(server), { startImmediately: true });
            yield* unrelated.read(server);
            expect(read.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("3 seconds");
            expect(yield* Fiber.join(read)).toBe(HALF);

            const { version } = yield* server.readFile(file);
            yield* file.save(HALF, version, server);
            yield* release;
            yield* settled;
            expect(yield* file.onDisk).toBe(HALF);
            // The next start would do what this one left undone.
            expect((yield* file.copies).filter((copy) => !copy.endsWith(".done"))).toEqual([]);
            expect(yield* file.read(yield* startServer)).toBe(HALF);
          }).pipe(Effect.provide(TestClock.layer())),
      );

      it.effect("lets a save wait for the old text that it starts from", () =>
        Effect.gen(function* () {
          const file = yield* setup();
          const unrelated = yield* setup("unrelated\n");
          yield* file.kill();
          const { hanging, release } = yield* holdPutBack(file.target);
          const server = yield* startServer;
          yield* hanging;
          const save = yield* Effect.forkChild(file.save("my next text\n", file.version, server), {
            startImmediately: true,
          });
          yield* unrelated.save("as long as a save takes\n", unrelated.version, server);
          expect(save.pollUnsafe()).toBeUndefined();
          yield* release;
          yield* Fiber.join(save);
          expect(yield* file.onDisk).toBe("my next text\n");
        }),
      );
    });

    it.effect("rejects writes outside the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;

        for (const relativePath of ["../escape.md", "../escape.md ", " folder/../../escape.md"]) {
          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath, contents: "# nope\n" })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }

        const escapedPath = path.resolve(cwd, "..", "escape.md");
        const escapedStat = yield* fileSystem
          .stat(escapedPath)
          .pipe(Effect.orElseSucceed(() => null));
        expect(escapedStat).toBeNull();
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects writes through symlinks that resolve outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "existing.md", "outside\n");
          yield* fileSystem.symlink(outsideDir, path.join(cwd, "linked-dir"));
          yield* fileSystem.symlink(
            path.join(outsideDir, "existing.md"),
            path.join(cwd, "linked-file.md"),
          );
          yield* fileSystem.symlink(
            path.join(outsideDir, "missing.md"),
            path.join(cwd, "dangling.md"),
          );

          for (const relativePath of [
            "linked-dir/new.md",
            "linked-dir/nested/new.md",
            "linked-file.md",
          ]) {
            const error = yield* workspaceFileSystem
              .writeFile({ cwd, relativePath, contents: "# nope\n" })
              .pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          }
          const danglingError = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: "dangling.md", contents: "# nope\n" })
            .pipe(Effect.flip);
          expect(danglingError).toBeInstanceOf(
            WorkspaceFileSystem.WorkspaceFileSystemOperationError,
          );
          expect(danglingError).toMatchObject({ operation: "realpath-target" });

          expect((yield* fileSystem.readDirectory(outsideDir)).toSorted()).toEqual(["existing.md"]);
          expect(yield* fileSystem.readFileString(path.join(outsideDir, "existing.md"))).toBe(
            "outside\n",
          );
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "writes through symlinks that stay inside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const parentDir = yield* makeTempDir;
          const cwd = path.join(parentDir, "workspace");
          const cwdAlias = path.join(parentDir, "workspace-alias");
          yield* writeTextFile(cwd, "docs/README.md", "old\n");
          yield* fileSystem.symlink(path.join(cwd, "docs"), path.join(cwd, "docs-alias"));
          yield* fileSystem.symlink("docs/README.md", path.join(cwd, "README.md"));
          yield* fileSystem.symlink(cwd, cwdAlias);

          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "docs-alias/plans/plan.md",
            contents: "# Plan\n",
          });
          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "README.md",
            contents: "new\n",
          });
          yield* workspaceFileSystem.writeFile({
            cwd: cwdAlias,
            relativePath: "notes.md",
            contents: "notes\n",
          });
          // `..` after a link in cwd is resolved by name, as for the relative path.
          yield* fileSystem.symlink(path.join(cwd, "docs/plans"), path.join(cwd, "plans-alias"));
          yield* workspaceFileSystem.writeFile({
            cwd: `${path.join(cwd, "plans-alias")}${path.sep}..`,
            relativePath: "dotdot.md",
            contents: "dotdot\n",
          });

          expect(yield* fileSystem.readFileString(path.join(cwd, "docs/plans/plan.md"))).toBe(
            "# Plan\n",
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, "docs/README.md"))).toBe("new\n");
          expect(yield* fileSystem.readLink(path.join(cwd, "README.md"))).toBe("docs/README.md");
          expect(yield* fileSystem.readFileString(path.join(cwd, "notes.md"))).toBe("notes\n");
          expect(yield* fileSystem.readFileString(path.join(cwd, "dotdot.md"))).toBe("dotdot\n");
        }),
    );

    // On Windows `\` is a separator, so the name cannot exist there.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "keeps a backslash in a file name as part of the name",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "a\\b.md", "old\n");

          yield* workspaceFileSystem.writeFile({ cwd, relativePath: "a\\b.md", contents: "new\n" });

          expect(
            (yield* workspaceFileSystem.readFile({ cwd, relativePath: "a\\b.md" })).contents,
          ).toBe("new\n");
          expect(yield* fileSystem.readDirectory(cwd)).toEqual(["a\\b.md"]);
        }),
    );

    it.effect("refuses writes into git's own folders", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, ".git/config", "[core]\n");
        yield* writeTextFile(cwd, ".bare/HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(cwd, ".bare/objects/info/packs");
        yield* writeTextFile(cwd, ".bare/refs/heads/main");
        yield* writeTextFile(cwd, ".bare/hooks/pre-push.sample");
        // Only a linked worktree's `.git` file ends the upward check, not any `.git` folder.
        yield* fileSystem.makeDirectory(path.join(cwd, ".bare/hooks/.git"));
        yield* writeTextFile(cwd, ".bare/worktrees/main/HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(cwd, ".bare/worktrees/main/commondir", "../..\n");
        if (symlinksSupported) yield* fileSystem.symlink(".git", path.join(cwd, "docs"));

        for (const [folder, relativePath] of [
          [cwd, ".git/config"],
          [cwd, ".git/hooks/pre-commit"],
          [cwd, "sub/.git"],
          [cwd, ".GIT/config"],
          [cwd, ".gıt/config"],
          [cwd, ".git. /config"],
          [cwd, ".git::$INDEX_ALLOCATION/config"],
          [cwd, "GIT~1/config"],
          [path.join(cwd, ".git"), "config"],
          [cwd, ".bare/config"],
          [path.join(cwd, ".bare"), "hooks/post-checkout"],
          [path.join(cwd, ".bare/hooks"), "post-checkout"],
          [path.join(cwd, ".bare/worktrees/main"), "commondir"],
          ...(symlinksSupported ? [[cwd, "docs/config"] as const] : []),
        ] as const) {
          const error = yield* workspaceFileSystem
            .writeFile({ cwd: folder, relativePath, contents: "[core]\n\tfsmonitor = x\n" })
            .pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
        }

        expect(yield* fileSystem.readFileString(path.join(cwd, ".git/config"))).toBe("[core]\n");
        expect(yield* fileSystem.exists(path.join(cwd, ".bare/config"))).toBe(false);
        expect((yield* fileSystem.readDirectory(path.join(cwd, ".bare/hooks"))).toSorted()).toEqual(
          [".git", "pre-push.sample"],
        );
        expect(yield* fileSystem.exists(path.join(cwd, "sub"))).toBe(false);
        expect(
          yield* fileSystem.readFileString(path.join(cwd, ".bare/worktrees/main/commondir")),
        ).toBe("../..\n");
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "refuses writes through a git config that links to a file outside git's folders",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "shared/config", "[core]\n");
          yield* fileSystem.makeDirectory(path.join(cwd, ".git"));
          yield* fileSystem.symlink("../shared/config", path.join(cwd, ".git/config"));

          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: ".git/config", contents: "[core]\n\tfsmonitor = x\n" })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          expect(yield* fileSystem.readFileString(path.join(cwd, "shared/config"))).toBe(
            "[core]\n",
          );
        }),
    );

    it.effect("writes files that sit beside git's folders", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parentDir = yield* makeTempDir;
        const bare = path.join(parentDir, "repo.git");
        yield* writeTextFile(bare, "HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(bare, "objects/info/packs");
        yield* writeTextFile(bare, "refs/heads/main");
        yield* writeTextFile(bare, "main/.git", `gitdir: ${path.join(bare, "worktrees/main")}\n`);

        for (const [cwd, relativePath] of [
          [path.join(bare, "main"), ".gitignore"],
          [path.join(bare, "main"), ".gitattributes"],
          [path.join(bare, "main"), ".github/workflows/ci.yml"],
          [path.join(bare, "main"), "vendor/lib.git/README.md"],
          [path.join(bare, "main/.github"), "CODEOWNERS"],
          [bare, "main/plan.md"],
        ] as const) {
          yield* workspaceFileSystem.writeFile({ cwd, relativePath, contents: "ok\n" });
          expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("ok\n");
        }
      }),
    );
  });
});
