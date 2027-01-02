// @effect-diagnostics nodeBuiltinImport:off - Fixtures drive git directly and replace files by inode.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { readFolderState } from "./readFolderState.ts";

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
    { cwd, encoding: "utf8" },
  ).trim();

/** A linked worktree with a staged file, and the folder that Git keeps for it. */
const makeWorktree = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "folder-state-" }),
  );
  const repo = NodePath.join(root, "repo");
  const worktree = NodePath.join(root, "task");
  NodeFS.mkdirSync(repo);
  git(repo, "init", "-q");
  NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# test\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "initial");
  git(repo, "worktree", "add", "-q", "-b", "task", worktree);
  NodeFS.writeFileSync(NodePath.join(worktree, "staged.txt"), "staged\n");
  git(worktree, "add", "staged.txt");
  const gitDir = NodePath.join(repo, ".git");
  return { gitDir, worktree, entry: NodePath.join(gitDir, "worktrees", "task") };
});

it.effect("counts a refresh of a worktree's index as no change", () =>
  Effect.gen(function* () {
    const { gitDir, entry } = yield* makeWorktree;
    const index = NodePath.join(entry, "index");
    const copy = NodePath.join(entry, "index.lecturn-refresh-1");
    const before = readFolderState(gitDir);
    const inode = NodeFS.statSync(index).ino;

    NodeFS.copyFileSync(index, copy);
    NodeFS.writeFileSync(`${copy}.lock`, "");
    assert.deepEqual(readFolderState(gitDir), before);
    NodeFS.renameSync(copy, index);

    assert.notEqual(NodeFS.statSync(index).ino, inode);
    assert.deepEqual(readFolderState(gitDir), before);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  {
    what: "its HEAD names another branch",
    change: (entry: string) =>
      NodeFS.writeFileSync(NodePath.join(entry, "HEAD"), "ref: refs/heads/other\n"),
  },
  {
    what: "its gitdir names another folder",
    change: (entry: string) =>
      NodeFS.writeFileSync(NodePath.join(entry, "gitdir"), "/elsewhere/.git\n"),
  },
  {
    what: "its commondir is gone",
    change: (entry: string) => NodeFS.rmSync(NodePath.join(entry, "commondir")),
  },
  {
    what: "a staged file is no longer staged",
    change: (_: string, worktree: string) => git(worktree, "rm", "-q", "--cached", "staged.txt"),
  },
  {
    what: "a staged file has other content",
    change: (_: string, worktree: string) => {
      NodeFS.writeFileSync(NodePath.join(worktree, "staged.txt"), "other\n");
      git(worktree, "add", "staged.txt");
    },
  },
  {
    what: "its index is gone",
    change: (entry: string) => NodeFS.rmSync(NodePath.join(entry, "index")),
  },
  {
    what: "it is gone",
    change: (entry: string) => NodeFS.rmSync(entry, { recursive: true }),
  },
])("sees a change to what Git keeps for a worktree: $what", ({ change }) =>
  Effect.gen(function* () {
    const { entry, gitDir, worktree } = yield* makeWorktree;
    const ofEntry = () =>
      readFolderState(gitDir).filter((line) => line.startsWith(NodePath.join("worktrees", "task")));
    const before = ofEntry();

    change(entry, worktree);

    assert.notDeepEqual(ofEntry(), before);
  }).pipe(Effect.provide(NodeServices.layer)),
);
