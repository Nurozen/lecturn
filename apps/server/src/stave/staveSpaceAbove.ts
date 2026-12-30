import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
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
