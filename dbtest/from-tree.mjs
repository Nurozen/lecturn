// Preload (--import): bare imports of the scripts in this folder resolve from the source tree in TREE.
import { registerHooks } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = pathToFileURL(dirname(fileURLToPath(import.meta.url))).href;
const parent = pathToFileURL(`${process.env.TREE}/apps/server/src/bin.ts`).href;
registerHooks({
  resolve: (specifier, context, next) =>
    context.parentURL?.startsWith(here) && !/^(\.|\/|node:|file:)/.test(specifier)
      ? next(specifier, { ...context, parentURL: parent })
      : next(specifier, context),
});
