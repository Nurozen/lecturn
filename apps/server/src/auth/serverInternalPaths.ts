// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

/** In the state folder. Holds whole files of the user, and so maybe secrets. */
export const UNFINISHED_SAVES_FOLDER = "unfinished-saves";

/** The server's own state files, which clients neither list, read nor write. */
export const makeServerInternalPaths = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  // A missing entry is named through its nearest existing folder.
  const nearestRealPath = async (value: string): Promise<string> => {
    const parent = path.dirname(value);
    if (parent === value) return value;
    const realParent = await NodeFSP.realpath(parent).catch(() => nearestRealPath(parent));
    return path.join(realParent, path.basename(value));
  };
  // Native realpath returns the on-disk letter case.
  const realPath = (value: string) =>
    Effect.promise(() => NodeFSP.realpath(value).catch(() => nearestRealPath(path.resolve(value))));
  /** Resolves the state folders, which can move, once for many checks of real paths. */
  const resolve = Effect.fn("ServerInternalPaths.resolve")(function* () {
    const [stateDir, secretsDir, copies] = yield* Effect.all(
      [
        realPath(config.stateDir),
        realPath(config.secretsDir),
        realPath(path.join(config.stateDir, UNFINISHED_SAVES_FOLDER)),
      ],
      { concurrency: "unbounded" },
    );
    // The disk tells the letter case only of what exists, so a missing folder is compared without
    // it. Another folder whose whole path differs in case alone then counts as the server's too.
    const isWithin = (file: string, folder: string) =>
      isWithinRoot(path, file.toLowerCase(), folder.toLowerCase());
    const isInternal = (file: string) =>
      isWithin(file, secretsDir) ||
      isWithin(file, copies) ||
      (path.dirname(file) === stateDir && path.basename(file).toLowerCase().includes(".sqlite")) ||
      // macOS does not resolve `/dev/fd/N` to the open file's path.
      isWithinRoot(path, file, "/dev/fd");
    /** Whether internal files can lie below a real folder. */
    const holdsInternal = (folder: string) =>
      [stateDir, secretsDir, copies, "/dev/fd"].some((entry) => isWithinRoot(path, entry, folder));
    return { isInternal, holdsInternal, stateDir, secretsDir, copies };
  });
  return { realPath, resolve };
});

/** Builds a check for one path; `resolve` above serves many. */
export const makeIsServerInternalPath = Effect.gen(function* () {
  const { realPath, resolve } = yield* makeServerInternalPaths;
  return Effect.fn("ServerInternalPaths.isServerInternalPath")(function* (filePath: string) {
    const [file, { isInternal }] = yield* Effect.all([realPath(filePath), resolve()], {
      concurrency: "unbounded",
    });
    return isInternal(file);
  });
});

/** Why an open file is refused. The path of a "replaced" one leads to another file by now. */
export class ServerInternalFileError extends Schema.TaggedError<ServerInternalFileError>()(
  "ServerInternalFileError",
  {
    reason: Schema.Literals(["own", "replaced", "unsure"]),
    detail: Schema.optionalKey(Schema.String),
  },
) {}
export const isServerInternalFileError = Schema.is(ServerInternalFileError);
export const isRefusedAs = (error: unknown, reason: ServerInternalFileError["reason"]) =>
  isServerInternalFileError(error) && error.reason === reason;
export const logRefusal = (file: string, error: unknown) =>
  isServerInternalFileError(error)
    ? Effect.logWarning("An opened file was refused.", { file, ...error })
    : Effect.void;

type FileNumbers = Pick<NodeFS.BigIntStats, "dev" | "ino">;
/** Some Node versions on Windows cut the device to 32 bits, but only of an open file. */
const deviceOf = ({ dev }: FileNumbers) => BigInt.asUintN(32, dev);
export const isSameFile = (left: FileNumbers, right: FileNumbers) =>
  left.ino === right.ino && deviceOf(left) === deviceOf(right);

const MAX_LISTINGS = 5;
const unlessMissing =
  <A>(missing: A) =>
  (error: NodeJS.ErrnoException): A => {
    if (error.code !== "ENOENT") throw error;
    return missing;
  };

/**
 * Checks files after they are opened. A path can lead elsewhere between its check and the open,
 * or only for the open, so the open file itself is compared with each of the server's own.
 */
export const makeServerInternalFiles = Effect.gen(function* () {
  const path = yield* Path.Path;
  const { resolve } = yield* makeServerInternalPaths;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  /** A link counts as the file that it leads to, or as itself when that is missing. */
  const lookAt = async (name: string) =>
    (await NodeFSP.stat(name, { bigint: true }).catch(unlessMissing(undefined))) ??
    (await NodeFSP.lstat(name, { bigint: true }).catch(unlessMissing(undefined)));

  /** The server's own files, undefined for one that just went away, and the folders they lie in. */
  const listOwnFiles = async () => {
    const { isInternal, stateDir, secretsDir, copies } = await runPromise(resolve());
    const folders = [stateDir, secretsDir, copies];
    const list = async (folder: string) => {
      const options = { recursive: folder !== stateDir };
      const names = await NodeFSP.readdir(folder, options).catch(unlessMissing([]));
      const paths = names.map((name) => path.join(folder, name)).filter(isInternal);
      const files = await Promise.all(paths.map(lookAt));
      // Every save makes a copy there for a moment, so a missing one is no reason to look again.
      return folder === copies ? files.filter((file) => !!file) : files;
    };
    const lookedAt = await Promise.all(folders.map(lookAt));
    return [
      lookedAt.filter((folder) => !!folder),
      ...(await Promise.all(folders.map(list))),
    ].flat();
  };

  const check = async (handle: NodeFSP.FileHandle, filePath: string) => {
    const info = await handle.stat({ bigint: true });
    let own = await listOwnFiles();
    // A file that went away meanwhile can have another name now.
    for (let listing = 1; own.includes(undefined); listing++) {
      if (listing === MAX_LISTINGS) throw new Error("The server's own files kept changing.");
      own = await listOwnFiles();
    }
    if (info.ino !== 0n && own.some((file) => file && isSameFile(file, info))) {
      throw new ServerInternalFileError({ reason: "own" });
    }
    // The list goes by names. It would have had this file only if the system numbers it alike by
    // its name and when open, and if no other file took its name since.
    const there = await NodeFSP.lstat(filePath, { bigint: true }).catch(unlessMissing(undefined));
    if (!there || !isSameFile(there, info)) {
      throw new ServerInternalFileError({ reason: "replaced" });
    }
    // Some disks give no numbers. Then only a file on another disk is surely not the server's.
    const isOnDisk = (file?: FileNumbers) => file && deviceOf(file) === deviceOf(info);
    if (info.ino === 0n && (!deviceOf(info) || own.some(isOnDisk))) {
      throw new Error("Its disk numbers no files, and the server's own may lie there too.");
    }
  };
  /** Fails unless the file, which was opened at `filePath`, is surely not the server's own. */
  const refuse = (handle: NodeFSP.FileHandle, filePath: string) =>
    check(handle, filePath).catch((error) => {
      if (isServerInternalFileError(error)) throw error;
      throw new ServerInternalFileError({ reason: "unsure", detail: String(error) });
    });
  return { refuse };
});
