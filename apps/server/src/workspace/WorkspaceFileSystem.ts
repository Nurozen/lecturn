// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  type FilesystemEntryMetadata,
  type FilesystemGetMetadataInput,
  type FilesystemGetMetadataResult,
  PROJECT_FILE_ABSENT_VERSION,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
  type ProjectWriteFileResult,
} from "@lecturn/contracts";
import { expandHomePath } from "@lecturn/provider-core/server/pathExpansion";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as KeyedLock from "@lecturn/shared/KeyedLock";
import { isNetworkPath } from "@lecturn/shared/path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import {
  isRefusedAs,
  isServerInternalFileError,
  logRefusal,
  makeIsServerInternalPath,
  makeServerInternalFiles,
  UNFINISHED_SAVES_FOLDER,
} from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { fileHeaderMimeType } from "./fileHeaderMimeType.ts";
import { toHostDrivePath } from "./hostDrivePath.ts";
import * as UnfinishedSaves from "./unfinishedSaves.ts";

const PROJECT_READ_FILE_MAX_BYTES = 1024 * 1024;

// NTFS reaches .git through trailing dots/spaces, stream suffixes and GIT~1; compare uppercased names.
const isGitMetadataName = (segment: string) => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
};

export class WorkspaceFileSystemOperationError extends Schema.TaggedError<WorkspaceFileSystemOperationError>()(
  "WorkspaceFileSystemOperationError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    operationPath: Schema.String,
    operation: Schema.Literals([
      "realpath-workspace-root",
      "realpath-target",
      "open",
      "stat",
      "read",
      "close",
      "make-directory",
      "write-file",
    ]),
    serverDiskUnwritable: Schema.optional(Schema.Boolean),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Workspace file operation '${this.operation}' failed at '${this.operationPath}' for resolved path '${this.resolvedPath}' (requested as '${this.relativePath}' in '${this.workspaceRoot}').`;
  }
}

export class WorkspaceFilePathEscapeError extends Schema.TaggedError<WorkspaceFilePathEscapeError>()(
  "WorkspaceFilePathEscapeError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedWorkspaceRoot: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' resolves outside workspace root '${this.workspaceRoot}': ${this.resolvedPath}`;
  }
}

export class WorkspacePathNotFileError extends Schema.TaggedError<WorkspacePathNotFileError>()(
  "WorkspacePathNotFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace path '${this.relativePath}' in '${this.workspaceRoot}' is not a file: ${this.resolvedPath}`;
  }
}

export class WorkspaceBinaryFileError extends Schema.TaggedError<WorkspaceBinaryFileError>()(
  "WorkspaceBinaryFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' is binary and cannot be previewed as text.`;
  }
}

export class WorkspaceFileChangedError extends Schema.TaggedError<WorkspaceFileChangedError>()(
  "WorkspaceFileChangedError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    currentVersion: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' changed since it was read.`;
  }
}

export const WorkspaceFileSystemError = Schema.Union([
  WorkspaceFileSystemOperationError,
  WorkspaceFilePathEscapeError,
  WorkspacePathNotFileError,
  WorkspaceBinaryFileError,
  WorkspaceFileChangedError,
]);
export type WorkspaceFileSystemError = typeof WorkspaceFileSystemError.Type;

export class WorkspaceFileSystem extends Context.Service<
  WorkspaceFileSystem,
  {
    readonly getMetadata: (
      input: FilesystemGetMetadataInput,
    ) => Effect.Effect<FilesystemGetMetadataResult>;

    readonly readFile: (
      input: ProjectReadFileInput,
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    /** Writes inside a known workspace only. */
    readonly writeFile: (
      input: ProjectWriteFileInput,
    ) => Effect.Effect<
      ProjectWriteFileResult,
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
  }
>()("lecturn/workspace/WorkspaceFileSystem") {}

const UTF8_BOM = "\uFEFF";

const hasUtf8Bom = (bytes: Buffer) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;

/** A BOM is left out, since reads drop it and writes keep it. */
const textVersion = (bytes: Buffer): string =>
  NodeCrypto.createHash("sha256")
    .update(hasUtf8Bom(bytes) ? bytes.subarray(3) : bytes)
    .digest("hex");

const SERVER_DISK_CODES: ReadonlyArray<unknown> = ["ENOSPC", "EDQUOT", "EROFS"];

class StoppedSaveError extends Schema.TaggedError<StoppedSaveError>()("StoppedSaveError", {
  cause: Schema.Defect(),
}) {}
const tryStoppedSave = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new StoppedSaveError({ cause }) });

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const serverFiles = yield* makeServerInternalFiles;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const writeLocks = yield* KeyedLock.make<string>();
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const copiesFolder = path.join(stateDir, UNFINISHED_SAVES_FOLDER);
  const copies = yield* Effect.promise(() => UnfinishedSaves.listCopies(copiesFolder));
  /** Files that a stopped save may have left half written, by `copyKey`. */
  const unsettled = new Map<string, Deferred.Deferred<void>>();
  for (const { key, settled } of copies) {
    if (key && !settled) unsettled.set(key, yield* Deferred.make<void>());
  }

  const settleStoppedSave = Effect.fn("WorkspaceFileSystem.settleStoppedSave")(
    function* (copyPath: string, key: string) {
      const copy = yield* tryStoppedSave(() => UnfinishedSaves.readCopy(copyPath));
      if (!copy) return yield* tryStoppedSave(() => NodeFSP.rm(copyPath, { force: true }));
      if (yield* isServerInternalPath(copy.filePath)) {
        return yield* new StoppedSaveError({ cause: new Error("The file is the server's own.") });
      }
      const settle = (write: boolean) =>
        tryStoppedSave(() => UnfinishedSaves.settleCopy(copy, write));
      // Looks without the lock first, as a folder that hangs must not hold up a save.
      let state = yield* settle(false);
      if (state === "stopped") {
        state = yield* writeLocks.withLock(
          copy.filePath,
          Effect.suspend(() =>
            unsettled.has(key) ? settle(true) : Effect.succeed("stopped" as const),
          ).pipe(Effect.uninterruptible),
        );
      }
      if (state === "whole" || state === "stopped") return;
      yield* Effect.logWarning(
        state === "put back"
          ? "The server stopped during a save. The file has its old text again."
          : "The server stopped during a save. The file looks changed since, so it stays as it is.",
        { file: copy.filePath, copyWithBothTexts: `${copyPath}.done` },
      );
    },
    (effect, copyPath) =>
      effect.pipe(
        Effect.catch(({ cause }) =>
          Effect.logWarning("A copy of a stopped save could not be used.", { copyPath, cause }),
        ),
      ),
  );
  if (copies.length > 0) {
    yield* Effect.gen(function* () {
      // One at a time: folders that hang would else take all of Node's file threads.
      for (const { copyPath, key, settled } of copies) {
        if (settled) continue;
        if (key) yield* settleStoppedSave(copyPath, key);
        else yield* Effect.logWarning("Not a copy of a stopped save.", { copyPath });
        const waiting = key && unsettled.get(key);
        if (waiting) yield* Deferred.succeed(waiting, undefined);
      }
      const now = yield* Clock.currentTimeMillis;
      yield* Effect.promise(() => UnfinishedSaves.removeExpiredCopies(copiesFolder, now));
    }).pipe(Effect.forkScoped);
  }

  /** Reads and saves of such a file wait for its old text, but go on when its folder hangs. */
  const awaitPutBack = Effect.fnUntraced(function* (filePath: string) {
    const waiting = unsettled.size > 0 && unsettled.get(UnfinishedSaves.copyKey(filePath));
    if (!waiting) return;
    yield* Deferred.await(waiting).pipe(Effect.timeoutOption("3 seconds"));
    yield* Deferred.succeed(waiting, undefined);
  });

  const toHostPath = (requestedPath: string) =>
    toHostDrivePath(requestedPath).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

  const metadataForPath = Effect.fnUntraced(function* (requestedPath: string) {
    const expandedPath = expandHomePath(
      yield* toHostPath(requestedPath),
      yield* HostProcess.HomeDirectory,
    );
    // Chips ask as soon as an agent's message renders, and touching a network
    // path makes Windows sign in to its host with the user's NTLM credentials.
    if (!path.isAbsolute(expandedPath) || isNetworkPath(expandedPath)) return null;
    const stat = yield* fileSystem.stat(expandedPath).pipe(Effect.option);
    // Server state files answer like missing paths, as readFile refuses them.
    if (stat._tag === "None" || (yield* isServerInternalPath(expandedPath))) return null;
    if (stat.value.type === "Directory") return { kind: "directory" } as const;
    if (stat.value.type !== "File") return { kind: "other" } as const;
    let mimeType: string | undefined;
    if (path.extname(expandedPath) === "" && stat.value.size > 0) {
      mimeType = yield* Effect.tryPromise({
        try: async () => {
          const handle = await NodeFSP.open(
            expandedPath,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
          );
          try {
            if (!(await handle.stat()).isFile()) return undefined;
            const buffer = Buffer.alloc(512);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            return fileHeaderMimeType(buffer.subarray(0, bytesRead));
          } finally {
            await handle.close();
          }
        },
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));
    }
    return {
      kind: "file",
      byteLength: Number(stat.value.size),
      ...(mimeType === undefined ? {} : { mimeType }),
    } satisfies FilesystemEntryMetadata;
  });

  const getMetadata: WorkspaceFileSystem["Service"]["getMetadata"] = Effect.fn(
    "WorkspaceFileSystem.getMetadata",
  )(function* (input) {
    const paths = [...new Set(input.paths)];
    const entries = yield* Effect.forEach(paths, metadataForPath, { concurrency: 8 });
    const byPath = new Map(paths.map((value, index) => [value, entries[index] ?? null]));
    return { entries: input.paths.map((value) => byPath.get(value) ?? null) };
  });

  /** Both paths must already be real paths. */
  const isInsideRealRoot = (realWorkspaceRoot: string, realPath: string) => {
    const relative = path.relative(realWorkspaceRoot, realPath);
    return !(
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    );
  };

  // Reject Git folders, including renamed bare repos whose config/hooks can execute; paths must be normalized.
  // Stop at linked worktrees' .git files since worktrees can sit inside bare repos.
  const isInGitFolder = async (absolutePath: string) => {
    if (absolutePath.split(path.sep).some(isGitMetadataName)) return true;
    for (let folder = path.dirname(absolutePath); ; folder = path.dirname(folder)) {
      const [head, commondir, objects, refs, dotGit] = await Promise.all(
        ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
          NodeFSP.lstat(path.join(folder, name)).catch((error: NodeJS.ErrnoException) => {
            // Any other failure leaves the folder unknown, so the write is refused.
            if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
            throw error;
          }),
        ),
      );
      // Git recognizes HEAD with commondir or objects/refs as a repository.
      if (head && (commondir || (objects && refs))) return true;
      if (dotGit?.isFile() || path.dirname(folder) === folder) return false;
    }
  };

  /**
   * Workspace-relative paths must stay inside the root, symlinks included. An
   * absolute or `~/` path reads a host file in place, such as a report an agent
   * wrote to a temp directory; it gets no root check. A network path does, since
   * Windows signs in to its host with the user's NTLM credentials.
   */
  const resolveReadTarget = Effect.fn("WorkspaceFileSystem.resolveReadTarget")(function* (
    input: ProjectReadFileInput,
  ) {
    const requestedPath = input.relativePath;
    const hostPath =
      requestedPath.startsWith("~/") || requestedPath.startsWith("~\\")
        ? expandHomePath(requestedPath, yield* HostProcess.HomeDirectory)
        : yield* toHostPath(requestedPath);
    if (
      isNetworkPath(hostPath) &&
      !KnownWorkspaces.isWithinRoot(path, path.resolve(hostPath), path.resolve(input.cwd))
    ) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    if (path.isAbsolute(hostPath)) {
      // Native realpath hands Windows a `\\?\` path as written, `..` included,
      // so a network path must be the resolved one the check above approved.
      // Others keep POSIX `link/..` semantics, which resolving first would change.
      const absolutePath = isNetworkPath(hostPath) ? path.resolve(hostPath) : hostPath;
      const realTargetPath = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(absolutePath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: absolutePath,
            operationPath: absolutePath,
            operation: "realpath-target",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      );
      return { relativePath: requestedPath, realTargetPath };
    }

    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });

    const realWorkspaceRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    }).pipe(
      // Storage cleanup removes idle worktrees but keeps their path, so nothing below them exists.
      Effect.catchIf(
        (error) =>
          input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
        () => Effect.succeed(null),
      ),
    );
    if (realWorkspaceRoot === null) {
      return { relativePath: target.relativePath, realTargetPath: null };
    }
    const resolved = yield* Effect.tryPromise({
      try: async () => {
        let candidate = target.absolutePath;
        for (;;) {
          try {
            return {
              realTargetPath: path.join(
                await NodeFSP.realpath(candidate),
                path.relative(candidate, target.absolutePath),
              ),
              exists: candidate === target.absolutePath,
            };
          } catch (error) {
            if (!input.allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") {
              throw error;
            }
            // Like writes, missing reads must check the nearest existing ancestor.
            // An existing entry that cannot resolve is a dangling link, not absence.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              (cause: NodeJS.ErrnoException) => {
                if (cause.code !== "ENOENT") throw cause;
                return false;
              },
            );
            if (exists || path.dirname(candidate) === candidate) throw error;
            candidate = path.dirname(candidate);
          }
        }
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    if (!isInsideRealRoot(realWorkspaceRoot, resolved.realTargetPath)) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: resolved.realTargetPath,
      });
    }
    return {
      relativePath: target.relativePath,
      realTargetPath: resolved.exists ? resolved.realTargetPath : null,
    };
  });

  const causeOf = (error: object) => ("cause" in error ? error.cause : undefined);
  /**
   * Another program can replace a file by renaming while it is opened here. Nothing is written
   * then, and all is done once more, except for a new file, which is there by then. A file that is
   * the server's own answers like its path.
   */
  const checkedAgain = <A, E extends object, R>(
    effect: Effect.Effect<A, E, R>,
    input: { readonly cwd: string; readonly relativePath: string },
  ) =>
    effect.pipe(
      Effect.retry({ times: 1, while: (error) => isRefusedAs(causeOf(error), "replaced") }),
      Effect.tapError((error) =>
        logRefusal(path.join(input.cwd, input.relativePath), causeOf(error)),
      ),
      Effect.mapError((error) =>
        isRefusedAs(causeOf(error), "own")
          ? new WorkspacePaths.WorkspacePathOutsideRootError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
            })
          : error,
      ),
    );

  const readFile: WorkspaceFileSystem["Service"]["readFile"] = Effect.fn(
    "WorkspaceFileSystem.readFile",
  )(function* (input) {
    const target = yield* resolveReadTarget(input);
    const absentResult = {
      relativePath: target.relativePath,
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    };
    const realTargetPath = target.realTargetPath;
    if (realTargetPath === null) return absentResult;
    if (yield* isServerInternalPath(realTargetPath)) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    yield* awaitPutBack(realTargetPath);

    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        // Non-blocking opens prevent FIFO hangs before stat rejects them; Windows lacks the flag.
        try: () =>
          NodeFSP.open(
            realTargetPath,
            NodeFS.constants.O_RDONLY | UnfinishedSaves.REAL_PATH_GUARDS,
          ),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: realTargetPath,
            operation: "open",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      ),
      (handle) =>
        Effect.gen(function* () {
          if (handle === null) return absentResult;
          const stat = yield* Effect.tryPromise({
            try: async () => {
              await serverFiles.refuse(handle, realTargetPath);
              return handle.stat();
            },
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "stat",
                cause,
              }),
          });
          if (!stat.isFile()) {
            return yield* new WorkspacePathNotFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          }

          const bytesToRead = Math.min(stat.size, PROJECT_READ_FILE_MAX_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          let offset = 0;
          while (offset < bytesToRead) {
            const { bytesRead } = yield* Effect.tryPromise({
              try: () => handle.read(buffer, offset, bytesToRead - offset, offset),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "read",
                  cause,
                }),
            });
            if (bytesRead <= 0) break;
            offset += bytesRead;
          }
          const fileBytes = buffer.subarray(0, offset);
          const truncated = stat.size > PROJECT_READ_FILE_MAX_BYTES;
          const binaryFileError = () =>
            new WorkspaceBinaryFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          if (fileBytes.includes(0)) return yield* binaryFileError();
          // Fatal decoding rejects invalid UTF-8, since U+FFFD contents would corrupt the file on save.
          // Streaming decode drops a character the byte limit split, instead of rejecting it.
          const contents = yield* Effect.try({
            try: () =>
              new TextDecoder("utf-8", { fatal: true }).decode(fileBytes, { stream: truncated }),
            catch: binaryFileError,
          });
          const version = truncated ? undefined : textVersion(fileBytes);
          return {
            relativePath: target.relativePath,
            contents,
            byteLength: stat.size,
            truncated,
            ...(version === undefined ? {} : { version }),
          };
        }),
      (handle) =>
        handle === null
          ? Effect.void
          : Effect.tryPromise({
              try: () => handle.close(),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "close",
                  cause,
                }),
            }),
    );
  }, checkedAgain);

  // Resolve existing ancestors and reject dangling links so creation cannot follow symlinks outside root.
  const resolveWriteTarget = Effect.fn("WorkspaceFileSystem.resolveWriteTarget")(function* (
    input: ProjectWriteFileInput,
  ) {
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const realWorkspaceRoot = yield* Effect.tryPromise({
      // Resolve `..` in cwd the way the relative path was resolved, before following links.
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });

    // Split the host path, not the display relativePath: on POSIX `\` is a file name character.
    const segments = path.relative(input.cwd, target.absolutePath).split(path.sep);
    const realTargetPath = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await NodeFSP.realpath(candidate), ...segments.slice(depth));
          } catch (error) {
            // Only a missing entry is skipped; one that exists but cannot resolve is a dangling link.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    // The path as named is checked too: a `.git/config` symlink resolves away the `.git`.
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);
    const inGitFolder = Effect.fn("WorkspaceFileSystem.inGitFolder")((checkedPath: string) =>
      Effect.tryPromise({
        try: () => isInGitFolder(checkedPath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: checkedPath,
            operation: "stat",
            cause,
          }),
      }),
    );
    if (
      !isInsideRealRoot(realWorkspaceRoot, realTargetPath) ||
      (yield* inGitFolder(realTargetPath)) ||
      (yield* inGitFolder(namedTargetPath))
    ) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }
    return { relativePath: target.relativePath, realTargetPath };
  });

  const writeTarget = Effect.fn("WorkspaceFileSystem.writeTarget")(function* (
    input: ProjectWriteFileInput,
    target: Effect.Success<ReturnType<typeof resolveWriteTarget>>,
  ) {
    const realTargetPath = target.realTargetPath;
    const outside = new WorkspacePaths.WorkspacePathOutsideRootError({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const refuseServerFile = Effect.gen(function* () {
      if (yield* isServerInternalPath(realTargetPath)) return yield* outside;
    });
    yield* refuseServerFile;
    const failed = (cause: unknown, serverDiskUnwritable?: boolean) =>
      new WorkspaceFileSystemOperationError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: realTargetPath,
        operationPath: realTargetPath,
        operation: "write-file",
        serverDiskUnwritable,
        cause,
      });
    const current = yield* Effect.tryPromise({
      try: () => UnfinishedSaves.readSnapshot(realTargetPath, serverFiles.refuse),
      catch: (cause) => failed(cause),
    }).pipe(Effect.result);
    const existing = Result.isSuccess(current) ? current.success : undefined;
    const isAbsent =
      Result.isFailure(current) &&
      (current.failure.cause as NodeJS.ErrnoException).code === "ENOENT";
    // readFile decodes the BOM away, so an editor save would otherwise drop it from the file.
    const keepsBom = existing && hasUtf8Bom(existing.bytes) && !input.contents.startsWith(UTF8_BOM);
    const contents = Buffer.from(keepsBom ? UTF8_BOM + input.contents : input.contents);
    const version = textVersion(contents);

    const changed = (currentVersion: string | undefined) =>
      new WorkspaceFileChangedError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: realTargetPath,
        currentVersion,
      });
    const versionOf = (bytes: Buffer | undefined) =>
      bytes ? textVersion(bytes) : PROJECT_FILE_ABSENT_VERSION;
    const isChecked = input.expectedVersion !== undefined;
    if (Result.isFailure(current) && isServerInternalFileError(current.failure.cause)) {
      return yield* current.failure;
    }
    if (isChecked) {
      const currentVersion = existing || isAbsent ? versionOf(existing?.bytes) : undefined;
      if (
        currentVersion === undefined ||
        (currentVersion !== input.expectedVersion && currentVersion !== version)
      ) {
        yield* refuseServerFile;
        return yield* changed(currentVersion);
      }
    }
    if (isAbsent) {
      yield* fileSystem.makeDirectory(path.dirname(realTargetPath), { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
              operationPath: path.dirname(realTargetPath),
              operation: "make-directory",
              cause,
            }),
        ),
      );
    }
    // Checked again, as the folders above may have changed since.
    yield* refuseServerFile;
    // From here on this save decides what the file has, also against a late put-back.
    unsettled.delete(UnfinishedSaves.copyKey(realTargetPath));
    // Node finishes a write that nobody waits for anymore, so the lock is held until then.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        if (existing) {
          const result = yield* Effect.promise(() =>
            UnfinishedSaves.replaceFile(
              copiesFolder,
              existing,
              contents,
              isChecked,
              serverFiles.refuse,
            ),
          );
          if (result.outcome === "failed" && result.keptCopy) {
            yield* Effect.logWarning("A save failed, and so did putting the old text back.", {
              file: realTargetPath,
              copyWithBothTexts: result.keptCopy,
            });
          }
          if (result.outcome !== "replaced") yield* refuseServerFile;
          if (result.outcome === "changed") return yield* changed(versionOf(result.current));
          if (result.outcome === "not-copied") {
            const { code } = result.cause as NodeJS.ErrnoException;
            return yield* failed(result.cause, SERVER_DISK_CODES.includes(code) || undefined);
          }
          if (result.outcome === "failed") return yield* failed(result.cause);
        } else if (isAbsent) {
          const unmade = yield* Effect.promise(() =>
            UnfinishedSaves.createFile(realTargetPath, contents, serverFiles.refuse),
          );
          if (unmade) {
            const { cause, isLeft } = unmade;
            const refusal = isServerInternalFileError(cause) ? cause : undefined;
            if (isLeft) {
              const file = realTargetPath;
              yield* Effect.logWarning("An unfinished new file may be left.", { file, ...refusal });
            }
            yield* refuseServerFile;
            if (refusal?.reason === "own") return yield* outside;
            if (refusal) return yield* failed(new Error("The new file was refused.", { cause }));
            const isThere = (cause as NodeJS.ErrnoException).code === "EEXIST";
            return yield* isChecked && isThere ? changed(undefined) : failed(cause);
          }
        } else if (Result.isFailure(current)) {
          return yield* current.failure;
        }
        yield* Effect.promise(() =>
          UnfinishedSaves.forgetStoppedSaves(copiesFolder, realTargetPath),
        );
      }),
    );
    // Editor autosave overwrites existing files, which leaves the indexed paths unchanged, and
    // fff's watcher applies the new contents on its own. A forced rescan re-walks the whole
    // workspace, and the save would wait for it.
    if (isAbsent) {
      yield* workspaceEntries.refresh(input.cwd);
    }
    return { relativePath: target.relativePath, version };
  });

  const writeFile: WorkspaceFileSystem["Service"]["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const target = yield* resolveWriteTarget(input);
    yield* awaitPutBack(target.realTargetPath);
    return yield* writeLocks.withLock(target.realTargetPath, writeTarget(input, target));
  }, checkedAgain);

  return WorkspaceFileSystem.of({ getMetadata, readFile, writeFile });
});

export const layer = Layer.effect(WorkspaceFileSystem, make);
