// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { GitCommandFailureReason } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { ownershipLockPath, readServerOwnership } from "../serverOwnershipLock.ts";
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

const isMissing = (cause: unknown) =>
  cause instanceof Error &&
  "code" in cause &&
  (cause.code === "ENOENT" || cause.code === "ENOTDIR");

const orMissing = <A>(read: Promise<A>): Promise<A | null> =>
  read.catch((cause) => {
    if (isMissing(cause)) return null;
    throw cause;
  });

interface WalkedPath {
  /** Every folder and link on the way, the entry itself included. */
  readonly passed: ReadonlySet<string>;
  /** The entry the path names, itself a link or not; null when it does not exist. */
  readonly entry: string | null;
  /** The entry where the links lead; null when it does not exist. */
  readonly target: { readonly key: string; readonly path: string } | null;
}

/**
 * Follows a path one entry at a time. Entries are known by device and inode: one folder can have
 * two real paths, such as `/Users` and `/System/Volumes/Data/Users`.
 */
const walkPath = async (value: string): Promise<WalkedPath> => {
  const passed = new Set<string>();
  const segments = (from: string) => from.split(NodePath.sep).filter(Boolean);
  const resolved = NodePath.resolve(value);
  let current = NodePath.parse(resolved).root;
  let rest = segments(resolved.slice(current.length));
  let links = 0;
  const pass = async (entry: string) => {
    const info = await orMissing(NodeFSP.lstat(entry, { bigint: true }));
    if (info === null) return null;
    // Some network folders report no inode.
    const key = info.ino === 0n ? entry.toLowerCase() : `${info.dev}:${info.ino}`;
    passed.add(key);
    return { key, isLink: info.isSymbolicLink() };
  };
  const start = await pass(current);
  let own = rest.length === 0 ? (start?.key ?? null) : null;
  while (rest.length > 0) {
    const [name, ...after] = rest as [string, ...string[]];
    rest = after;
    if (name === ".") continue;
    const entry = name === ".." ? NodePath.dirname(current) : NodePath.join(current, name);
    const found = await pass(entry);
    if (found === null) return { passed, entry: own, target: null };
    if (after.length === 0) own ??= found.key;
    if (!found.isLink) {
      current = entry;
      continue;
    }
    if (++links > 40) throw new Error("Too many links.");
    const link = await NodeFSP.readlink(entry);
    if (NodePath.isAbsolute(link)) current = NodePath.parse(link).root;
    rest = [...segments(link.slice(NodePath.parse(link).root.length)), ...rest];
  }
  const end = await pass(current);
  return { passed, entry: own, target: end === null ? null : { key: end.key, path: current } };
};

// Where a folder can hold another server's state: as that folder, as its Lecturn home, or as the
// dev home of a worktree.
const STATE_FOLDERS = [[], ["userdata"], ["dev"]];
const DEV_HOME_STATE_FOLDERS = [
  [".lecturn", "userdata"],
  [".lecturn", "dev"],
];

/** Another server's state folder below a real folder. Deleting a link leaves what it leads to. */
const ownershipBelow = async (folder: string, names: ReadonlyArray<string>) => {
  let current = folder;
  for (const name of names) {
    current = NodePath.join(current, name);
    const info = await orMissing(NodeFSP.lstat(current));
    if (info === null || !info.isDirectory()) return null;
  }
  const lock = ownershipLockPath(current);
  const files = await Promise.all(
    ["", "-journal", "-wal", "-shm"].map((suffix) => orMissing(NodeFSP.lstat(lock + suffix))),
  );
  if (files[0] === null) return null;
  // SQLite would wait for ever on a pipe.
  return files.every((file) => file === null || file?.isFile())
    ? readServerOwnership(current)
    : "unknown";
};

/** Another server's state in a real folder; `force` lets it go once that server has stopped. */
const holdsOtherServer = async (folder: string, force: boolean) => {
  for (const names of STATE_FOLDERS) {
    const ownership = await ownershipBelow(folder, names);
    if (ownership !== null && !(force && ownership === "free")) return true;
  }
  for (const names of DEV_HOME_STATE_FOLDERS) {
    const ownership = await ownershipBelow(folder, names);
    if (ownership !== null && ownership !== "free") return true;
  }
  return false;
};

/** Why a clean-up kept a folder. */
export const HOLDS_SERVER_FILES = "holds Lecturn's own files";
const DATA_FOLDER_MISSING = "cannot be checked because Lecturn cannot find its own data folder";
const PATH_NOT_FOLLOWED =
  "cannot be checked because Lecturn cannot follow this path to it (use the folder's usual path)";
export const HOLDS_SERVER_FILES_PARTLY_REMOVED = `${HOLDS_SERVER_FILES}, and part of it was already removed`;

export const SERVER_FILES_KEPT = `This folder ${HOLDS_SERVER_FILES}, so it was not removed.`;

export const isServerFilesReason = (reason: GitCommandFailureReason | undefined) =>
  reason === "holds_server_files" || reason === "holds_server_files_partly_removed";

const childFolders = async (folder: string) => {
  // Deleting a link leaves what it leads to.
  if (!(await orMissing(NodeFSP.lstat(folder)))?.isDirectory()) return [];
  const entries = await orMissing(NodeFSP.readdir(folder, { withFileTypes: true }));
  return (entries ?? [])
    .filter((entry) => entry.isDirectory())
    .map((entry) => NodePath.join(folder, entry.name));
};

/** The real folders directly in a folder, or null when it cannot be read. */
export const listFolders = (folder: string) =>
  Effect.promise(() => childFolders(folder).catch(() => null));

/** Whether another server runs from a folder in this server's state folder, or from its children. */
export const isOtherServerRunningIn = (folder: string) =>
  Effect.promise(async () => {
    for (const entry of [folder, ...(await childFolders(folder))])
      if (await holdsOtherServer(entry, true)) return true;
    return false;
  }).pipe(Effect.catchDefect(() => Effect.succeed(true)));

const reportedMissing = new Set<string>();

export interface LookBelow {
  readonly childrenOf?: ReadonlyArray<string>;
  /** Like `childrenOf`, but the own dev home of each needs no force there either. */
  readonly worktrees?: ReadonlyArray<string>;
}
interface FindOptions extends LookBelow {
  readonly force: boolean;
}

/**
 * The first folder that a server's state files keep, and why: this server's own in any way, or
 * another server's in it or in a direct child of `childrenOf`. `force` lets a stopped server's
 * state go; a worktree's own dev home needs no force for that. What cannot be read counts as held.
 */
export const makeFindServerFolder = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const holds = async (stateWalk: Promise<WalkedPath>, folder: string, force: boolean) => {
    const [state, walked] = await Promise.all([stateWalk, walkPath(folder)]);
    // Already gone, so there is nothing to keep. The system can find one that the walk does not.
    if (walked.entry === null)
      return (await orMissing(NodeFSP.lstat(folder))) === null ? null : PATH_NOT_FOLLOWED;
    // A running server has its state folder, so one that is not found was moved, perhaps in here.
    if (state.target === null) return DATA_FOLDER_MISSING;
    if (
      state.passed.has(walked.entry) ||
      (walked.target !== null && state.passed.has(walked.target.key)) ||
      walked.passed.has(state.target.key)
    )
      return HOLDS_SERVER_FILES;
    return walked.target !== null && (await holdsOtherServer(walked.target.path, force))
      ? HOLDS_SERVER_FILES
      : null;
  };
  return Effect.fn("ServerInternalPaths.findServerFolder")(
    (
      folders: readonly [string, ...string[]],
      { force, childrenOf = [], worktrees = [] }: FindOptions,
    ) =>
      Effect.promise(async () => {
        const state = walkPath(stateDir);
        for (const path of new Set(folders)) {
          const reason = await holds(state, path, force).catch(() => HOLDS_SERVER_FILES);
          if (reason !== null) return { path, reason };
        }
        const ownDevHomes = new Set(worktrees.map((path) => NodePath.join(path, ".lecturn")));
        for (const path of new Set([...childrenOf, ...worktrees])) {
          const children = await childFolders(path).catch(() => null);
          if (children === null) return { path, reason: HOLDS_SERVER_FILES };
          for (const child of children)
            if (await holdsOtherServer(child, force || ownDevHomes.has(child)).catch(() => true))
              return { path: child, reason: HOLDS_SERVER_FILES };
        }
        return null;
      }).pipe(
        Effect.tap((held) => {
          if (held?.reason !== DATA_FOLDER_MISSING || reportedMissing.has(stateDir))
            return Effect.void;
          reportedMissing.add(stateDir);
          return Effect.logWarning("Lecturn cannot find its own data folder and removes nothing", {
            path: stateDir,
          });
        }),
      ),
  );
});

/** Why one folder must stay, or null; see `makeFindServerFolder`. */
export const makeHoldsServerFiles = Effect.map(
  makeFindServerFolder,
  (find) => (folder: string, options: FindOptions) =>
    Effect.map(find([folder], options), (held) => held?.reason ?? null),
);
