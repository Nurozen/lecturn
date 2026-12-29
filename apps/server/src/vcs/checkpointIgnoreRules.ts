/**
 * Lecturn: which files Git ignored when a checkpoint was taken, so a restore can keep them.
 *
 * The checkpoint's tree holds most ignore files. Those it cannot hold (info/exclude, the user's
 * global file, ignore files above the workspace, and ones that ignore themselves) are saved in the
 * checkpoint's commit message. For a checkpoint without them, the ones on disk stand in.
 */
import { VcsProcessExitError } from "@lecturn/contracts";
import { unquoteGitPatchPath } from "@lecturn/shared/gitPatchPath";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const TRAILER = "Lecturn-Ignore-Rules";
const TRAILER_PATTERN = new RegExp(`^${TRAILER}: ([A-Za-z0-9+/=]+)$`, "m");
const SAVED_RULES_MAX_CHARACTERS = 64 * 1024;
export const IGNORE_LISTING_MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

/** `files` maps a folder ("" or "a/b/", from the repository root) to its .gitignore. */
const SavedIgnoreRules = Schema.Struct({
  global: Schema.String,
  exclude: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
});
const SavedIgnoreRulesJson = Schema.fromJsonString(SavedIgnoreRules);
const encodeSavedRules = Schema.encodeSync(SavedIgnoreRulesJson);
const decodeSavedRules = Schema.decodeUnknownOption(SavedIgnoreRulesJson);

interface Repository {
  readonly gitCommonDir: string;
  /** The workspace's folder from the repository root: "" or "a/b/". */
  readonly prefix: string;
}

type Execute = VcsDriver.VcsDriver["Service"]["execute"];

// "a/b/c.txt" -> "", "a/", "a/b/"
const foldersAbove = (file: string) => {
  const folders = [""];
  for (let end = file.indexOf("/"); end !== -1; end = file.indexOf("/", end + 1))
    folders.push(file.slice(0, end + 1));
  return folders;
};

const isIgnoreFile = (file: string) => /(?:^|\/)\.gitignore$/i.test(file);
const folderOf = (file: string) => file.slice(0, file.lastIndexOf("/") + 1);

// Only the rules themselves: no comments, no blank lines.
const rulesIn = (content: string) =>
  content
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.startsWith("#"))
    .join("\n");

export const make = Effect.fn("CheckpointIgnoreRules.make")(function* (execute: Execute) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const environment = yield* HostProcess.Environment;

  const readRules = (file: string) =>
    fileSystem.readFileString(file).pipe(
      Effect.map(rulesIn),
      Effect.orElseSucceed(() => ""),
    );

  const readSharedRules = Effect.fn("CheckpointIgnoreRules.readSharedRules")(function* (
    operation: string,
    cwd: string,
    gitCommonDir: string,
  ) {
    const configured = yield* execute({
      operation,
      cwd,
      args: ["config", "--type=path", "--get", "core.excludesFile"],
      allowNonZeroExit: true,
    });
    const configHome =
      environment.XDG_CONFIG_HOME ||
      path.join(environment.HOME ?? environment.USERPROFILE ?? "", ".config");
    const globalFile =
      configured.exitCode === 0
        ? configured.stdout.replace(/\r?\n$/, "")
        : path.join(configHome, "git", "ignore");
    const [global, exclude] = yield* Effect.all([
      globalFile === "" ? Effect.succeed("") : readRules(path.resolve(cwd, globalFile)),
      readRules(path.join(gitCommonDir, "info", "exclude")),
    ]);
    return { global, exclude };
  });

  /** Which quoted paths from the repository root the rules in `cwd` ignore, indexed or not. */
  const checkIgnore = Effect.fn("CheckpointIgnoreRules.checkIgnore")(function* (
    operation: string,
    cwd: string,
    quoted: ReadonlyArray<string>,
    config: ReadonlyArray<string> = [],
    env: NodeJS.ProcessEnv = {},
  ) {
    const matched = new Set<string>();
    if (quoted.length === 0) return matched;
    const result = yield* execute({
      operation,
      cwd,
      args: [
        ...config,
        "-c",
        "core.longpaths=true",
        "-c",
        "core.quotePath=true",
        "check-ignore",
        "--no-index",
        "--stdin",
      ],
      env,
      // Explicit magic, so a name that starts with a colon is not read as magic itself.
      stdin: quoted.map((entry) => `${entry.replace(/^"?/, "$&:(top)")}\n`).join(""),
      allowNonZeroExit: true,
      maxOutputBytes: IGNORE_LISTING_MAX_OUTPUT_BYTES,
      outputMode: "error",
    });
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      return yield* new VcsProcessExitError({
        operation,
        command: "git check-ignore",
        cwd,
        exitCode: result.exitCode,
        detail: result.stderr.trim() || "git check-ignore failed.",
      });
    }
    for (const line of result.stdout.split("\n"))
      if (line !== "") matched.add(line.replace(/^("?):\(top\)/, "$1"));
    return matched;
  });

  /** The commit message line that saves the rules a checkpoint's tree will not hold, if any. */
  const readTrailer = Effect.fn("CheckpointIgnoreRules.readTrailer")(function* (
    operation: string,
    cwd: string,
    { gitCommonDir, prefix }: Repository,
  ) {
    const readParents = Effect.gen(function* () {
      if (prefix === "") return [];
      let folder = yield* fileSystem.realPath(cwd);
      const parents: Array<readonly [string, string]> = [];
      for (const parent of foldersAbove(prefix).slice(0, -1).toReversed()) {
        folder = path.dirname(folder);
        parents.push([parent, yield* readRules(path.join(folder, ".gitignore"))]);
      }
      return parents;
    });
    // --directory keeps Git out of folders that a rule ignores as a whole.
    const readHidden = execute({
      operation,
      cwd,
      args: [
        "ls-files",
        "-o",
        "-i",
        "--exclude-standard",
        "--directory",
        "-z",
        "--",
        ":(glob,icase)**/.gitignore",
      ],
      env: { GIT_OPTIONAL_LOCKS: "0" },
      maxOutputBytes: IGNORE_LISTING_MAX_OUTPUT_BYTES,
      outputMode: "error",
    }).pipe(
      Effect.flatMap((listed) =>
        Effect.forEach(
          listed.stdout.split("\0").filter(isIgnoreFile),
          (file) =>
            readRules(path.join(cwd, file)).pipe(
              Effect.map((rules) => [prefix + folderOf(file), rules] as const),
            ),
          { concurrency: 16 },
        ),
      ),
    );
    const [shared, parents, hidden] = yield* Effect.all(
      [readSharedRules(operation, cwd, gitCommonDir), readParents, readHidden],
      { concurrency: "unbounded" },
    );
    const files: Record<string, string> = {};
    let size = shared.global.length + shared.exclude.length;
    if (size > SAVED_RULES_MAX_CHARACTERS) {
      yield* Effect.logWarning("checkpoint capture found too many ignore rules to save", { cwd });
      return null;
    }
    let skipped = 0;
    for (const [folder, rules] of [...parents, ...hidden]) {
      if (rules === "") continue;
      size += folder.length + rules.length;
      if (size > SAVED_RULES_MAX_CHARACTERS) skipped++;
      else files[folder] = rules;
    }
    if (skipped > 0)
      yield* Effect.logWarning("checkpoint capture left out ignore rules", { cwd, skipped });
    if (size === 0) return null;
    return `${TRAILER}: ${Buffer.from(encodeSavedRules({ ...shared, files })).toString("base64")}`;
  });

  /**
   * Returns a filter for quoted paths from the repository root: those the checkpoint's rules
   * ignore, and those whose rules this clone does not have. It never fetches.
   */
  const open = Effect.fn("CheckpointIgnoreRules.open")(function* (input: {
    readonly operation: string;
    readonly cwd: string;
    readonly commitOid: string;
    readonly repository: Repository;
    readonly ignoreCase: boolean;
  }) {
    const { operation, cwd, commitOid } = input;
    const { gitCommonDir, prefix } = input.repository;
    const failure = (cause: { readonly message: string }) =>
      new VcsProcessExitError({
        operation,
        command: "git check-ignore",
        cwd,
        exitCode: 0,
        detail: `Could not read the checkpoint's ignore rules: ${cause.message}`,
      });
    const offline = { GIT_NO_LAZY_FETCH: "1" };
    const [tree, message] = yield* Effect.all(
      [
        execute({
          operation,
          cwd,
          args: [
            "ls-tree",
            "-r",
            "-z",
            "--full-tree",
            commitOid,
            "--",
            ...(prefix === ""
              ? []
              : [prefix, ...foldersAbove(prefix).map((folder) => `${folder}.gitignore`)]),
          ],
          env: { ...offline, GIT_LITERAL_PATHSPECS: "1" },
          maxOutputBytes: IGNORE_LISTING_MAX_OUTPUT_BYTES,
          outputMode: "error",
        }),
        execute({
          operation,
          cwd,
          args: ["-c", "log.showSignature=false", "log", "--no-walk", "--format=%B", commitOid],
          env: offline,
        }),
      ],
      { concurrency: "unbounded" },
    );
    const encoded = TRAILER_PATTERN.exec(message.stdout)?.[1];
    const saved =
      encoded === undefined
        ? Option.none()
        : decodeSavedRules(Buffer.from(encoded, "base64").toString("utf8"));
    const shared = Option.isSome(saved)
      ? saved.value
      : yield* readSharedRules(operation, cwd, gitCommonDir);
    const savedFiles = Option.isSome(saved) ? saved.value.files : {};

    const blobs = new Map<string, string>();
    for (const entry of tree.stdout.split("\0")) {
      const [, oid, file] = /^100[0-7]{3} blob ([0-9a-f]+)\t(.*)$/s.exec(entry) ?? [];
      if (oid === undefined || file === undefined || !isIgnoreFile(file)) continue;
      const folder = folderOf(file);
      if (savedFiles[folder] === undefined) blobs.set(folder, oid);
    }

    // check-ignore reads these copies, with a repository of its own so that the user's present
    // info/exclude does not count.
    const directory = yield* fileSystem
      .makeTempDirectoryScoped({ directory: gitCommonDir, prefix: "lecturn-checkpoint-ignore-" })
      .pipe(Effect.mapError(failure));
    const rules = path.join(directory, "rules");
    const gitDir = path.join(directory, "git");
    const globalFile = path.join(directory, "global");
    const writeRules = Effect.fnUntraced(function* (folder: string, content: string | Uint8Array) {
      // A crafted tree or message must not write outside the copy.
      if (folder.split("/").some((part) => part === ".." || part === ".git")) return;
      const target = path.join(rules, folder);
      yield* fileSystem.makeDirectory(target, { recursive: true });
      const file = path.join(target, ".gitignore");
      yield* typeof content === "string"
        ? fileSystem.writeFileString(file, content)
        : fileSystem.writeFile(file, content);
    });
    yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(rules);
      for (const name of ["info", "objects", "refs"])
        yield* fileSystem.makeDirectory(path.join(gitDir, name), { recursive: true });
      yield* fileSystem.writeFileString(path.join(gitDir, "HEAD"), "ref: refs/heads/main\n");
      yield* fileSystem.writeFileString(path.join(gitDir, "info", "exclude"), shared.exclude);
      yield* fileSystem.writeFileString(globalFile, shared.global);
      for (const [folder, content] of Object.entries(savedFiles))
        yield* writeRules(folder, content);
    }).pipe(Effect.mapError(failure));

    const unknownFolders = new Set<string>();
    const load = Effect.fn("CheckpointIgnoreRules.load")(function* (folders: ReadonlySet<string>) {
      const wanted = [...folders].flatMap((folder) => {
        const oid = blobs.get(folder);
        blobs.delete(folder);
        return oid === undefined ? [] : [{ folder, oid }];
      });
      if (wanted.length === 0) return;
      const chunks: Array<Uint8Array> = [];
      yield* vcsProcess.run({
        operation,
        command: "git",
        cwd,
        args: ["cat-file", "--batch"],
        stdin: wanted.map(({ oid }) => `${oid}\n`).join(""),
        env: offline,
        allowNonZeroExit: true,
        maxOutputBytes: 4_096,
        outputMode: "truncate",
        onStdoutChunk: (chunk) => {
          chunks.push(Buffer.from(chunk));
        },
      });
      const output = Buffer.concat(chunks);
      let offset = 0;
      for (const { folder, oid } of wanted) {
        const end = output.indexOf(10, offset);
        const header = end === -1 ? "" : output.toString("latin1", offset, end);
        if (end !== -1) offset = end + 1;
        const size = header.startsWith(`${oid} blob `) ? Number(header.split(" ")[2]) : null;
        if (size === null) {
          // A partial clone can lack the file.
          unknownFolders.add(folder);
          continue;
        }
        yield* writeRules(folder, output.subarray(offset, offset + size)).pipe(
          Effect.mapError(failure),
        );
        offset += size + 1;
      }
    });

    const ignored = Effect.fn("CheckpointIgnoreRules.ignored")(function* (
      quoted: ReadonlyArray<string>,
    ) {
      const kept = new Set<string>();
      if (quoted.length === 0) return kept;
      const above = quoted.map((entry) => foldersAbove(unquoteGitPatchPath(entry)));
      yield* load(new Set(above.flat()));
      quoted.forEach((entry, index) => {
        // The copy cannot hold a folder whose name is not UTF-8.
        const unknown = above[index]!.some(
          (folder) => unknownFolders.has(folder) || folder.includes("\uFFFD"),
        );
        if (unknown) kept.add(entry);
      });
      const matched = yield* checkIgnore(
        operation,
        rules,
        quoted,
        ["-c", `core.excludesFile=${globalFile}`, "-c", `core.ignoreCase=${input.ignoreCase}`],
        { GIT_DIR: gitDir, GIT_WORK_TREE: rules },
      );
      for (const entry of matched) kept.add(entry);
      return kept;
    });

    return { directory, ignored };
  });

  return { checkIgnore, readTrailer, open };
});
