// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath keeps the requested letter case.
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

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
    const isInternal = (file: string) =>
      isWithinRoot(path, file, secretsDir) ||
      isWithinRoot(path, file, copies) ||
      (path.dirname(file) === stateDir && path.basename(file).toLowerCase().includes(".sqlite")) ||
      // macOS does not resolve `/dev/fd/N` to the open file's path.
      isWithinRoot(path, file, "/dev/fd");
    /** Whether internal files can lie below a real folder. */
    const holdsInternal = (folder: string) =>
      [stateDir, secretsDir, copies, "/dev/fd"].some((entry) => isWithinRoot(path, entry, folder));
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
