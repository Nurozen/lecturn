import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { staveSpaceKeepReason } from "./staveSpaceAbove.ts";

const belongs = "belongs to a Stave space";
const unchecked = "could not check for a Stave space";

const folders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const managed = `${base}/Outer/managed`;
  const checkout = `${managed}/repo`;
  yield* fs.makeDirectory(checkout, { recursive: true });
  return { fs, base, managed, checkout };
});

it.layer(NodeServices.layer)("staveSpaceKeepReason", (it) => {
  it.effect("gives no reason without a manifest", () =>
    Effect.gen(function* () {
      const { managed, checkout } = yield* folders;
      expect(yield* staveSpaceKeepReason(checkout, [managed])).toBeNull();
    }),
  );

  it.effect("finds a manifest in the folder itself", () =>
    Effect.gen(function* () {
      const { fs, managed, checkout } = yield* folders;
      yield* fs.writeFileString(`${checkout}/.stave.yaml`, "");
      expect(yield* staveSpaceKeepReason(checkout, [managed])).toBe(belongs);
    }),
  );

  it.effect("says that it could not check when a look fails", () =>
    Effect.gen(function* () {
      const { base, managed, checkout } = yield* folders;
      expect(yield* staveSpaceKeepReason(checkout, [managed, `${base}/gone`])).toBe(unchecked);
    }),
  );

  it.effect("says that it could not check when no managed folder is above", () =>
    Effect.gen(function* () {
      const { fs, base, checkout } = yield* folders;
      yield* fs.makeDirectory(`${base}/elsewhere`);
      expect(yield* staveSpaceKeepReason(checkout, [`${base}/elsewhere`])).toBe(unchecked);
    }),
  );

  it.effect("knows a managed folder by another letter case", () =>
    Effect.gen(function* () {
      const { fs, base, managed, checkout } = yield* folders;
      // A volume that tells letter case apart has no second name to test.
      if (!(yield* fs.exists(`${base}/OUTER`))) return;
      yield* fs.writeFileString(`${base}/Outer/.stave.yaml`, "");
      expect(yield* staveSpaceKeepReason(checkout, [managed, `${base}/OUTER`])).toBe(belongs);
    }),
  );
});
