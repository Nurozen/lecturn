// @effect-diagnostics nodeBuiltinImport:off - Tests compare inodes and links, which FileSystem hides.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** Every entry below a folder with its inode and content, to show that nothing was touched. */
export const readFolderState = (folder: string): ReadonlyArray<string> => {
  const read = (target: string): ReadonlyArray<string> => {
    const info = NodeFS.lstatSync(target);
    const name = `${NodePath.relative(folder, target)} ${info.ino}`;
    if (info.isSymbolicLink()) return [`${name} -> ${NodeFS.readlinkSync(target)}`];
    if (!info.isDirectory()) return [`${name} ${NodeFS.readFileSync(target, "base64")}`];
    return [
      name,
      ...NodeFS.readdirSync(target).flatMap((entry) => read(NodePath.join(target, entry))),
    ];
  };
  return read(folder);
};
