// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { GitCommandFailureReason } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { ownershipLockPath, readServerOwnership } from "../serverOwnershipLock.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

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
    const [stateDir, secretsDir] = yield* Effect.all(
      [realPath(config.stateDir), realPath(config.secretsDir)],
      { concurrency: "unbounded" },
    );
    const isInternal = (file: string) =>
      isWithinRoot(path, file, secretsDir) ||
      (path.dirname(file) === stateDir && path.basename(file).toLowerCase().includes(".sqlite")) ||
      // macOS does not resolve `/dev/fd/N` to the open file's path.
      isWithinRoot(path, file, "/dev/fd");
    /** Whether internal files can lie below a real folder. */
    const holdsInternal = (folder: string) =>
      [stateDir, secretsDir, "/dev/fd"].some((entry) => isWithinRoot(path, entry, folder));
    return { isInternal, holdsInternal };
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

/** Whether another server runs from a folder in this server's state folder, or from its children. */
export const isOtherServerRunningIn = (folder: string) =>
  Effect.promise(async () => {
    for (const entry of [folder, ...(await childFolders(folder))])
      if (await holdsOtherServer(entry, true)) return true;
    return false;
  }).pipe(Effect.catchDefect(() => Effect.succeed(true)));

const reportedMissing = new Set<string>();

/**
 * The first folder that a server's state files keep, and why: this server's own in any way, or
 * another server's in it or in a direct child of `childrenOf`. `force` lets a stopped server's
 * state go; a worktree's own dev home needs no force for that. What cannot be read counts as held.
 */
export const makeFindServerFolder = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const holds = async (stateWalk: Promise<WalkedPath>, folder: string, force: boolean) => {
    const [state, walked] = await Promise.all([stateWalk, walkPath(folder)]);
    // Already gone, so there is nothing to keep.
    if (walked.entry === null) return null;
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
      options: { readonly force: boolean; readonly childrenOf?: ReadonlyArray<string> },
    ) =>
      Effect.promise(async () => {
        const state = walkPath(stateDir);
        for (const path of new Set(folders)) {
          const reason = await holds(state, path, options.force).catch(() => HOLDS_SERVER_FILES);
          if (reason !== null) return { path, reason };
        }
        for (const path of new Set(options.childrenOf)) {
          const children = await childFolders(path).catch(() => null);
          if (children === null) return { path, reason: HOLDS_SERVER_FILES };
          for (const child of children)
            if (await holdsOtherServer(child, options.force).catch(() => true))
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
  (find) => (folder: string, options: { readonly force: boolean }) =>
    Effect.map(find([folder], options), (held) => held?.reason ?? null),
);
