// @effect-diagnostics nodeBuiltinImport:off - FileSystem does not expose no-follow
// or non-blocking open flags, and the response must keep the validated descriptor.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  isRefusedAs,
  isSameFile,
  logRefusal,
  makeIsServerInternalPath,
  makeServerInternalFiles,
  type ServerInternalFileError,
} from "../auth/serverInternalPaths.ts";

class MediaFileOpenError extends Schema.TaggedError<MediaFileOpenError>()("MediaFileOpenError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to open media file '${this.path}'.`;
  }
}

class MediaFileReadError extends Schema.TaggedError<MediaFileReadError>()("MediaFileReadError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to read media file '${this.path}'.`;
  }
}

class MediaFileStatError extends Schema.TaggedError<MediaFileStatError>()("MediaFileStatError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to read metadata for media file '${this.path}'.`;
  }
}

export interface OpenMediaFile {
  readonly handle: NodeFSP.FileHandle;
  readonly info: NodeFS.BigIntStats;
}

const realpathLikeFileSystem = (filePath: string) =>
  new Promise<string>((resolve, reject) => {
    NodeFS.realpath(filePath, (error, resolved) => (error ? reject(error) : resolve(resolved)));
  });

interface FileIdentity {
  readonly device: string;
  readonly inode: string;
}

export const openMediaFile = Effect.fn("openMediaFile")(function* (
  filePath: string,
  identity?: FileIdentity,
  allowsNoNumber = false,
) {
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const before = await NodeFSP.lstat(filePath, { bigint: true });
        if (!before.isFile() || (before.ino === 0n && !allowsNoNumber)) return null;
        const { device, inode } = identity ?? { device: before.dev, inode: before.ino };
        if (!isSameFile(before, { dev: BigInt(device), ino: BigInt(inode) })) return null;

        // Windows lacks these flags; the descriptor/path identity checks still apply.
        const handle = await NodeFSP.open(
          filePath,
          NodeFS.constants.O_RDONLY |
            (NodeFS.constants.O_NOFOLLOW ?? 0) |
            (NodeFS.constants.O_NONBLOCK ?? 0),
        );
        let accepted = false;
        try {
          const info = await handle.stat({ bigint: true });
          if (!info.isFile() || !isSameFile(info, before)) return null;
          // Callers pass real paths. On Windows theirs are native ones, which this leaves as they are.
          if ((await realpathLikeFileSystem(filePath)) !== filePath) return null;
          const after = await NodeFSP.lstat(filePath, { bigint: true });
          if (!after.isFile() || !isSameFile(info, after)) return null;
          accepted = true;
          return { handle, info } satisfies OpenMediaFile;
        } finally {
          if (!accepted) await handle.close();
        }
      },
      catch: (cause) => new MediaFileOpenError({ path: filePath, cause }),
    }),
    (file) => (file ? Effect.promise(() => file.handle.close()) : Effect.void),
  );
});

/** Opens files to send to clients. Null also stands for one of the server's own files. */
export const makeClientFiles = Effect.gen(function* () {
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const serverFiles = yield* makeServerInternalFiles;
  /** Only to measure: a file that is sent is opened with `open`. */
  const look = Effect.fn("lookAtClientFile")(function* (filePath: string, identity?: FileIdentity) {
    // The path decides first, so that a database is not opened: closing it ends SQLite's locks.
    return (yield* isServerInternalPath(filePath))
      ? null
      : yield* openMediaFile(filePath, identity, true);
  });
  /** Fails when the open file could not be told from the server's own. */
  const open = (filePath: string, identity?: FileIdentity) =>
    look(filePath, identity).pipe(
      Effect.filterOrFail(Predicate.isNotNull, () => null),
      Effect.tap((file) =>
        Effect.tryPromise({
          try: () => serverFiles.refuse(file.handle, filePath),
          catch: (error) => error as ServerInternalFileError,
        }),
      ),
      // Another program can replace the file by renaming while it is opened here.
      Effect.retry({
        times: 1,
        while: (error) => error === null || isRefusedAs(error, "replaced"),
      }),
      Effect.tapError((error) => logRefusal(filePath, error)),
      Effect.catchIf(
        (error) => error === null || isRefusedAs(error, "own"),
        () => Effect.succeed(null),
      ),
    );
  /** For a file that the server wrote: a link is refused in its place, but not for its folder. */
  const openStored = Effect.fn("openStoredFile")(function* (filePath: string) {
    const folder = yield* Effect.tryPromise({
      try: () => realpathLikeFileSystem(NodePath.dirname(filePath)),
      catch: (cause) => new MediaFileOpenError({ path: filePath, cause }),
    });
    return yield* open(NodePath.join(folder, NodePath.basename(filePath)));
  });
  return { look, open, openStored };
});

/** Identity, size and nanosecond times, so it moves whenever the file is edited or replaced. */
export const mediaFileRevision = (info: NodeFS.BigIntStats) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;

/** Follows links, as serving the path does. Null when nothing can be read there. */
export const readFileRevision = (filePath: string) =>
  Effect.promise(() =>
    NodeFSP.stat(filePath, { bigint: true }).then(mediaFileRevision, () => null),
  );

export const readMediaFileHeader = (filePath: string, file: OpenMediaFile, byteCount: number) =>
  Effect.tryPromise({
    try: async () => {
      const buffer = new Uint8Array(byteCount);
      const { bytesRead } = await file.handle.read(buffer, 0, byteCount, 0);
      return buffer.subarray(0, bytesRead);
    },
    catch: (cause) => new MediaFileReadError({ path: filePath, cause }),
  });

export const statMediaFile = Effect.fn("statMediaFile")(function* (
  filePath: string,
  file: OpenMediaFile,
) {
  return yield* Effect.tryPromise({
    try: () => file.handle.stat({ bigint: true }),
    catch: (cause) => new MediaFileStatError({ path: filePath, cause }),
  });
});

export const streamMediaFile = (file: OpenMediaFile, offset: bigint, bytesToRead: bigint) => {
  const start = Number(offset);
  const end = Number(offset + bytesToRead - 1n);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    return null;
  }
  return NodeStream.fromReadable<Uint8Array>({
    evaluate: () =>
      file.handle.createReadStream({
        autoClose: false,
        start,
        end,
      }),
  });
};
