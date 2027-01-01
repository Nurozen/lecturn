// @effect-diagnostics nodeBuiltinImport:off - tests change files between the native file calls.
import * as NodeCrypto from "node:crypto";
import type * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@lecturn/shared/HostProcess";

/** Hooks compare paths with this: on Windows the server writes `\` where a test wrote `/`. */
export const isSamePath = (path: unknown, expected: string) =>
  NodePath.normalize(String(path)) === NodePath.normalize(expected);

/** A logged line in which a Windows path reads as it is, without the escapes of the log. */
export const unescapeLogged = (line: string | undefined) => line?.replaceAll(/\\+/g, "\\");

/**
 * Puts a new file in the place of one that may be open, as another program does. Windows refuses
 * to rename over an open file, but lets the open one be moved first, here to the folder `aside`.
 */
export const replaceOpenFile = async (
  native: Pick<typeof NodeFSP, "rename" | "writeFile">,
  file: string,
  content: string | Uint8Array,
  aside = NodePath.dirname(file),
) => {
  await native.writeFile(`${file}.next`, content);
  if (HostProcess.Platform.defaultValue() === "win32") {
    await native.rename(file, NodePath.join(aside, `${NodeCrypto.randomUUID()}.old`));
  }
  await native.rename(`${file}.next`, file);
};
