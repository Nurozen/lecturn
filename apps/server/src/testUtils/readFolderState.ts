// @effect-diagnostics nodeBuiltinImport:off - Tests compare inodes and links, which FileSystem hides.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** What is staged in a worktree, asked through the folder that Git keeps for it. */
const readStaged = (gitEntry: string) =>
  NodeChildProcess.execFileSync(
    "git",
    [`--git-dir=${gitEntry}`, "ls-files", "-v", "--stage", "-z"],
    { cwd: gitEntry, encoding: "base64" },
  );

/**
 * Every entry below a folder with its inode and content, to show that nothing was touched.
 *
 * A new worktree's index is refreshed in the background, through a copy that takes its place. So of
 * that index only the staged content counts, and the copies are left out.
 */
export const readFolderState = (folder: string): ReadonlyArray<string> => {
  const read = (target: string): ReadonlyArray<string> => {
    const info = NodeFS.lstatSync(target);
    const name = `${NodePath.relative(folder, target)} ${info.ino}`;
    if (info.isSymbolicLink()) return [`${name} -> ${NodeFS.readlinkSync(target)}`];
    if (!info.isDirectory()) return [`${name} ${NodeFS.readFileSync(target, "base64")}`];
    const entries = NodeFS.readdirSync(target);
    // Only the folder that Git keeps for a linked worktree has this file.
    const isGitEntry = entries.includes("commondir");
    return [
      name,
      ...entries.flatMap((entry) => {
        const path = NodePath.join(target, entry);
        if (isGitEntry && entry.startsWith("index.lecturn-refresh-")) return [];
        if (isGitEntry && entry === "index")
          return [`${NodePath.relative(folder, path)} staged ${readStaged(target)}`];
        return read(path);
      }),
    ];
  };
  return read(folder);
};
