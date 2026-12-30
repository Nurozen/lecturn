// @effect-diagnostics nodeBuiltinImport:off - A plain hash of a string.
/**
 * Lecturn: which files Git ignored when a checkpoint was taken, so a restore can keep them. Rules
 * its tree cannot hold are saved in its commit message, or only their hash when they are long. For
 * a checkpoint with neither, the rules on disk stand in.
 */
import * as NodeCrypto from "node:crypto";

import { VcsProcessExitError } from "@lecturn/contracts";
import { unquoteGitPatchPath } from "@lecturn/shared/gitPatchPath";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const TRAILER = "Lecturn-Ignore-Rules";
const TRAILER_PATTERN = new RegExp(`^${TRAILER}: ([A-Za-z0-9+/=]+)$`, "m");
const HASH_TRAILER = "Lecturn-Ignore-Rules-Sha256";
const HASH_TRAILER_PATTERN = new RegExp(`^${HASH_TRAILER}: ([0-9a-f]{64})$`, "m");
const SAVED_RULES_MAX_CHARACTERS = 64 * 1024;
const TEMPORARY_FOLDER_PREFIX = "lecturn-checkpoint-ignore-";
// Far longer than a restore can run, so a folder this old belongs to one that was killed.
const TEMPORARY_FOLDER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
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

/** `.GITIGNORE` counts too, which Git reads where the volume ignores case. */
export const isIgnoreFile = (file: string) => /(?:^|\/)\.gitignore$/i.test(file);
const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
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

  /** Git does not read a .gitignore that is a symlink. */
  const readWorkspaceRules = (file: string) =>
    fileSystem.readLink(file).pipe(
      Effect.as(""),
      Effect.catch(() => readRules(file)),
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

  /** The .gitignore files above the workspace, which a checkpoint of it does not hold. */
  const readParents = Effect.fn("CheckpointIgnoreRules.readParents")(function* (
    cwd: string,
    prefix: string,
    read: typeof readRules = readRules,
  ) {
    if (prefix === "") return [];
    let folder = yield* fileSystem.realPath(cwd);
    const parents: Array<readonly [string, string]> = [];
    for (const parent of foldersAbove(prefix).slice(0, -1).toReversed()) {
      folder = path.dirname(folder);
      parents.push([parent, yield* read(path.join(folder, ".gitignore"))]);
    }
    return parents;
  });

  const readFiles = (cwd: string, prefix: string, files: ReadonlyArray<string>, read = readRules) =>
    Effect.forEach(
      files,
      (file) =>
        read(path.join(cwd, file)).pipe(
          Effect.map((rules) => [prefix + folderOf(file), rules] as const),
        ),
      { concurrency: 16 },
    );

  /** The rules on disk that a checkpoint's tree does not hold. */
  const readUntracked = Effect.fn("CheckpointIgnoreRules.readUntracked")(function* (
    operation: string,
    cwd: string,
    { gitCommonDir, prefix }: Repository,
  ) {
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
        readFiles(cwd, prefix, listed.stdout.split("\0").filter(isIgnoreFile)),
      ),
    );
    const [shared, parents, hidden] = yield* Effect.all(
      [readSharedRules(operation, cwd, gitCommonDir), readParents(cwd, prefix), readHidden],
      { concurrency: "unbounded" },
    );
    const files = Object.fromEntries(
      [...parents, ...hidden]
        .filter(([, rules]) => rules !== "")
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    );
    const saved = { ...shared, files };
    return { saved, encoded: encodeSavedRules(saved) };
  });

  /** The commit message line that saves the rules a checkpoint's tree will not hold, if any. */
  const readTrailer = (operation: string, cwd: string, repository: Repository) =>
    readUntracked(operation, cwd, repository).pipe(
      Effect.map(({ saved, encoded }) => {
        if (saved.global === "" && saved.exclude === "" && Object.keys(saved.files).length === 0)
          return null;
        return encoded.length > SAVED_RULES_MAX_CHARACTERS
          ? `${HASH_TRAILER}: ${sha256(encoded)}`
          : `${TRAILER}: ${Buffer.from(encoded).toString("base64")}`;
      }),
    );

  /** Removes the folders that killed restores left in the repository, best effort. */
  const removeLeftovers = Effect.fn("CheckpointIgnoreRules.removeLeftovers")(
    function* (gitCommonDir: string) {
      const now = yield* Clock.currentTimeMillis;
      for (const name of yield* fileSystem.readDirectory(gitCommonDir)) {
        if (!name.startsWith(TEMPORARY_FOLDER_PREFIX)) continue;
        const folder = path.join(gitCommonDir, name);
        const modified = Option.getOrUndefined((yield* fileSystem.stat(folder)).mtime);
        if (modified === undefined || now - modified.getTime() < TEMPORARY_FOLDER_MAX_AGE_MS)
          continue;
        yield* fileSystem.remove(folder, { recursive: true, force: true });
      }
    },
    (effect) => Effect.ignore(effect),
  );

  /**
   * Returns a filter for quoted paths from the repository root: those the checkpoint's rules
   * ignore, and those whose rules cannot be read any more. It never fetches. With `remaining`, the
   * rules that hold after a restore: the tree's, those the restore does not touch, and those of
   * these .gitignore files in the workspace, which it leaves.
   */
  const open = Effect.fn("CheckpointIgnoreRules.open")(function* (input: {
    readonly operation: string;
    readonly cwd: string;
    readonly commitOid: string;
    readonly repository: Repository;
    readonly ignoreCase: boolean;
    readonly remaining?: ReadonlyArray<string>;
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
    const hash = HASH_TRAILER_PATTERN.exec(message.stdout)?.[1];
    const present =
      hash === undefined || input.remaining !== undefined
        ? undefined
        : yield* readUntracked(operation, cwd, input.repository).pipe(
            Effect.catchTags({ PlatformError: (cause) => Effect.fail(failure(cause)) }),
          );
    // The checkpoint's rules were too long to save and are different now, so any file might have
    // been ignored.
    const rulesLost = present !== undefined && sha256(present.encoded) !== hash;
    const afterRestore =
      input.remaining === undefined
        ? undefined
        : yield* Effect.all([
            readSharedRules(operation, cwd, gitCommonDir),
            readParents(cwd, prefix, readWorkspaceRules),
            readFiles(cwd, prefix, input.remaining, readWorkspaceRules),
          ]).pipe(
            Effect.map(([present, parents, files]) => ({
              ...present,
              files: Object.fromEntries([...parents, ...files]),
            })),
            Effect.catchTags({ PlatformError: (cause) => Effect.fail(failure(cause)) }),
          );
    const saved =
      afterRestore !== undefined
        ? Option.some(afterRestore)
        : encoded === undefined
          ? Option.fromUndefinedOr(present?.saved)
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
      .makeTempDirectoryScoped({ directory: gitCommonDir, prefix: TEMPORARY_FOLDER_PREFIX })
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

    // Git compares a path that ends in a slash as a file without a name inside the folder. For the
    // folder itself it must exist in the copy, and its name goes without the slash.
    const askAsFolder = Effect.fnUntraced(function* (entry: string) {
      const name = entry.replace(/\/("?)$/, "$1");
      const folder = unquoteGitPatchPath(name);
      if (!folder.split("/").some((part) => part === ".." || part === ".git"))
        yield* fileSystem
          .makeDirectory(path.join(rules, folder), { recursive: true })
          .pipe(Effect.ignore);
      return name;
    });

    /** An entry that ends in a slash is a folder, and the answer is for the folder itself. */
    const ignored = Effect.fn("CheckpointIgnoreRules.ignored")(function* (
      entries: ReadonlyArray<string>,
    ) {
      const kept = new Set<string>();
      if (entries.length === 0) return kept;
      if (rulesLost) return new Set(entries);
      const folders = new Map<string, string>();
      for (const entry of entries)
        if (/\/"?$/.test(entry)) folders.set(yield* askAsFolder(entry), entry);
      const quoted = [
        ...folders.keys(),
        ...(folders.size === 0 ? entries : entries.filter((entry) => !/\/"?$/.test(entry))),
      ];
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
      for (const [name, entry] of folders) if (kept.delete(name)) kept.add(entry);
      return kept;
    });

    return { directory, ignored };
  });

  return { checkIgnore, readTrailer, removeLeftovers, open };
});
