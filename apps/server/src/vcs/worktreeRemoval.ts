import { GitCommandError } from "@lecturn/contracts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import { HOLDS_SERVER_FILES } from "../auth/serverInternalPaths.ts";
import type * as GitVcsDriver from "./GitVcsDriver.ts";
import { removeEmptyDirectory } from "./removeEmptyDirectory.ts";

const INDEX_LIST_MAX_BYTES = 64 * 1024 * 1024;
// Git's own removal and the checks that mirror it share one bound.
export const WORKTREE_REMOVE_TIMEOUT_MS = 5 * 60_000;

/**
 * git-annex replaces a linked worktree's `.git` file with a symlink to its admin
 * directory, so its symlinks into `.git/annex` resolve. Git then refuses to remove it.
 */
const annexedAdminDir = Effect.fn("WorktreeRemoval.annexedAdminDir")(
  function* (worktreePath: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const adminDir = path.resolve(
      worktreePath,
      yield* fileSystem.readLink(path.join(worktreePath, ".git")),
    );
    const pointsBackTo = path.dirname(
      path.resolve(
        adminDir,
        (yield* fileSystem.readFileString(path.join(adminDir, "gitdir"))).trim(),
      ),
    );
    return (yield* fileSystem.realPath(pointsBackTo)) === (yield* fileSystem.realPath(worktreePath))
      ? Option.some(adminDir)
      : Option.none();
  },
  Effect.orElseSucceed(() => Option.none<string>()),
);

export const isLinkedWorktree = Effect.fn("WorktreeRemoval.isLinkedWorktree")(function* (
  worktreePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return (
    (yield* fileSystem.stat(path.join(worktreePath, ".git"))).type === "File" ||
    Option.isSome(yield* annexedAdminDir(worktreePath))
  );
});

interface WorktreeRemovalInput {
  readonly operation: string;
  readonly cwd: string;
  readonly worktreePath: string;
  readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
}

// Git's own refusals, worded the way it prints them.
const refuseFor =
  ({ operation, cwd }: WorktreeRemovalInput) =>
  (message: string, cause?: unknown) =>
    new GitCommandError({
      operation,
      command: "git worktree remove",
      cwd,
      detail: `fatal: ${message}`,
      ...(cause === undefined ? {} : { cause }),
    });

// Windows paths ignore case. Elsewhere two repositories' paths can differ only in case,
// so the files themselves are compared.
const samePath = Effect.fn("WorktreeRemoval.samePath")(
  function* (left: string, right: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    if (yield* HostProcess.isWindows) {
      const [a, b] = yield* Effect.all([fileSystem.realPath(left), fileSystem.realPath(right)]);
      return a.toLowerCase() === b.toLowerCase();
    }
    const [a, b] = yield* Effect.all([fileSystem.stat(left), fileSystem.stat(right)]);
    return a.dev === b.dev && Option.isSome(a.ino) && a.ino.value === Option.getOrUndefined(b.ino);
  },
  Effect.orElseSucceed(() => false),
);

/** Lecturn passes at most one `--force`, which never removes a locked worktree. */
const refuseLocked = Effect.fn("WorktreeRemoval.refuseLocked")(function* (
  input: WorktreeRemovalInput,
  adminDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const refuse = refuseFor(input);
  // Git counts the file's existence as a lock. Anything but a confirmed absence refuses.
  const lockFile = path.join(adminDir, "locked");
  const locked = yield* fileSystem.stat(lockFile).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(false)
        : Effect.fail(refuse(`cannot inspect the lock of '${input.worktreePath}'`, error)),
    ),
  );
  if (!locked) return;
  const reason = (yield* fileSystem
    .readFileString(lockFile)
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  return yield* refuse(
    reason === ""
      ? "cannot remove a locked working tree;\nuse 'remove -f -f' to override or unlock first"
      : `cannot remove a locked working tree, lock reason: ${reason}\nuse 'remove -f -f' to override or unlock first`,
  );
});

/** Whether a look at a path finds nothing there; one that fails otherwise finds something. */
const isMissing = (look: Effect.Effect<unknown, PlatformError.PlatformError>) =>
  look.pipe(
    Effect.as(false),
    Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound")),
  );

interface MissingPlace {
  /** The nearest folder that exists, and what is missing below it. */
  readonly folder: string;
  readonly missing: string;
}

/** Where a path that does not exist would be, through links that lead to nothing as well. */
const missingPlace: (
  target: string,
  links?: number,
) => Effect.Effect<MissingPlace, never, FileSystem.FileSystem | Path.Path> = Effect.fnUntraced(
  function* (target, links = 0) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const real = yield* fileSystem.realPath(target).pipe(Effect.option);
    if (Option.isSome(real)) return { folder: real.value, missing: "" };
    const parent = path.dirname(target);
    if (parent === target) return { folder: target, missing: "" };
    const link = yield* fileSystem.readLink(target).pipe(Effect.option);
    if (Option.isSome(link) && links < 40) {
      const from = yield* fileSystem.realPath(parent).pipe(Effect.orElseSucceed(() => parent));
      return yield* missingPlace(path.resolve(from, link.value), links + 1);
    }
    const above = yield* missingPlace(parent, links);
    return { folder: above.folder, missing: path.join(above.missing, path.basename(target)) };
  },
);

/**
 * Drops Git's entry of one worktree whose folder is missing. `git worktree prune` would also drop
 * the entries of others, such as those on a disk that is not connected, with what is staged there.
 */
export const dropMissingWorktree = Effect.fn("WorktreeRemoval.dropMissingWorktree")(function* (
  input: WorktreeRemovalInput,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const refuse = refuseFor(input);
  const { stdout } = yield* input.execute({
    operation: input.operation,
    cwd: input.cwd,
    // A relative answer would count from the real folder, not from a link to it.
    args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
  });
  // A relative `gitdir` counts from the entry's real folder.
  const entries = yield* fileSystem
    .realPath(path.join(stdout.trim(), "worktrees"))
    .pipe(Effect.option);
  if (Option.isNone(entries)) return;
  const platform = yield* HostProcess.Platform;
  // Git for Mac composes the accents of the paths it is given.
  const spelling = (value: string) =>
    platform === "win32"
      ? value.toLowerCase()
      : platform === "darwin"
        ? value.normalize("NFC")
        : value;
  const thereAgain = refuse(`'${input.worktreePath}' is there again, so nothing was removed`);
  const place = yield* missingPlace(input.worktreePath);
  // A folder that is there would match the entry of a worktree in use.
  if (place.missing === "") return yield* thereAgain;
  const unreadable = (cause: unknown) => refuse(`cannot read '${entries.value}'`, cause);
  for (const name of yield* fileSystem
    .readDirectory(entries.value)
    .pipe(Effect.mapError(unreadable))) {
    const adminDir = path.join(entries.value, name);
    const gitdir = yield* fileSystem
      .readFileString(path.join(adminDir, "gitdir"))
      .pipe(Effect.option);
    if (Option.isNone(gitdir)) continue;
    const gitFile = path.resolve(adminDir, gitdir.value.trim());
    if (path.basename(gitFile) !== ".git") continue;
    const entry = yield* missingPlace(path.dirname(gitFile));
    if (
      spelling(entry.missing) !== spelling(place.missing) ||
      (entry.folder !== place.folder && !(yield* samePath(entry.folder, place.folder)))
    )
      continue;
    yield* refuseLocked(input, adminDir);
    // A disk can be connected, or a link turned, since the folder was looked for. A link that leads
    // nowhere, as one left where the worktree was moved from, is no folder.
    if (!(yield* isMissing(fileSystem.stat(input.worktreePath)))) return yield* thereAgain;
    return yield* fileSystem
      .remove(adminDir, { recursive: true })
      .pipe(Effect.mapError((cause) => refuse(`failed to delete '${adminDir}'`, cause)));
  }
});

/**
 * Git drops a worktree's metadata even when deleting the folder fails partway, and Git for Windows
 * before 2.54 follows NTFS junctions. So mirror Git's checks, delete with Node's `rm`, and only
 * then let Git remove the metadata. Null when the folder was already gone.
 */
export const removeLinkedWorktree = Effect.fn("WorktreeRemoval.removeLinkedWorktree")(function* <
  A,
  E,
  R,
>(
  input: WorktreeRemovalInput & {
    readonly force: boolean;
    /** Why the folder that is deleted must stay; asked before the first change and each entry. */
    readonly holdsServerFiles: (folder: string, first: boolean) => Effect.Effect<string | null>;
    readonly run: (args: ReadonlyArray<string>, cwd: string) => Effect.Effect<A, E, R>;
  },
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Git refuses to remove a worktree with untracked files unless forced, but
  // its check honors `status.showUntrackedFiles=no` and would delete them.
  const statusConfig = ["-c", "status.showUntrackedFiles=normal"];
  const refuse = refuseFor(input);
  // Deleting through a symlink would only unlink the alias and leave the checkout. An unresolved
  // path is never deleted: a link in it could lead somewhere else by then.
  const worktreePath = yield* fileSystem
    .realPath(input.worktreePath)
    .pipe(
      Effect.catch((cause) =>
        Effect.flatMap(isMissing(fileSystem.lstat(input.worktreePath)), (missing) =>
          missing
            ? Effect.succeed(null)
            : Effect.fail(
                refuse(
                  cause.reason._tag === "NotFound"
                    ? `'${input.worktreePath}' is a link that leads nowhere; connect the disk or delete the link`
                    : `cannot resolve '${input.worktreePath}'`,
                  cause,
                ),
              ),
        ),
      ),
    );
  if (worktreePath === null) {
    yield* dropMissingWorktree(input);
    return null;
  }
  const gitFile = path.join(worktreePath, ".git");
  let partlyRemoved = false;
  const keepServerFiles = Effect.fnUntraced(function* (first = false) {
    const held = yield* input.holdsServerFiles(worktreePath, first);
    if (held === null) return;
    return yield* new GitCommandError({
      operation: input.operation,
      command: "git worktree remove",
      cwd: input.cwd,
      detail: `This folder ${held}${partlyRemoved ? ". Part of it was already removed." : ", so it was not removed."}`,
      // Clients translate these two, and say nothing of a data folder that was not found.
      ...(held === HOLDS_SERVER_FILES
        ? { reason: partlyRemoved ? "holds_server_files_partly_removed" : "holds_server_files" }
        : {}),
    });
  });
  yield* keepServerFiles(true);
  const annexed = yield* annexedAdminDir(worktreePath);
  if (Option.isSome(annexed)) {
    const adminDir = annexed.value;
    const writeGitFile = fileSystem.writeFileString(gitFile, `gitdir: ${adminDir}\n`);
    // A kept worktree's annexed files resolve only through the symlink; a gitdir
    // file is the fallback when it cannot be recreated.
    yield* Effect.addFinalizer(() =>
      fileSystem.exists(worktreePath).pipe(
        Effect.flatMap((kept) =>
          kept
            ? fileSystem.remove(gitFile, { force: true }).pipe(
                Effect.andThen(fileSystem.symlink(adminDir, gitFile)),
                Effect.catch(() => writeGitFile),
              )
            : Effect.void,
        ),
        Effect.ignore,
      ),
    );
    yield* fileSystem.remove(gitFile).pipe(
      Effect.andThen(writeGitFile),
      Effect.mapError((cause) => refuse(`failed to replace '${gitFile}'`, cause)),
    );
  }
  const linked = yield* fileSystem.stat(gitFile).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );
  if (!linked) {
    return yield* input.run(
      [
        ...statusConfig,
        "worktree",
        "remove",
        ...(input.force ? ["--force"] : []),
        "--",
        worktreePath,
      ],
      input.cwd,
    );
  }

  const gitOutput = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    input
      .execute({
        operation: input.operation,
        cwd,
        args,
        maxOutputBytes: INDEX_LIST_MAX_BYTES,
        timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
        ...(env === undefined ? {} : { env }),
      })
      .pipe(Effect.map((result) => result.stdout));
  // A registered worktree of this repository: its `.git` file names an admin
  // directory under the common `worktrees/`, whose `gitdir` points back.
  const notAWorktree = refuse(`'${worktreePath}' is not a working tree`);
  const adminDir = path.resolve(
    worktreePath,
    (yield* gitOutput(worktreePath, ["rev-parse", "--absolute-git-dir"]).pipe(
      Effect.mapError(() => notAWorktree),
    )).trim(),
  );
  const commonDir = path.resolve(
    input.cwd,
    (yield* gitOutput(input.cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ])).trim(),
  );
  const pointsBack = yield* fileSystem.readFileString(path.join(adminDir, "gitdir")).pipe(
    // Folders, not `.git` files: a hard-linked copy of the checkout shares its `.git` file.
    Effect.flatMap((gitdir) => {
      const backlink = path.resolve(adminDir, gitdir.trim());
      return path.basename(backlink) === ".git"
        ? samePath(path.dirname(backlink), worktreePath)
        : Effect.succeed(false);
    }),
    Effect.orElseSucceed(() => false),
  );
  if (!pointsBack || !(yield* samePath(path.dirname(adminDir), path.join(commonDir, "worktrees"))))
    return yield* notAWorktree;
  yield* refuseLocked(input, adminDir);
  if (!input.force) {
    // Bound like Git's own check, so `core.worktree` can't point it elsewhere.
    const boundEnv = { GIT_DIR: gitFile, GIT_WORK_TREE: worktreePath };
    const submodules = refuse("working trees containing submodules cannot be moved or removed");
    // An unreadable path counts as present, so a doubt refuses.
    const present = (target: string) =>
      fileSystem.exists(target).pipe(Effect.orElseSucceed(() => true));
    if (yield* present(path.join(adminDir, "modules"))) return yield* submodules;
    const index = yield* gitOutput(worktreePath, ["ls-files", "--stage", "-z"], boundEnv);
    for (const entry of index.split("\0")) {
      if (!entry.startsWith("160000 ")) continue;
      const submodule = entry.slice(entry.indexOf("\t") + 1);
      if (yield* present(path.join(worktreePath, submodule, ".git"))) return yield* submodules;
    }
    const status = yield* gitOutput(
      worktreePath,
      [...statusConfig, "status", "--porcelain", "--ignore-submodules=none"],
      boundEnv,
    );
    if (status !== "")
      return yield* refuse(
        `'${worktreePath}' contains modified or untracked files, use --force to delete it`,
      );
  }

  // A file held open can stop the delete partway, so `.git` goes last and a retry still
  // finds the worktree. Node's recursive `rm` reports the first error while sibling
  // deletes still run, so `.git` must not be among them.
  const gitFileContents = yield* fileSystem
    .readFileString(gitFile)
    .pipe(Effect.mapError(() => notAWorktree));
  const failedToDelete = (cause: unknown) => refuse(`failed to delete '${worktreePath}'`, cause);
  let gone = false;
  // A process that still runs, or Finder, can write into the folder meanwhile.
  for (let round = 0; !gone && round < 5; round++) {
    for (const name of yield* fileSystem
      .readDirectory(worktreePath)
      .pipe(Effect.mapError(failedToDelete))) {
      if (name === ".git") continue;
      yield* keepServerFiles();
      partlyRemoved = true;
      yield* fileSystem
        .remove(path.join(worktreePath, name), { recursive: true, force: true })
        .pipe(Effect.mapError(failedToDelete));
    }
    yield* keepServerFiles();
    yield* fileSystem.remove(gitFile).pipe(Effect.mapError(failedToDelete));
    const restoreGitFile = fileSystem.writeFileString(gitFile, gitFileContents).pipe(Effect.ignore);
    // Only an empty folder goes, so what came into it since the listing is looked at first.
    gone = yield* removeEmptyDirectory(worktreePath).pipe(
      Effect.tapError(() => restoreGitFile),
      Effect.mapError(failedToDelete),
    );
    if (!gone) yield* restoreGitFile;
  }
  if (!gone) return yield* failedToDelete(new Error("New files kept appearing in it."));
  // The folder is gone, so Git only drops the worktree's metadata. The caller's `cwd` may
  // have been inside it; the common Git directory survives, and is named explicitly
  // because `safe.bareRepository=explicit` refuses to discover it.
  return yield* input.run(
    [
      `--git-dir=${commonDir}`,
      "worktree",
      "remove",
      ...(input.force ? ["--force"] : []),
      "--",
      worktreePath,
    ],
    commonDir,
  );
}, Effect.scoped);
