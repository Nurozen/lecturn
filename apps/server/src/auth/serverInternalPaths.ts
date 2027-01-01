// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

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
  const lock = await orMissing(NodeFSP.lstat(ownershipLockPath(current)));
  return lock === null ? null : readServerOwnership(current);
};

/** Why a clean-up kept a folder. */
export const HOLDS_SERVER_FILES = "holds Lecturn's own files";

/** Clients translate it by the reason `holds_server_files`. */
export const SERVER_FILES_KEPT = "This folder holds Lecturn's own files, so it was not removed.";

/**
 * Whether a folder must stay because deleting or moving it would take a server's state files
 * along: it is this server's state folder, holds it or lies in it, or it holds the state of
 * another server. `force` lets another server's state go once that server has stopped; a worktree's
 * own dev home needs no force for that. Anything that cannot be read counts as held.
 */
export const makeHoldsServerFiles = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const check = async (folder: string, force: boolean) => {
    const [state, walked] = await Promise.all([walkPath(stateDir), walkPath(folder)]);
    // Already gone, so there is nothing to keep.
    if (walked.entry === null) return false;
    if (
      state.passed.has(walked.entry) ||
      (walked.target !== null && state.passed.has(walked.target.key)) ||
      (state.target !== null && walked.passed.has(state.target.key))
    )
      return true;
    if (walked.target === null) return false;
    for (const names of STATE_FOLDERS) {
      const ownership = await ownershipBelow(walked.target.path, names);
      if (ownership !== null && !(force && ownership === "free")) return true;
    }
    for (const names of DEV_HOME_STATE_FOLDERS) {
      const ownership = await ownershipBelow(walked.target.path, names);
      if (ownership !== null && ownership !== "free") return true;
    }
    return false;
  };
  return Effect.fn("ServerInternalPaths.holdsServerFiles")(
    (folder: string, options: { readonly force: boolean }) =>
      Effect.promise(() => check(folder, options.force).catch(() => true)),
  );
});
