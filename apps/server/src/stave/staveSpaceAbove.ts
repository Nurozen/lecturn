import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { STAVE_MANIFEST_FILE_NAME } from "./staveManifest.ts";

/** Whether `root` itself is the root of a Stave space. */
export const isStaveSpaceRoot = Effect.fnUntraced(function* (root: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem
    .exists(path.join(root, STAVE_MANIFEST_FILE_NAME))
    .pipe(Effect.orElseSucceed(() => false));
});

/** Whether `folder` is a Stave space or lies in one, as one of its member checkouts does. */
export const isInsideStaveSpace = Effect.fn("isInsideStaveSpace")(function* (folder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let candidate = yield* fileSystem
    .realPath(folder)
    .pipe(Effect.orElseSucceed(() => path.resolve(folder)));
  while (true) {
    if (yield* isStaveSpaceRoot(candidate)) return true;
    const parent = path.dirname(candidate);
    if (parent === candidate) return false;
    candidate = parent;
  }
});

/** Why cleanup keeps a folder when nobody can tell whether a Stave space holds it. */
export const STAVE_SPACE_UNCHECKED = "could not check for a Stave space";

/**
 * Why a cleanup that nobody watches keeps `folder` for a Stave space, or null. Looks from `folder`
 * up to the outermost of `limits` around it, and no further. Any manifest counts, also one that
 * cannot be read, and a look that fails is a reason too.
 */
export const staveSpaceKeepReason = Effect.fn("staveSpaceKeepReason")(
  function* (folder: string, limits: ReadonlyArray<string>) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // One folder can have several real paths, such as macOS's data volume or another letter case.
    const identity = (target: string) =>
      fileSystem
        .stat(target)
        .pipe(Effect.map((info) => `${info.dev}:${Option.getOrElse(info.ino, () => target)}`));
    const limitIdentities = yield* Effect.forEach(limits, identity);
    const folders: string[] = [];
    let limit = -1;
    let candidate = yield* fileSystem.realPath(folder);
    while (folders.at(-1) !== candidate) {
      if (limitIdentities.includes(yield* identity(candidate))) limit = folders.length;
      folders.push(candidate);
      candidate = path.dirname(candidate);
    }
    if (limit === -1) return STAVE_SPACE_UNCHECKED;
    for (const held of folders.slice(0, limit + 1)) {
      const missing = yield* fileSystem.lstat(path.join(held, STAVE_MANIFEST_FILE_NAME)).pipe(
        Effect.as(false),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(true)),
      );
      if (!missing) return "belongs to a Stave space";
    }
    return null;
  },
  Effect.orElseSucceed(() => STAVE_SPACE_UNCHECKED),
);
