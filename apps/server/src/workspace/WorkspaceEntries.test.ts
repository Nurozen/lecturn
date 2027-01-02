// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FileFinder } from "@ff-labs/fff-node";
import { it, afterEach, describe, expect } from "@effect/vitest";
import { symlinksSupported } from "@lecturn/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "lecturn-workspace-entries-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.fn(function* (opts?: { prefix?: string; git?: boolean }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const dir = yield* fileSystem.makeTempDirectoryScoped({
    prefix: opts?.prefix ?? "lecturn-workspace-entries-",
  });
  if (opts?.git) {
    yield* git(dir, ["init"]);
  }
  return dir;
});

function writeTextFile(
  cwd: string,
  relativePath: string,
  contents = "",
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const absolutePath = path.join(cwd, relativePath);
    yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
    yield* fileSystem.writeFileString(absolutePath, contents);
  });
}

const git = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const process = yield* VcsProcess.VcsProcess;
    const result = yield* process.run({
      operation: "WorkspaceEntries.test.git",
      command: "git",
      cwd,
      args,
      ...(env ? { env } : {}),
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });

const searchWorkspaceEntries = (input: {
  cwd: string;
  query: string;
  limit: number;
  kind?: "file" | "directory";
}) =>
  Effect.gen(function* () {
    const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
    return yield* workspaceEntries.search(input);
  });

const appendSeparator = (input: string) =>
  Effect.map(HostProcess.Platform, (platform) =>
    input.endsWith("/") || input.endsWith("\\")
      ? input
      : `${input}${platform === "win32" ? "\\" : "/"}`,
  );

it.layer(layerTest, { excludeTestServices: true })("WorkspaceEntries", (it) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("list", () => {
    it.effect("lists immediate children including ignored and empty directories", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        yield* writeTextFile(cwd, "tracked.txt");
        yield* git(cwd, ["add", "tracked.txt"]);
        yield* writeTextFile(cwd, ".gitignore", "node_modules/\n.env\ntracked.txt\n");
        yield* writeTextFile(cwd, ".env", "secret=value");
        if (platform !== "win32") yield* writeTextFile(cwd, ":(draft).md");
        yield* writeTextFile(cwd, "node_modules/pkg/index.js");
        yield* writeTextFile(cwd, "src/index.ts");
        yield* fileSystem.makeDirectory(path.join(cwd, "empty"));
        yield* git(cwd, ["init", "sub"]);
        yield* writeTextFile(cwd, "sub/.gitignore", "dist/\n");
        yield* writeTextFile(cwd, "sub/dist/out.js");
        const gitlink = yield* git(cwd, ["hash-object", "tracked.txt"]);
        yield* git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${gitlink},sub`]);
        // A nested clone that isn't a submodule keeps the outer repository's ignore rules.
        yield* git(cwd, ["init", "node_modules/pkg"]);
        yield* git(cwd, ["init", "sub/dist"]);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const root = yield* workspaceEntries.list({ cwd, directoryPath: "" });
        expect(root.entries).toEqual(
          expect.arrayContaining([
            { path: ".env", kind: "file", ignored: true },
            { path: "node_modules", kind: "directory", ignored: true },
            { path: "src", kind: "directory" },
            { path: "empty", kind: "directory" },
            { path: "tracked.txt", kind: "file" },
            ...(platform === "win32" ? [] : [{ path: ":(draft).md", kind: "file" }]),
          ]),
        );
        expect(root.entries.some((entry) => entry.path.includes("/"))).toBe(false);
        expect(root.entries.some((entry) => entry.path === ".git")).toBe(false);
        expect(root.truncated).toBe(false);
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "node_modules/pkg" })).toEqual({
          entries: [{ path: "node_modules/pkg/index.js", kind: "file", ignored: true }],
          truncated: false,
        });
        // Git refuses pathspecs inside a submodule from the outer repository.
        expect((yield* workspaceEntries.list({ cwd, directoryPath: "sub" })).entries).toEqual(
          expect.arrayContaining([
            { path: "sub/.gitignore", kind: "file" },
            { path: "sub/dist", kind: "directory", ignored: true },
          ]),
        );
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "sub/dist" })).toEqual({
          entries: [{ path: "sub/dist/out.js", kind: "file", ignored: true }],
          truncated: false,
        });
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "empty" })).toEqual({
          entries: [],
          truncated: false,
        });
      }),
    );

    it.effect("lists symlinks as what they point to, hiding ones that cannot be opened", () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        const cwd = yield* makeTempDir({ git: true });
        const outside = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "real.txt");
        yield* writeTextFile(cwd, "realdir/nested.txt");
        yield* writeTextFile(outside, "outside.txt");
        yield* fileSystem.symlink("real.txt", path.join(cwd, "link.txt"));
        yield* fileSystem.symlink("realdir", path.join(cwd, "linkdir"));
        yield* fileSystem.symlink(outside, path.join(cwd, "outside-link"));
        yield* fileSystem.symlink(".git", path.join(cwd, "git-link"));
        yield* fileSystem.symlink("missing", path.join(cwd, "dangling"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const root = yield* workspaceEntries.list({ cwd, directoryPath: "" });
        expect(root.entries.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
          { path: "link.txt", kind: "file" },
          { path: "linkdir", kind: "directory" },
          { path: "real.txt", kind: "file" },
          { path: "realdir", kind: "directory" },
        ]);
        expect(yield* workspaceEntries.list({ cwd, directoryPath: "linkdir" })).toEqual({
          entries: [{ path: "linkdir/nested.txt", kind: "file" }],
          truncated: false,
        });
      }),
    );

    it.effect("hides folder links that lead back to a folder on the listed path", () =>
      // "Expand all folders" loads every folder it expands, so a link that loops would
      // keep nesting the same entries without end.
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        const cwd = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "a/file.txt");
        yield* writeTextFile(cwd, "b/file.txt");
        yield* fileSystem.symlink(".", path.join(cwd, "self"));
        yield* fileSystem.symlink("..", path.join(cwd, "a/up"));
        yield* fileSystem.symlink("../b", path.join(cwd, "a/to-b"));
        yield* fileSystem.symlink("../a", path.join(cwd, "b/to-a"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const paths = (directoryPath: string) =>
          workspaceEntries
            .list({ cwd, directoryPath })
            .pipe(Effect.map(({ entries }) => entries.map((entry) => entry.path).toSorted()));
        expect(yield* paths("")).toEqual(["a", "b"]);
        // A link into a sibling folder is fine on its own...
        expect(yield* paths("a")).toEqual(["a/file.txt", "a/to-b"]);
        // ...but once followed, the sibling's link back is hidden.
        expect(yield* paths("a/to-b")).toEqual(["a/to-b/file.txt"]);
      }),
    );

    it.effect("resolves a folder of many symlinks in bounded batches", () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        const cwd = yield* makeTempDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        // Shaped like a pnpm `node_modules`: one link per package into `.pnpm`.
        const directoryPath = [...Array.from({ length: 80 }, () => "nested"), "node_modules"].join(
          "/",
        );
        const packages = Array.from({ length: 200 }, (_, index) => `pkg-${index}`);
        yield* Effect.forEach(
          packages,
          (name) =>
            Effect.gen(function* () {
              yield* writeTextFile(cwd, `${directoryPath}/.pnpm/${name}/index.js`);
              yield* fileSystem.symlink(`.pnpm/${name}`, path.join(cwd, directoryPath, name));
            }),
          { concurrency: 32, discard: true },
        );
        const realpath = NodeFSP.realpath;
        let inFlight = 0;
        let maxInFlight = 0;
        vi.spyOn(NodeFSP, "realpath").mockImplementation((async (target: string) => {
          maxInFlight = Math.max(maxInFlight, ++inFlight);
          try {
            return await realpath(target);
          } finally {
            inFlight--;
          }
        }) as typeof NodeFSP.realpath);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const { entries } = yield* workspaceEntries.list({ cwd, directoryPath });
        expect(entries.map((entry) => entry.path).toSorted()).toEqual(
          [
            `${directoryPath}/.pnpm`,
            ...packages.map((name) => `${directoryPath}/${name}`),
          ].toSorted(),
        );
        expect(entries.every((entry) => entry.kind === "directory")).toBe(true);
        expect(maxInFlight).toBeLessThanOrEqual(64);
      }),
    );

    it.effect("labels the children of wide folders exactly as git does for each child", () =>
      Effect.gen(function* () {
        // Above 1,000 children, listing first asks whether the whole folder is ignored.
        const cwd = yield* makeTempDir({ git: true });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        yield* writeTextFile(cwd, ".gitignore", "node_modules/\ndist/\n\\[id\\]/\n*.map\n:foo/\n");
        yield* Effect.forEach(
          [
            "node_modules",
            "dist",
            "[id]",
            "src",
            ...(platform !== "win32" ? [":foo"] : []),
          ].flatMap((directory) =>
            Array.from({ length: 1001 }, (_, index) => `${directory}/pkg-${index}.js`),
          ),
          (relativePath) => writeTextFile(cwd, relativePath),
          { concurrency: 32, discard: true },
        );
        for (const relativePath of [
          "dist/kept.js",
          "dist/vendored/index.js",
          "i/page.tsx",
          "[id]/page.tsx",
          "src/bundle.map",
        ]) {
          yield* writeTextFile(cwd, relativePath);
        }
        yield* git(cwd, ["add", "-f", "dist/kept.js", "dist/vendored/index.js", "i/page.tsx"]);
        if (platform !== "win32") {
          yield* fileSystem.symlink(path.join(cwd, "src"), path.join(cwd, "node_modules/link"));
        }

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        for (const { directoryPath, ignored, except } of [
          { directoryPath: "node_modules", ignored: true, except: [] },
          { directoryPath: "dist", ignored: true, except: ["dist/kept.js", "dist/vendored"] },
          // git reads `[id]/page.tsx` as a pathspec, which matches the tracked `i/page.tsx`.
          { directoryPath: "[id]", ignored: true, except: ["[id]/page.tsx"] },
          { directoryPath: "src", ignored: false, except: ["src/bundle.map"] },
          ...(platform !== "win32"
            ? [
                // git refuses to classify paths beyond a symlink, so nothing there is labelled.
                { directoryPath: "node_modules/link", ignored: false, except: [] },
                // Git reads ./:foo literally, so :foo/ in .gitignore labels the whole folder.
                { directoryPath: ":foo", ignored: true, except: [] },
              ]
            : []),
        ]) {
          const { entries } = yield* workspaceEntries.list({ cwd, directoryPath });
          expect(entries.length, directoryPath).toBeGreaterThan(1000);
          expect(
            entries
              .filter((entry) => (entry.ignored === true) !== ignored)
              .map((entry) => entry.path)
              .toSorted(),
            directoryPath,
          ).toEqual(except);
        }
      }),
    );

    it.effect("lists a host folder and its parent, each from its own root", () =>
      Effect.gen(function* () {
        const parent = yield* makeTempDir();
        const path = yield* Path.Path;
        yield* writeTextFile(parent, "linked/notes.md");
        yield* writeTextFile(parent, "sibling/readme.md");
        const linked = path.join(parent, "linked");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        expect(yield* workspaceEntries.list({ cwd: linked, directoryPath: "" })).toEqual({
          entries: [{ path: "notes.md", kind: "file" }],
          truncated: false,
        });
        const up = yield* workspaceEntries.list({ cwd: parent, directoryPath: "" });
        expect(up.entries.map((entry) => entry.path).toSorted()).toEqual(["linked", "sibling"]);
        const escape = yield* workspaceEntries
          .list({ cwd: linked, directoryPath: "../sibling" })
          .pipe(Effect.flip);
        expect(escape._tag).toBe("WorkspaceEntriesReadDirectoryError");
      }),
    );

    it.effect(
      "rejects directory traversal, git internals, and symlinks outside the workspace",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTempDir();
          const outside = yield* makeTempDir();
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* writeTextFile(cwd, ".git/HEAD");
          const platform = yield* HostProcess.Platform;
          if (platform !== "win32") yield* fileSystem.symlink(outside, path.join(cwd, "external"));
          const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
          for (const directoryPath of [
            "../",
            outside,
            ".git",
            "missing",
            ...(platform !== "win32" ? ["external"] : []),
          ]) {
            const error = yield* workspaceEntries.list({ cwd, directoryPath }).pipe(Effect.flip);
            expect(error._tag).toBe("WorkspaceEntriesReadDirectoryError");
          }
        }),
    );

    it.effect("includes images and other binary files in non-git workspace indexes", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir();
        const imagePaths = ["photo.png", "photo.jpg", "photo.jpeg"];
        const binaryPaths = [...imagePaths, "document.pdf", "archive.zip", "data.bin"];
        for (const filePath of binaryPaths) {
          yield* writeTextFile(cwd, filePath, "\0binary contents\n");
        }
        yield* writeTextFile(cwd, "notes.txt", "plain text\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const expectedPaths = [...binaryPaths, "notes.txt"].toSorted();
        const listed = yield* workspaceEntries.list({ cwd });
        expect(listed.entries.map((entry) => entry.path).toSorted()).toEqual(expectedPaths);
        expect(listed.truncated).toBe(false);

        const searched = yield* workspaceEntries.search({
          cwd,
          query: "",
          limit: 100,
          kind: "file",
        });
        expect(searched.entries.map((entry) => entry.path).toSorted()).toEqual(expectedPaths);
        expect(searched.truncated).toBe(false);

        const images = yield* workspaceEntries.search({
          cwd,
          query: "",
          limit: 100,
          imageOnly: true,
        });
        expect(images.entries.map((entry) => entry.path).toSorted()).toEqual(imagePaths.toSorted());
        expect(images.truncated).toBe(false);
      }),
    );
  });

  describe("listIgnoredFiles", () => {
    it.effect("lists ignored files with sizes and skips wholly ignored folders", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", "node_modules/\n.env*\n");
        yield* writeTextFile(cwd, ".env", "A=1");
        yield* writeTextFile(cwd, "apps/web/index.ts", "y");
        yield* git(cwd, ["add", "apps/web/index.ts"]);
        yield* writeTextFile(cwd, "apps/web/.env.local", "B=22");
        yield* writeTextFile(cwd, "node_modules/pkg/index.js", "x");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        expect(yield* workspaceEntries.listIgnoredFiles({ cwd })).toEqual({
          files: [
            { path: ".env", byteLength: 3 },
            { path: "apps/web/.env.local", byteLength: 4 },
          ],
          truncated: false,
        });
      }),
    );

    it.effect("finds ignored files that sort past the listing limit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ git: true });
        yield* writeTextFile(cwd, ".gitignore", "*.secret\n");
        for (let index = 1; index <= 205; index += 1) {
          yield* writeTextFile(cwd, `file-${String(index).padStart(3, "0")}.secret`, "s");
        }

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const listed = yield* workspaceEntries.listIgnoredFiles({ cwd, query: "file-205" });
        expect(listed.files).toContainEqual({ path: "file-205.secret", byteLength: 1 });
      }),
    );
  });

  describe("search", () => {
    it.effect("applies the file filter before limiting search results", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-file-limit-" });
        yield* writeTextFile(cwd, "src/index.ts");
        yield* writeTextFile(cwd, "src/internal.ts");

        const result = yield* searchWorkspaceEntries({
          cwd,
          query: "src",
          limit: 1,
          kind: "file",
        });

        // Native ranking can put either matching file first.
        expect(result.entries).toHaveLength(1);
        expect(result.entries[0]?.kind).toBe("file");
        expect(["src/index.ts", "src/internal.ts"]).toContain(result.entries[0]?.path);
        expect(result.truncated).toBe(true);
      }),
    );

    it.effect("matches glob metacharacters in the query literally", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-brackets-" });
        yield* writeTextFile(cwd, "src/app/game/[id]/index.tsx");
        yield* writeTextFile(cwd, "src/foo{bar}.ts");
        yield* writeTextFile(cwd, "src/main.ts");
        yield* writeTextFile(cwd, "src/notes.md");

        const search = (query: string) =>
          searchWorkspaceEntries({ cwd, query, limit: 10 }).pipe(
            Effect.map((result) => result.entries.map((entry) => entry.path)),
          );

        for (const query of ["game/[i", "game/[id]"]) {
          expect(yield* search(query)).toContain("src/app/game/[id]/index.tsx");
        }
        expect(yield* search("foo{bar}.ts")).toContain("src/foo{bar}.ts");
        expect((yield* search("*.{ts,tsx}")).toSorted()).toEqual([
          "src/app/game/[id]/index.tsx",
          "src/foo{bar}.ts",
          "src/main.ts",
        ]);
        expect((yield* search("*.{ts}")).toSorted()).toEqual(["src/foo{bar}.ts", "src/main.ts"]);
        expect(yield* search("src/{main}.ts")).toEqual(["src/main.ts"]);
        expect(yield* search("src/{foo{bar},notes}.md")).toEqual(["src/notes.md"]);
      }),
    );

    it.effect("excludes gitignored paths for git repositories", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-gitignore-", git: true });
        yield* writeTextFile(cwd, ".gitignore", ".convex/\nconvex/\nignored.txt\n");
        yield* writeTextFile(cwd, "src/keep.ts", "export {};");
        yield* writeTextFile(cwd, "ignored.txt", "ignore me");
        yield* writeTextFile(cwd, ".convex/local-storage/data.json", "{}");
        yield* writeTextFile(cwd, "convex/UOoS-l/convex_local_storage/modules/data.json", "{}");
        yield* writeTextFile(cwd, ".git/info/exclude", "info-excluded.txt\n");
        yield* writeTextFile(cwd, "info-excluded.txt", "ignore me");
        yield* writeTextFile(cwd, ".git/configured-excludes", "configured-excluded.txt\n");
        yield* git(cwd, ["config", "core.excludesFile", ".git/configured-excludes"]);
        yield* writeTextFile(cwd, "configured-excluded.txt", "ignore me");

        const result = yield* searchWorkspaceEntries({ cwd, query: "", limit: 100 });
        const paths = result.entries.map((entry) => entry.path);

        expect(paths).toContain("src");
        expect(paths).toContain("src/keep.ts");
        expect(paths).not.toContain("ignored.txt");
        expect(paths).not.toContain("info-excluded.txt");
        expect(paths).not.toContain("configured-excluded.txt");
        expect(paths.some((entryPath) => entryPath.startsWith(".convex/"))).toBe(false);
        expect(paths.some((entryPath) => entryPath.startsWith("convex/"))).toBe(false);
      }),
    );

    it.effect("excludes tracked paths that match ignore rules", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({
          prefix: "lecturn-workspace-tracked-gitignore-",
          git: true,
        });
        yield* writeTextFile(cwd, ".convex/local-storage/data.json", "{}");
        yield* writeTextFile(cwd, "src/keep.ts", "export {};");
        yield* git(cwd, ["add", ".convex/local-storage/data.json", "src/keep.ts"]);
        yield* writeTextFile(cwd, ".gitignore", ".convex/\n");

        const result = yield* searchWorkspaceEntries({ cwd, query: "", limit: 100 });
        const paths = result.entries.map((entry) => entry.path);

        expect(paths).toContain("src");
        expect(paths).toContain("src/keep.ts");
        expect(paths.some((entryPath) => entryPath.startsWith(".convex/"))).toBe(false);
      }),
    );

    it.effect("indexes symlinked files and directories inside the workspace", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-symlinks-" });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "src/index.ts", "export {};");
        yield* fileSystem.symlink("src", path.join(cwd, "src-link"));
        yield* fileSystem.symlink("src/index.ts", path.join(cwd, "index-link.ts"));
        const symlinkEntries = [
          { kind: "directory", path: "src-link" },
          { kind: "file", path: "index-link.ts" },
        ];

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const searched = yield* searchWorkspaceEntries({ cwd, query: "link", limit: 100 });
        const listed = yield* workspaceEntries.list({ cwd });

        for (const entry of symlinkEntries) {
          expect(searched.entries).toContainEqual(expect.objectContaining(entry));
          expect(listed.entries).toContainEqual(expect.objectContaining(entry));
        }
      }),
    );
    it.effect("skips symlinks that ignore rules hide or that leave the workspace", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-symlinks-", git: true });
        const outside = yield* makeTempDir({ prefix: "lecturn-workspace-symlinks-outside-" });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "src/index.ts", "export {};");
        yield* writeTextFile(cwd, ".ignore", "custom-link\n");
        yield* fileSystem.symlink("src", path.join(cwd, "custom-link"));
        yield* fileSystem.symlink("src/index.ts", path.join(cwd, "tracked-link.ts"));
        yield* fileSystem.symlink("src", path.join(cwd, "ignored-link"));
        yield* fileSystem.symlink("src", path.join(cwd, "kept-link"));
        yield* fileSystem.symlink(outside, path.join(cwd, "outside-link"));
        yield* git(cwd, ["add", "tracked-link.ts"]);
        yield* writeTextFile(cwd, ".gitignore", "tracked-link.ts\nignored-link\n");
        // A submodule path makes `git check-ignore` refuse the whole batch without --no-index.
        const submodule = path.join(cwd, "vendor/sub");
        yield* writeTextFile(submodule, "a.ts", "export {};");
        yield* git(submodule, ["init"]);
        yield* git(submodule, ["add", "a.ts"]);
        yield* git(submodule, [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "commit",
          "-m",
          "init",
        ]);
        yield* git(cwd, ["add", "vendor/sub"]);
        yield* fileSystem.symlink("a.ts", path.join(submodule, "sublink.ts"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const searched = yield* searchWorkspaceEntries({ cwd, query: "link", limit: 100 });
        const listed = yield* workspaceEntries.list({ cwd });

        for (const entries of [searched.entries, listed.entries]) {
          const paths = entries.map((entry) => entry.path);
          expect(paths).toContain("kept-link");
          expect(paths).toContain("vendor/sub/sublink.ts");
          expect(paths).not.toContain("custom-link");
          expect(paths).not.toContain("tracked-link.ts");
          expect(paths).not.toContain("ignored-link");
          expect(paths).not.toContain("outside-link");
        }
      }),
    );
    it.effect("lets the nearest .ignore rule decide a symlink, ahead of git's rules", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-symlinks-", git: true });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, ".gitignore", "*keep*\n");
        yield* writeTextFile(cwd, ".ignore", "!*keep*\n*hide*\n");
        yield* writeTextFile(cwd, "sub/.ignore", "!*hide*\n");
        yield* writeTextFile(cwd, "keep-real.ts", "export {};");
        yield* writeTextFile(cwd, "sub/hide-real.ts", "export {};");
        yield* fileSystem.symlink("keep-real.ts", path.join(cwd, "keep-link.ts"));
        yield* fileSystem.symlink("hide-real.ts", path.join(cwd, "sub/hide-link.ts"));

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const searched = yield* searchWorkspaceEntries({ cwd, query: "link", limit: 100 });
        const listed = yield* workspaceEntries.list({ cwd });

        for (const entries of [searched.entries, listed.entries]) {
          const paths = entries.map((entry) => entry.path);
          expect(paths).toContain("sub/hide-link.ts");
          expect(paths).toContain("keep-link.ts");
        }
        // The real files are shown or hidden by the same rules.
        const listedPaths = listed.entries.map((entry) => entry.path);
        expect(listedPaths).toContain("sub/hide-real.ts");
        expect(listedPaths).toContain("keep-real.ts");
      }),
    );
    it.effect("matches .ignore rules against whole names and treats folder links as links", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-symlinks-", git: true });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "src/index.ts", "export {};");
        yield* writeTextFile(cwd, ".gitignore", "blink\n");
        // `!link` must not re-include `blink`, and `folder-link/` does not apply to a link.
        yield* writeTextFile(cwd, ".ignore", "!link\nfolder-link/\n");
        yield* fileSystem.symlink("src", path.join(cwd, "blink"));
        yield* fileSystem.symlink("src", path.join(cwd, "folder-link"));
        yield* writeTextFile(cwd, "sub/blink", "regular");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const searched = yield* searchWorkspaceEntries({ cwd, query: "link", limit: 100 });
        const listed = yield* workspaceEntries.list({ cwd });

        for (const entries of [searched.entries, listed.entries]) {
          const paths = entries.map((entry) => entry.path);
          expect(paths).not.toContain("blink");
          expect(paths).not.toContain("sub/blink");
          expect(paths).toContain("folder-link");
        }
      }),
    );
    it.effect("finds a path inside a gitignored nested git worktree only by its exact path", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-worktree-", git: true });
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        };
        yield* writeTextFile(cwd, ".gitignore", ".worktrees/\n");
        yield* git(cwd, ["add", ".gitignore"]);
        yield* git(cwd, ["commit", "-m", "init"], env);
        yield* git(cwd, ["worktree", "add", "-b", "x", ".worktrees/x"]);
        yield* writeTextFile(cwd, ".worktrees/x/src/foo.py", "print(1)");
        const expected = [".worktrees/x/src/foo.py"];
        // Windows file names cannot contain a newline.
        if ((yield* HostProcess.Platform) !== "win32") {
          yield* git(cwd, ["worktree", "add", "--detach", ".worktrees/line\nname"]);
          yield* writeTextFile(cwd, ".worktrees/line\nname/src/foo.py", "print(2)");
          expected.unshift(".worktrees/line\nname/src/foo.py");
        }

        const exact = yield* searchWorkspaceEntries({
          cwd,
          query: "src/foo.py",
          limit: 25,
          kind: "file",
        });
        expect(exact.entries.toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual(
          expected.map((path) => ({ path, kind: "file" })),
        );

        const partial = yield* searchWorkspaceEntries({ cwd, query: "src/fo", limit: 25 });
        for (const path of expected) {
          expect(partial.entries.map((entry) => entry.path)).not.toContain(path);
        }
      }),
    );

    it.effect("releases an index nobody searched within the idle timeout on refresh", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-idle-refresh-" });
        yield* writeTextFile(cwd, "src/index.ts");
        let rescans = 0;
        let destroyed = 0;
        const createFinder = FileFinder.create.bind(FileFinder);
        vi.spyOn(FileFinder, "create").mockImplementation((options) => {
          const created = createFinder(options);
          if (created.ok) {
            const finder = created.value;
            const scanFilesAsync = finder.scanFilesAsync.bind(finder);
            finder.scanFilesAsync = () => {
              rescans += 1;
              return scanFilesAsync();
            };
            const destroy = finder.destroy.bind(finder);
            finder.destroy = () => {
              destroyed += 1;
              destroy();
            };
          }
          return created;
        });
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        yield* TestClock.adjust("1 hour");
        yield* searchWorkspaceEntries({ cwd, query: "index", limit: 10 });

        for (let run = 0; run < 3; run++) {
          yield* TestClock.adjust("6 minutes");
          yield* workspaceEntries.refresh(cwd);
        }

        expect({ rescans, destroyed }).toEqual({ rescans: 2, destroyed: 1 });
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  describe.skipIf(!symlinksSupported)("a workspace behind a link", () => {
    /** Two folders, a link to the first, and what happens to the indexes. */
    const setUp = Effect.fn(function* () {
      const base = yield* makeTempDir({ prefix: "lecturn-workspace-linked-" });
      yield* writeTextFile(base, "one/one-file.ts", "shared text\n");
      yield* writeTextFile(base, "two/two-file.ts", "shared text\n");
      const link = `${base}/link`;
      const pointTo = (folder: string) => {
        NodeFS.rmSync(link, { force: true });
        NodeFS.symlinkSync(`${base}/${folder}`, link);
      };
      pointTo("one");
      const log = { created: [] as Array<string>, destroyed: [] as Array<string>, rescans: 0 };
      const create = FileFinder.create.bind(FileFinder);
      vi.spyOn(FileFinder, "create").mockImplementation((options) => {
        const created = create(options);
        if (!created.ok) return created;
        const name = NodePath.basename(options.basePath);
        log.created.push(name);
        const scan = created.value.scanFilesAsync.bind(created.value);
        created.value.scanFilesAsync = () => {
          log.rescans += 1;
          return scan();
        };
        const destroy = created.value.destroy.bind(created.value);
        created.value.destroy = () => {
          log.destroyed.push(name);
          destroy();
        };
        return created;
      });
      const entries = yield* WorkspaceEntries.WorkspaceEntries;
      const names = (cwd: string) =>
        entries
          .search({ cwd, query: "file", limit: 10 })
          .pipe(Effect.map((found) => found.entries.map((entry) => entry.path)));
      const listed = (cwd: string) =>
        entries.list({ cwd }).pipe(Effect.map((found) => found.entries.map((entry) => entry.path)));
      const contents = (cwd: string) =>
        entries
          .searchContents({
            cwd,
            query: "shared text",
            limit: 10,
            caseSensitive: true,
            wholeWord: false,
            useRegex: false,
          })
          .pipe(Effect.map((found) => found.matches.map((match) => match.path)));
      return { base, link, pointTo, log, entries, names, listed, contents };
    });

    it.effect("shares one index with every other path to the folder", () =>
      Effect.gen(function* () {
        const { base, link, log, entries, names, listed, contents } = yield* setUp();
        for (const cwd of [link, `${base}/one`]) {
          expect(yield* names(cwd)).toEqual(["one-file.ts"]);
          expect(yield* listed(cwd)).toEqual(["one-file.ts"]);
          expect(yield* contents(cwd)).toEqual(["one-file.ts"]);
        }
        // One for names and one for contents.
        expect(log.created).toEqual(["one", "one"]);

        yield* writeTextFile(base, "one/later-file.ts");
        yield* entries.refresh(link);
        expect(log.rescans).toBe(2);
        expect((yield* names(`${base}/one`)).toSorted()).toEqual(["later-file.ts", "one-file.ts"]);
      }),
    );

    it.effect("is searched under every name that the system accepts for its folder", () =>
      Effect.gen(function* () {
        const { base, link, log, names } = yield* setUp();
        yield* writeTextFile(base, "Caf\u00e9/one-file.ts");
        yield* writeTextFile(base, "Cafe\u0301/one-file.ts");
        NodeFS.symlinkSync(link, `${base}/second-link`);
        // Capture-only: the folder by its network name, by a substituted and by a mapped drive.
        const isWindows = NodePath.sep === "\\";
        const share = base.replace(/^([a-z]):/iu, "\\\\localhost\\$1$");
        const run = (command: string, args: ReadonlyArray<string>) =>
          NodeChildProcess.execFileSync(command, [...args], { stdio: "pipe" });
        if (isWindows) {
          run("subst", ["X:", base]);
          yield* Effect.addFinalizer(() => Effect.sync(() => run("subst", ["X:", "/D"])));
          run("net", ["use", "Y:", share.split("\\").slice(0, 4).join("\\"), "/persistent:no"]);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => run("net", ["use", "Y:", "/delete", "/y"])),
          );
        }
        const drives = isWindows ? [`${share}\\one`, "X:\\one", `Y:${base.slice(2)}\\one`] : [];
        for (const cwd of drives) {
          const real = NodeFS.realpathSync.native(cwd);
          const again = NodeFS.realpathSync.native(real);
          const { dev, ino } = NodeFS.statSync(cwd, { bigint: true });
          console.log(
            "CAPTURE",
            JSON.stringify({ cwd, real, again, dev: `${dev}`, ino: `${ino}` }),
          );
        }
        for (const cwd of drives) {
          console.log("CAPTURE", cwd, String(yield* Effect.exit(names(cwd))));
        }
        for (const cwd of [
          ...drives,
          `${base}/ONE`,
          `${base}/second-link`,
          `${base}/one/`,
          `/System/Volumes/Data${base}/one`,
          `${base}/Caf\u00e9`,
          `${base}/Cafe\u0301`,
          `${base}/CAFE\u0301`,
        ]) {
          if (!drives.includes(cwd) && !NodeFS.existsSync(cwd)) continue;
          expect(yield* names(cwd)).toEqual(["one-file.ts"]);
          expect(yield* names(cwd)).toEqual(["one-file.ts"]);
        }
        expect(log.destroyed).toEqual([]);
      }),
    );

    it.effect("is searched in its new folder once the link leads there", () =>
      Effect.gen(function* () {
        const { link, pointTo, names, listed, contents } = yield* setUp();
        for (const folder of ["one", "two", "one"]) {
          pointTo(folder);
          expect(yield* names(link)).toEqual([`${folder}-file.ts`]);
          expect(yield* listed(link)).toEqual([`${folder}-file.ts`]);
          expect(yield* contents(link)).toEqual([`${folder}-file.ts`]);
        }
      }),
    );

    it.effect("keeps no index of the folder that the link led to before", () =>
      Effect.gen(function* () {
        const { link, pointTo, log, entries, names } = yield* setUp();
        yield* TestClock.adjust("1 hour");
        yield* names(link);
        pointTo("two");
        for (let run = 0; run < 2; run++) {
          yield* names(link);
          yield* entries.refresh(link);
          expect(log.destroyed).toEqual([]);
          yield* TestClock.adjust("8 minutes");
        }
        expect(log.destroyed).toEqual(["one"]);
        yield* TestClock.adjust("15 minutes");
        expect(log).toMatchObject({ created: ["one", "two"], destroyed: ["one", "two"] });
      }).pipe(
        // The indexes end by the clock that their layer is built with.
        Effect.provide(layerTest, { local: true }),
        Effect.provide(TestClock.layer()),
      ),
    );
  });

  describe("searchContents", () => {
    it.effect("returns content matches with file paths, line numbers, and ranges", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-search-" });
        yield* writeTextFile(
          cwd,
          "src/shapes.ts",
          "export const square = 4;\nexport const Square = 16;\nexport const squareSize = 8;\n",
        );
        yield* writeTextFile(cwd, "src/other.ts", "const circle = true;\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "Square",
          limit: 100,
          caseSensitive: false,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches.map((match) => [match.path, match.lineNumber])).toEqual([
          ["src/shapes.ts", 1],
          ["src/shapes.ts", 2],
        ]);
        expect(result.matches[0]?.matchRanges).toEqual([{ start: 13, end: 19 }]);
        expect(result.truncated).toBe(false);
      }),
    );

    it.effect("honors case sensitivity and gitignore rules", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-ignore-", git: true });
        yield* writeTextFile(cwd, ".gitignore", "ignored.txt\n");
        yield* writeTextFile(cwd, "src/keep.ts", "square\nSquare\n");
        yield* writeTextFile(cwd, "ignored.txt", "Square\n");
        yield* writeTextFile(cwd, ".git/info/exclude", "info-excluded.txt\n");
        yield* writeTextFile(cwd, "info-excluded.txt", "Square\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "Square",
          limit: 100,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });

        expect(result.matches).toHaveLength(1);
        expect(result.matches[0]).toMatchObject({ path: "src/keep.ts", lineNumber: 2 });
      }),
    );

    it.effect("finds later whole-word matches in a file after rejected raw matches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-late-whole-word-" });
        yield* writeTextFile(cwd, "src/words.ts", `${"afoo\n".repeat(10)}foo\n`);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "foo",
          limit: 1,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches).toEqual([
          expect.objectContaining({
            path: "src/words.ts",
            lineNumber: 11,
            matchRanges: [{ start: 0, end: 3 }],
          }),
        ]);
      }),
    );

    it.effect("treats astral-plane letters as whole word characters", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-astral-word-" });
        yield* writeTextFile(cwd, "src/words.ts", "𐐀foo foo foo𐐀\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "foo",
          limit: 100,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches).toEqual([
          expect.objectContaining({
            path: "src/words.ts",
            lineNumber: 1,
            matchRanges: [{ start: 6, end: 9 }],
          }),
        ]);
      }),
    );

    it.effect("matches punctuation-edged whole-word queries including adjacent occurrences", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-punctuation-" });
        yield* writeTextFile(cwd, "src/words.ts", "-foo- -foo- -foo-\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "-foo-",
          limit: 100,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(result.matches).toHaveLength(1);
        expect(result.matches[0]).toMatchObject({
          path: "src/words.ts",
          lineNumber: 1,
          matchRanges: [
            { start: 0, end: 5 },
            { start: 6, end: 11 },
            { start: 12, end: 17 },
          ],
        });
      }),
    );

    it.effect("caps matches per file so one dense file cannot fill the page", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-per-file-cap-" });
        yield* writeTextFile(cwd, "src/dense.ts", "needle\n".repeat(300));
        yield* writeTextFile(cwd, "src/other.ts", "needle\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "needle",
          limit: 500,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });

        const byPath = new Map<string, number>();
        for (const match of result.matches) {
          byPath.set(match.path, (byPath.get(match.path) ?? 0) + 1);
        }
        expect(byPath.get("src/dense.ts")).toBe(100);
        expect(byPath.get("src/other.ts")).toBe(1);
      }),
    );

    it.effect("preserves regex escapes during case-insensitive searches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-regex-" });
        yield* writeTextFile(cwd, "src/shapes.ts", "Square\nsquare\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "\\SQUARE",
          limit: 100,
          caseSensitive: false,
          wholeWord: false,
          useRegex: true,
        });

        expect(result.matches.map((match) => match.lineNumber)).toEqual([1, 2]);
      }),
    );

    it.effect("searches an invalid regex literally without matching case", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-invalid-regex-" });
        yield* writeTextFile(cwd, "src/calls.ts", "call(Foo(bar));\n");

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "foo(",
          limit: 100,
          caseSensitive: false,
          wholeWord: false,
          useRegex: true,
        });

        expect(result.regexFallbackError).toBeDefined();
        expect(result.matches).toEqual([
          expect.objectContaining({
            path: "src/calls.ts",
            lineNumber: 1,
            matchRanges: [{ start: 5, end: 9 }],
          }),
        ]);
      }),
    );

    it.effect("maps multi-byte lines to string-indexed ranges", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-multibyte-" });
        yield* writeTextFile(cwd, "src/notes.ts", 'const label = "héllo wörld";\n');

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const result = yield* workspaceEntries.searchContents({
          cwd,
          query: "wörld",
          limit: 100,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });

        expect(result.matches).toHaveLength(1);
        const match = result.matches[0]!;
        const range = match.matchRanges[0]!;
        expect(match.lineContent.slice(range.start, range.end)).toBe("wörld");
      }),
    );

    it.effect("keeps matches past the truncated part of a long line", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-long-line-" });
        yield* writeTextFile(cwd, "dist/app.min.js", `${"x".repeat(600)} needleSuffix\n`);

        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const search = (wholeWord: boolean) =>
          workspaceEntries.searchContents({
            cwd,
            query: "needle",
            limit: 100,
            caseSensitive: true,
            wholeWord,
            useRegex: false,
          });

        expect((yield* search(false)).matches).toEqual([
          expect.objectContaining({ path: "dist/app.min.js", lineNumber: 1 }),
        ]);
        expect((yield* search(true)).matches).toEqual([]);
      }),
    );

    it.effect("keeps answering from the live index when a refresh outlasts the scan wait", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-refresh-" });
        yield* writeTextFile(cwd, "src/notes.ts", "const needle = 1;\n");
        let scansOutlastWait = false;
        let finders = 0;
        let rescans = 0;
        const createFinder = FileFinder.create.bind(FileFinder);
        vi.spyOn(FileFinder, "create").mockImplementation((options) => {
          const created = createFinder(options);
          if (created.ok) {
            const finder = created.value;
            finders += 1;
            // The synchronous rescan and grep wait on fff's picker lock on the event loop.
            finder.scanFiles = () => {
              throw new Error("refresh must not rescan on the JS thread");
            };
            finder.grep = () => {
              throw new Error("search must not grep on the JS thread");
            };
            const scanFilesAsync = finder.scanFilesAsync.bind(finder);
            finder.scanFilesAsync = () => {
              rescans += 1;
              return scanFilesAsync();
            };
            const waitForIndexReady = finder.waitForIndexReady.bind(finder);
            finder.waitForIndexReady = (timeoutMs) =>
              scansOutlastWait
                ? Promise.resolve({ ok: true, value: false })
                : waitForIndexReady(timeoutMs);
          }
          return created;
        });
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const searchNeedle = workspaceEntries.searchContents({
          cwd,
          query: "needle",
          limit: 100,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });
        yield* searchNeedle;

        scansOutlastWait = true;
        yield* workspaceEntries.refresh(cwd);
        const result = yield* searchNeedle;

        expect(result.matches.map((match) => match.path)).toEqual(["src/notes.ts"]);
        // The second search ran on the rescanned live finder, not a rebuild.
        expect({ finders, rescans }).toEqual({ finders: 1, rescans: 1 });
      }),
    );

    it.effect("serves content search once a first scan that outlasted the wait finishes", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-content-slow-scan-" });
        yield* writeTextFile(cwd, "src/notes.ts", "const needle = 1;\n");
        // Real finders; only the initial wait and the progress it reads report a scan still running.
        let scanning = true;
        let finders = 0;
        let settle = (): Promise<unknown> => Promise.resolve();
        const createFinder = FileFinder.create.bind(FileFinder);
        vi.spyOn(FileFinder, "create").mockImplementation((options) => {
          const created = createFinder(options);
          if (!created.ok) return created;
          const finder = created.value;
          finders += 1;
          const waitForIndexReady = finder.waitForIndexReady.bind(finder);
          settle = () => waitForIndexReady(15_000);
          finder.waitForIndexReady = (timeoutMs) =>
            scanning ? Promise.resolve({ ok: true, value: false }) : waitForIndexReady(timeoutMs);
          const getScanProgress = finder.getScanProgressAsync.bind(finder);
          finder.getScanProgressAsync = async () => {
            const progress = await getScanProgress();
            return scanning && progress.ok
              ? {
                  ok: true,
                  value: { ...progress.value, isScanning: true, isWarmupComplete: false },
                }
              : progress;
          };
          return created;
        });
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const searchNeedle = workspaceEntries
          .searchContents({
            cwd,
            query: "needle",
            limit: 100,
            caseSensitive: true,
            wholeWord: false,
            useRegex: false,
          })
          .pipe(
            Effect.map((result): unknown => result.matches.map((match) => match.path)),
            Effect.catchTags({
              WorkspaceSearchIndexScanTimedOut: (error) => Effect.succeed<unknown>(error._tag),
            }),
          );

        const whileScanning = yield* Effect.all([searchNeedle, searchNeedle], {
          concurrency: "unbounded",
        });
        scanning = false;
        yield* Effect.promise(() => settle());
        const afterScan = yield* searchNeedle;

        expect({ whileScanning, afterScan, finders }).toEqual({
          whileScanning: ["WorkspaceSearchIndexScanTimedOut", "WorkspaceSearchIndexScanTimedOut"],
          afterScan: ["src/notes.ts"],
          finders: 1,
        });
      }),
    );
  });

  describe("browse", () => {
    it.effect("shows dot directories in directory mode and hidden-prefix mode", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-browse-hidden-" });
        yield* writeTextFile(cwd, ".config/settings.json", "{}");
        yield* writeTextFile(cwd, "config/settings.json", "{}");
        const cwdWithSeparator = yield* appendSeparator(cwd);

        const directoryResult = yield* workspaceEntries.browse({
          partialPath: cwdWithSeparator,
        });
        const hiddenPrefixResult = yield* workspaceEntries.browse({
          partialPath: `${cwdWithSeparator}.c`,
        });

        expect(directoryResult.entries.map((entry) => entry.name)).toEqual([".config", "config"]);
        expect(hiddenPrefixResult).toEqual({
          parentPath: cwd,
          entries: [{ name: ".config", fullPath: path.join(cwd, ".config") }],
        });
      }),
    );

    it.effect("marks only a missing directory as missing when browsing fails", () =>
      Effect.gen(function* () {
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-browse-missing-" });
        yield* writeTextFile(cwd, "file.txt", "");

        const missing = yield* workspaceEntries
          .browse({ partialPath: `${path.join(cwd, "absent", "nested")}${path.sep}` })
          .pipe(Effect.flip);
        const underFile = yield* workspaceEntries
          .browse({ partialPath: `${path.join(cwd, "file.txt")}${path.sep}` })
          .pipe(Effect.flip);

        expect(missing).toMatchObject({
          _tag: "WorkspaceEntriesReadDirectoryError",
          pathMissing: true,
        });
        expect(underFile).toMatchObject({
          _tag: "WorkspaceEntriesReadDirectoryError",
          pathMissing: false,
        });
      }),
    );

    it.effect("lists symlinks to directories under their link path", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir({ prefix: "lecturn-workspace-browse-symlink-" });
        const externalTarget = yield* makeTempDir({
          prefix: "lecturn-workspace-browse-symlink-target-",
        });
        yield* writeTextFile(cwd, "real-dir/readme.md", "hi");
        yield* writeTextFile(cwd, "plain.txt", "hi");

        yield* fileSystem.symlink(externalTarget, path.join(cwd, "personal"));
        yield* fileSystem.symlink(path.join(cwd, "plain.txt"), path.join(cwd, "file-link"));
        yield* fileSystem.symlink(path.join(cwd, "does-not-exist"), path.join(cwd, "broken-link"));

        const result = yield* workspaceEntries.browse({
          partialPath: yield* appendSeparator(cwd),
        });

        expect(result.entries).toEqual([
          { name: "personal", fullPath: path.join(cwd, "personal") },
          { name: "real-dir", fullPath: path.join(cwd, "real-dir") },
        ]);
      }),
    );
  });
});

const WORD = "MADEUPWORD";
const toPosix = (file: string) => file.replaceAll(NodePath.sep, "/");

describe("the server's own files", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Runs `test` with a server whose home is `home` below the folder it is given. */
  const withHome = <A, E>(
    home: string,
    test: (
      base: string,
    ) => Effect.Effect<
      A,
      E,
      | WorkspaceEntries.WorkspaceEntries
      | ServerConfig.ServerConfig
      | VcsProcess.VcsProcess
      | FileSystem.FileSystem
      | Path.Path
      | Scope.Scope
    >,
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "lecturn-workspace-entries-" }),
      );
      return yield* Effect.gen(function* () {
        const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
        yield* writeTextFile(secretsDir, "example-key.bin", `${WORD} key\n`);
        yield* writeTextFile(secretsDir, "example-key.png", `${WORD} key\n`);
        yield* writeTextFile(stateDir, "unfinished-saves/example-key.bin", `${WORD} key\n`);
        yield* writeTextFile(stateDir, "unfinished-saves/example-key.png", `${WORD} key\n`);
        yield* writeTextFile(stateDir, "example-key.sqlite", `${WORD} key\n`);
        yield* writeTextFile(stateDir, "example-note.txt", `${WORD} note\n`);
        yield* writeTextFile(base, "src/example-note.txt", `${WORD} note\n`);
        yield* writeTextFile(base, "src/example-note.png", `${WORD} note\n`);
        return yield* test(base);
      }).pipe(
        Effect.provide(
          WorkspaceEntries.layer.pipe(
            Layer.provide(WorkspacePaths.layer),
            Layer.provideMerge(VcsProcess.layer),
            Layer.provideMerge(ServerConfig.ServerConfig.layerTest(base, path.join(base, home))),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

  /** Every kind of result for one workspace, as the paths and lines a client sees. */
  const collect = Effect.fn("collect")(function* (
    cwd: string,
    folders: ReadonlyArray<string>,
    searches: ReadonlyArray<string> = ["example"],
  ) {
    const entries = yield* WorkspaceEntries.WorkspaceEntries;
    const content = (useRegex: boolean) =>
      entries
        .searchContents({
          cwd,
          query: WORD,
          limit: 50,
          caseSensitive: false,
          wholeWord: false,
          useRegex,
        })
        .pipe(Effect.map(({ matches }) => matches.map((match) => match.path)));
    const names = (found: { readonly entries: ReadonlyArray<{ readonly path: string }> }) =>
      found.entries.map((entry) => entry.path);
    return {
      contents: yield* content(false),
      contentsByRegex: yield* content(true),
      names: (yield* Effect.forEach(searches, (query) =>
        Effect.all([
          entries.search({ cwd, query, limit: 50 }),
          entries.search({ cwd, query, limit: 50, kind: "file" }),
          entries.search({ cwd, query, limit: 50, kind: "directory" }),
          entries.search({ cwd, query, limit: 50, imageOnly: true }),
        ]),
      ))
        .flat()
        .flatMap(names),
      list: names(yield* entries.list({ cwd })),
      folders: (yield* Effect.forEach(folders, (directoryPath) =>
        entries.list({ cwd, directoryPath }),
      )).flatMap(names),
      ignored: (yield* entries.listIgnoredFiles({ cwd })).files.map((file) => file.path),
      browsed: (yield* entries.browse({ partialPath: `${cwd}/` })).entries.map(({ name }) => name),
    };
  });
  const isInternalName = (name: string) =>
    /example-key|secrets$|unfinished-saves$|\.sqlite/.test(name);

  it.live.each([
    { name: "a plain folder", home: "home" },
    { name: "a plain folder with a hidden home", home: ".home" },
    { name: "a repository", home: "home", git: true },
    { name: "a repository that ignores it", home: "home", git: true, gitignore: "home/\n" },
    {
      name: "a repository where .ignore brings it back",
      home: "home",
      git: true,
      gitignore: "home/\n",
      ignore: "!home/\n!home/**\n",
    },
    {
      name: "a repository that ignores each file",
      home: "home",
      git: true,
      gitignore: "*.bin\n*.sqlite\n",
    },
  ])("are left out of every result for $name", ({ home, git: isRepository, gitignore, ignore }) =>
    withHome(home, (cwd) =>
      Effect.gen(function* () {
        if (isRepository) yield* git(cwd, ["init", "-q"]);
        if (gitignore) yield* writeTextFile(cwd, ".gitignore", gitignore);
        if (ignore) yield* writeTextFile(cwd, ".ignore", ignore);
        const found = yield* collect(
          cwd,
          [
            "",
            home,
            `${home}/userdata`,
            `${home}/userdata/secrets`,
            `${home}/userdata/unfinished-saves`,
            "src",
          ],
          ["example", "secrets", "key", "secrets/example-key.bin", "unfinished-saves/example-key"],
        );
        for (const [kind, result] of Object.entries(found)) {
          expect([kind, result.filter(isInternalName)]).toEqual([kind, []]);
        }
        expect(found.contents).toContain("src/example-note.txt");
        expect(found.contentsByRegex).toContain("src/example-note.txt");
        expect(found.names).toContain("src/example-note.png");
        expect(found.list).toContain("src/example-note.txt");
        expect(found.folders).toEqual(
          expect.arrayContaining([
            `${home}/userdata`,
            `${home}/userdata/example-note.txt`,
            "src/example-note.txt",
          ]),
        );
      }),
    ),
  );

  it.live("are left out of a workspace that is their folder or lies inside it", () =>
    withHome("home", () =>
      Effect.gen(function* () {
        const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
        yield* writeTextFile(secretsDir, "inner/example-key.txt", WORD);
        for (const cwd of [secretsDir, `${secretsDir}/inner`, `${stateDir}/unfinished-saves`]) {
          const found = yield* collect(cwd, [""]);
          expect(Object.values(found).flat()).toEqual([]);
        }
        const state = yield* collect(stateDir, ["", "secrets"]);
        expect(Object.values(state).flat().filter(isInternalName)).toEqual([]);
        expect(state.list).toContain("example-note.txt");
        expect(state.contents).toEqual(["example-note.txt"]);

        // Git lists an ignored file only where the folder also holds other files.
        yield* git(stateDir, ["init", "-q"]);
        yield* writeTextFile(stateDir, ".gitignore", "*.sqlite\n*.log\n");
        yield* writeTextFile(stateDir, "example.log", "text");
        const { files } = yield* (yield* WorkspaceEntries.WorkspaceEntries).listIgnoredFiles({
          cwd: stateDir,
        });
        expect(files.map((file) => file.path)).toEqual(["example.log"]);
      }),
    ),
  );

  it.live.skipIf(!symlinksSupported)("are left out behind links and in another letter case", () =>
    withHome("home", (base) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
        // The state folder is outside this workspace, with links to it inside.
        const cwd = `${base}/src`;
        yield* fileSystem.symlink(`${secretsDir}/example-key.bin`, `${cwd}/file-link`);
        yield* fileSystem.symlink(secretsDir, `${cwd}/folder-link`);
        yield* fileSystem.symlink(stateDir, `${cwd}/state-link`);
        const outside = yield* collect(cwd, [""], ["link", "example"]);
        expect(Object.values(outside).flat()).not.toContain("file-link");
        expect(Object.values(outside).flat()).not.toContain("folder-link");

        // Here the links lead to folders of the workspace itself.
        const linked = `${base}/../around-${NodePath.basename(base)}`;
        yield* fileSystem.symlink(base, linked);
        yield* Effect.addFinalizer(() => fileSystem.remove(linked).pipe(Effect.ignore));
        const ignoresCase = yield* fileSystem.exists(`${base}/HOME`);
        for (const workspace of [base, linked, ...(ignoresCase ? [base.toUpperCase()] : [])]) {
          const found = yield* collect(
            workspace,
            [
              "src",
              "src/state-link",
              "src/state-link/secrets",
              "src/folder-link",
              ...(ignoresCase ? ["HOME/userdata", "HOME/USERDATA/SECRETS"] : []),
            ],
            ["link", "example"],
          );
          const all = Object.values(found).flat();
          expect(all.filter(isInternalName)).toEqual([]);
          expect(all.filter((name) => /(file|folder)-link$/.test(name))).toEqual([]);
          expect(found.names).toContain("src/state-link");
          expect(found.folders).toContain("src/state-link/example-note.txt");
        }
      }),
    ),
  );

  it.live("are left out when Git knows their folder by another letter case", () =>
    withHome("home", (cwd) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        if (!(yield* fileSystem.exists(`${cwd}/HOME`))) return;
        yield* git(cwd, ["init", "-q"]);
        yield* git(cwd, ["config", "core.ignorecase", "false"]);
        const blob = yield* git(cwd, [
          "hash-object",
          "-w",
          "home/userdata/secrets/example-key.bin",
        ]);
        yield* git(cwd, [
          "update-index",
          "--add",
          "--cacheinfo",
          `100644,${blob},HOME/userdata/secrets/example-key.bin`,
        ]);
        const found = yield* collect(cwd, [""]);
        expect(Object.values(found).flat().filter(isInternalName)).toEqual([]);
      }),
    ),
  );

  it.live("count towards neither the limit nor truncated", () =>
    withHome("home", (cwd) =>
      Effect.gen(function* () {
        const entries = yield* WorkspaceEntries.WorkspaceEntries;
        const fileSystem = yield* FileSystem.FileSystem;
        const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
        yield* fileSystem.remove(`${stateDir}/example-note.txt`);
        yield* fileSystem.remove(`${cwd}/src/example-note.png`);
        yield* writeTextFile(cwd, "src/example-note.md", `${WORD} note\n`);
        for (let index = 0; index < 300; index += 1) {
          yield* writeTextFile(secretsDir, `example-note-${index}.txt`, `${WORD} note\n`);
        }
        const contents = (limit: number) =>
          entries.searchContents({
            cwd,
            query: `${WORD} note`,
            limit,
            caseSensitive: true,
            wholeWord: false,
            useRegex: false,
          });
        const names = (limit: number) =>
          entries.search({ cwd, query: "example-note", limit, kind: "file" });
        // The clock stands still, so that no search runs out of time.
        vi.spyOn(performance, "now").mockReturnValue(0);
        for (const find of [contents, names]) {
          // Two files match outside the state folder.
          const one: { readonly truncated: boolean } = yield* find(1);
          const two: { readonly truncated: boolean } = yield* find(2);
          expect([one.truncated, two.truncated]).toEqual([true, false]);
        }
        expect((yield* contents(2)).matches).toHaveLength(2);
        expect((yield* names(2)).entries).toHaveLength(2);
      }),
    ),
  );

  /** A workspace link to `src`, which leads to the server's own files between two calls. */
  const makeTurningLink = Effect.fn(function* (base: string) {
    const { secretsDir } = yield* ServerConfig.ServerConfig;
    const cwd = NodePath.join(base, "workspace");
    const pointTo = (folder: string) => {
      NodeFS.rmSync(cwd, { force: true });
      NodeFS.symlinkSync(folder, cwd);
    };
    const turnBack = () => pointTo(`${base}/src`);
    turnBack();
    return { cwd, turnAway: () => pointTo(secretsDir), turnBack };
  });

  /** The folder `src`, which is a link to the server's own files between two calls. */
  const makeReplacedFolder = Effect.fn(function* (base: string) {
    const { secretsDir } = yield* ServerConfig.ServerConfig;
    const cwd = NodePath.join(base, "src");
    let isAway = false;
    const turnAway = () => {
      NodeFS.renameSync(cwd, `${base}/moved`);
      NodeFS.symlinkSync(secretsDir, cwd);
      isAway = true;
    };
    const turnBack = () => {
      if (!isAway) return;
      NodeFS.rmSync(cwd);
      NodeFS.renameSync(`${base}/moved`, cwd);
      isAway = false;
    };
    return { cwd, turnAway, turnBack };
  });

  /** Counts the finders. The first one is changed, and the later ones are as they come. */
  const watchFinders = (on: {
    readonly change?: (finder: FileFinder) => void;
    readonly beforeCreate?: () => void;
    readonly afterDestroy?: () => void;
  }) => {
    const log = { created: 0, open: 0 };
    const create = FileFinder.create.bind(FileFinder);
    vi.spyOn(FileFinder, "create").mockImplementation((options) => {
      const isFirst = log.created === 0;
      if (isFirst) on.beforeCreate?.();
      const created = create(options);
      if (!created.ok) return created;
      log.created += 1;
      log.open += 1;
      const destroy = created.value.destroy.bind(created.value);
      created.value.destroy = () => {
        destroy();
        log.open -= 1;
        on.afterDestroy?.();
      };
      if (isFirst) on.change?.(created.value);
      return created;
    });
    return log;
  };
  /** Calls `after` once the finder has listed its folders, which comes before the answer. */
  const afterFolders = (finder: FileFinder, after: () => void) => {
    const run = finder.directorySearchAsync.bind(finder);
    finder.directorySearchAsync = async (...args) => {
      const result = await run(...args);
      after();
      return result;
    };
  };
  const ownNames = (cwd: string) =>
    searchWorkspaceEntries({ cwd, query: "example", limit: 20, kind: "file" }).pipe(
      Effect.map((found) => found.entries.map((entry) => entry.path)),
      Effect.catchTags({
        WorkspaceSearchIndexCreateFailed: (error) => Effect.succeed([error._tag as string]),
      }),
    );
  const refused = ["WorkspaceSearchIndexCreateFailed"];

  it.live.each([
    { when: "from before the finder is made", late: false },
    { when: "while the finder scans", late: true },
  ])("are left out when the workspace folder is replaced $when", ({ late }) =>
    withHome("home", (base) =>
      Effect.gen(function* () {
        const { cwd, turnAway, turnBack } = yield* makeReplacedFolder(base);
        const log = watchFinders({
          ...(late ? {} : { beforeCreate: turnAway }),
          change: (finder) => {
            finder.waitForScanBlocking(5_000);
            const wait = finder.waitForIndexReady.bind(finder);
            finder.waitForIndexReady = async (timeout) => {
              if (late) {
                turnAway();
                await finder.scanFilesAsync();
                finder.waitForScanBlocking(5_000);
              }
              return wait(timeout);
            };
            // The folder is back before the names are compared with its path.
            afterFolders(finder, turnBack);
          },
          afterDestroy: turnBack,
        });
        expect(yield* ownNames(cwd)).toEqual(refused);
        expect(log).toEqual({ created: 1, open: 0 });
        expect((yield* ownNames(cwd)).toSorted()).toEqual(["example-note.png", "example-note.txt"]);
        expect(log).toEqual({ created: 2, open: 1 });
      }),
    ),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when the workspace folder is replaced in a scan that outlasts the wait",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const { cwd, turnAway, turnBack } = yield* makeReplacedFolder(base);
          let searches = 0;
          let isScanning = true;
          const log = watchFinders({
            afterDestroy: turnBack,
            change: (finder) => {
              finder.waitForIndexReady = async () => {
                finder.waitForScanBlocking(5_000);
                return { ok: true, value: false };
              };
              finder.getScanProgressAsync = async () => ({
                ok: true,
                value: {
                  scannedFilesCount: 0,
                  isScanning,
                  isWatcherReady: true,
                  isWarmupComplete: true,
                },
              });
              const search = finder.fileSearchAsync.bind(finder);
              finder.fileSearchAsync = async (...args) => {
                searches += 1;
                if (searches === 2) {
                  turnAway();
                  await finder.scanFilesAsync();
                  finder.waitForScanBlocking(5_000);
                  isScanning = false;
                }
                return search(...args);
              };
            },
          });
          const notes = ["example-note.png", "example-note.txt"];
          expect((yield* ownNames(cwd)).toSorted()).toEqual(notes);
          expect(yield* ownNames(cwd)).toEqual(refused);
          expect(log).toEqual({ created: 1, open: 0 });
          expect((yield* ownNames(cwd)).toSorted()).toEqual(notes);
          expect(log).toEqual({ created: 2, open: 1 });
        }),
      ),
  );

  it.live.each([
    { name: "after an index is refused that nobody waits for", refused: true, created: 2 },
    { name: "from the one index that given-up requests asked for", refused: false, created: 1 },
  ])("let the next search answer $name", ({ refused: isRefused, created }) =>
    withHome("home", (base) => {
      const scanning = Promise.withResolvers<void>();
      const scanned = Promise.withResolvers<void>();
      const replaced = Promise.withResolvers<void>();
      const logger = Logger.make(({ message }) => {
        if (String(message).includes("was replaced")) replaced.resolve();
      });
      return Effect.gen(function* () {
        const { cwd, turnAway, turnBack } = yield* makeReplacedFolder(base);
        const log = watchFinders({
          change: (finder) => {
            finder.waitForScanBlocking(5_000);
            const wait = finder.waitForIndexReady.bind(finder);
            finder.waitForIndexReady = async (timeout) => {
              scanning.resolve();
              await scanned.promise;
              return wait(timeout);
            };
          },
        });
        const notes = ["example-note.png", "example-note.txt"];
        const requests = yield* Effect.forEach([1, 2, 3], () => Effect.forkChild(ownNames(cwd)));
        yield* Effect.promise(() => scanning.promise);
        yield* Fiber.interruptAll(requests);
        if (isRefused) turnAway();
        scanned.resolve();
        if (isRefused) yield* Effect.promise(() => replaced.promise);
        turnBack();
        expect((yield* ownNames(cwd)).toSorted()).toEqual(notes);
        expect(log).toEqual({ created, open: 1 });

        const searching = Promise.withResolvers<void>();
        vi.spyOn(FileFinder.prototype, "fileSearchAsync").mockImplementationOnce(() => {
          searching.resolve();
          return new Promise(() => {});
        });
        const request = yield* Effect.forkChild(ownNames(cwd));
        yield* Effect.promise(() => searching.promise);
        yield* Fiber.interrupt(request);
        expect((yield* ownNames(cwd)).toSorted()).toEqual(notes);
        expect(log).toEqual({ created, open: 1 });
      }).pipe(Effect.provide(Logger.layer([logger])));
    }),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when the workspace link is missing as it is looked up",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const { cwd, turnAway, turnBack } = yield* makeTurningLink(base);
          const realpath = NodeFSP.realpath;
          let isMissing = true;
          vi.spyOn(NodeFSP, "realpath").mockImplementation((async (file: string) => {
            if (file !== cwd || !isMissing) return realpath(file);
            isMissing = false;
            NodeFS.rmSync(cwd);
            return realpath(file).finally(turnAway);
          }) as typeof NodeFSP.realpath);
          const log = watchFinders({
            change: (finder) => {
              finder.waitForScanBlocking(5_000);
              afterFolders(finder, turnBack);
            },
            afterDestroy: turnBack,
          });
          expect(yield* ownNames(cwd)).toEqual(refused);
          expect(log).toEqual({ created: 1, open: 0 });
          expect((yield* ownNames(cwd)).toSorted()).toEqual([
            "example-note.png",
            "example-note.txt",
          ]);
          expect(log).toEqual({ created: 2, open: 1 });
        }),
      ),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when the workspace folder is replaced before Git searches, and back after",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const { cwd, turnAway, turnBack } = yield* makeReplacedFolder(base);
          yield* git(base, ["init", "-q"]);
          watchFinders({
            change: (finder) => {
              let isFirst = true;
              finder.getScanProgressAsync = async () => {
                if (isFirst) turnAway();
                isFirst = false;
                return { ok: false, error: "not ready" };
              };
            },
          });
          const entries = yield* WorkspaceEntries.WorkspaceEntries;
          const vcsProcess = yield* VcsProcess.VcsProcess;
          const run = vcsProcess.run.bind(vcsProcess);
          const answers: Array<string> = [];
          vi.spyOn(vcsProcess, "run").mockImplementation((input) => {
            if (!input.args.includes("grep")) return run(input);
            return run(input).pipe(
              Effect.tap(({ stdout }) =>
                Effect.sync(() => {
                  answers.push(stdout);
                  turnBack();
                }),
              ),
            );
          });
          const { matches } = yield* entries.searchContents({
            cwd,
            query: WORD,
            limit: 50,
            caseSensitive: true,
            wholeWord: false,
            useRegex: false,
          });
          expect(answers).toEqual([expect.stringContaining(`${WORD} key`)]);
          expect(matches).toEqual([]);
        }),
      ),
  );

  it.live.skipIf(!symlinksSupported)(
    "keep a workspace folder from being searched that always leads elsewhere, with one line in the log",
    () =>
      withHome("home", (base) => {
        const warnings: Array<string> = [];
        const logger = Logger.make(({ message }) => warnings.push(String(message)));
        return Effect.gen(function* () {
          const cwd = NodePath.join(base, "src");
          const realpath = NodeFSP.realpath;
          let answers = 0;
          vi.spyOn(NodeFSP, "realpath").mockImplementation((async (file: string) =>
            file === cwd
              ? `${cwd}${answers++ % 2 ? "/b" : ""}`
              : realpath(file)) as typeof NodeFSP.realpath);
          const log = watchFinders({});
          for (let run = 0; run < 3; run += 1) {
            const error = yield* Effect.flip(searchWorkspaceEntries({ cwd, query: "x", limit: 1 }));
            expect(error.message).toContain(cwd);
          }
          expect(log).toEqual({ created: 3, open: 0 });
          expect(warnings.filter((line) => line.includes(cwd))).toEqual([
            `Workspace folder was replaced: ${cwd} leads to ${cwd}/b`,
          ]);
        }).pipe(Effect.provide(Logger.layer([logger])));
      }),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when the workspace link leads to them only while the scan starts",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const { cwd, turnAway, turnBack } = yield* makeTurningLink(base);
          const create = FileFinder.create.bind(FileFinder);
          const spy = vi.spyOn(FileFinder, "create").mockImplementation((options) => {
            turnAway();
            const created = create(options);
            if (created.ok) created.value.waitForScanBlocking(5_000);
            turnBack();
            return created;
          });
          const found = yield* collect(cwd, []);
          expect(spy).toHaveBeenCalled();
          expect(Object.values(found).flat().filter(isInternalName)).toEqual([]);
          expect(found.contents).toContain("example-note.txt");
          expect(found.names).toContain("example-note.txt");
        }),
      ),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when the workspace link leads to them only while Git searches",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const { cwd, turnAway, turnBack } = yield* makeTurningLink(base);
          yield* git(base, ["init", "-q"]);
          letGitAnswer();
          const entries = yield* WorkspaceEntries.WorkspaceEntries;
          const vcsProcess = yield* VcsProcess.VcsProcess;
          const run = vcsProcess.run.bind(vcsProcess);
          const answers: Array<string> = [];
          vi.spyOn(vcsProcess, "run").mockImplementation((input) => {
            if (!input.args.includes("grep")) return run(input);
            return Effect.sync(turnAway).pipe(
              Effect.andThen(run(input)),
              Effect.tap(({ stdout }) =>
                Effect.sync(() => {
                  answers.push(stdout);
                  turnBack();
                }),
              ),
            );
          });
          const { matches } = yield* entries.searchContents({
            cwd,
            query: WORD,
            limit: 50,
            caseSensitive: true,
            wholeWord: false,
            useRegex: false,
          });
          expect(answers).toEqual([expect.stringContaining(`${WORD} note`)]);
          expect(matches.map((match) => match.path)).toContain("example-note.txt");
          expect(matches.map((match) => match.path).filter(isInternalName)).toEqual([]);
          expect(matches.map((match) => match.lineContent)).not.toContain(`${WORD} key`);
        }),
      ),
  );

  it.live.each(["the index", "Git"])(
    "do not use up the time of a content search through %s on a slow disk",
    (source) =>
      withHome("home", (cwd) =>
        Effect.gen(function* () {
          const entries = yield* WorkspaceEntries.WorkspaceEntries;
          const { secretsDir } = yield* ServerConfig.ServerConfig;
          for (let index = 0; index < 300; index += 1) {
            yield* writeTextFile(secretsDir, `${index}.txt`, `${WORD} slow\n${WORD} many\n`);
          }
          yield* writeTextFile(cwd, "src/one.txt", `${WORD} slow\n`);
          yield* writeTextFile(cwd, "src/two.txt", `${WORD} slow\n`);
          for (let index = 0; index < 40; index += 1) {
            yield* writeTextFile(cwd, `many/${index}.txt`, `${WORD} many\n`);
          }

          // Each lookup and each page takes 10 ms of a clock that stands still otherwise.
          let now = 0;
          vi.spyOn(performance, "now").mockImplementation(() => now);
          const realpath = NodeFSP.realpath;
          const lookedUp: Array<string> = [];
          vi.spyOn(NodeFSP, "realpath").mockImplementation(((file: string) => {
            now += 10;
            lookedUp.push(toPosix(file));
            return realpath(file);
          }) as typeof NodeFSP.realpath);
          if (source === "Git") {
            yield* git(cwd, ["init", "-q"]);
            letGitAnswer();
          } else {
            const create = FileFinder.create.bind(FileFinder);
            vi.spyOn(FileFinder, "create").mockImplementation((options) => {
              const created = create(options);
              if (!created.ok) return created;
              const grep = created.value.grepAsync.bind(created.value);
              created.value.grepAsync = (...args) => {
                now += 10;
                return grep(...args);
              };
              return created;
            });
          }
          const find = (query: string, limit: number) =>
            entries.searchContents({
              cwd,
              query: `${WORD} ${query}`,
              limit,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            });

          const slow = yield* find("slow", 2);
          expect(slow.matches.map((match) => match.path).toSorted()).toEqual([
            "src/one.txt",
            "src/two.txt",
          ]);
          expect(slow.truncated).toBe(false);
          const many = yield* find("many", 2);
          expect(many.matches).toHaveLength(2);
          expect(many.truncated).toBe(true);
          const count = (folder: string) => lookedUp.filter((file) => file.includes(folder)).length;
          expect(count("/secrets/")).toBe(0);
          expect(count("/many/")).toBeGreaterThan(0);
          expect(count("/many/")).toBeLessThanOrEqual(3);
        }),
      ),
  );

  it.live.each([
    { name: "once for each file that Git finds", folder: "", ahead: true },
    {
      name: "only in shown matches of Git in a workspace without them",
      folder: "/src",
      ahead: false,
    },
  ])("are told apart $name", ({ folder, ahead }) =>
    withHome("home", (base) =>
      Effect.gen(function* () {
        const cwd = `${base}${folder}`;
        yield* git(base, ["init", "-q"]);
        yield* writeTextFile(cwd, "0/one-line.txt", `${WORD} line\n`);
        yield* writeTextFile(cwd, "1/many-lines.txt", `${WORD} line\n`.repeat(50));
        yield* writeTextFile(cwd, "2/not-shown.txt", `${WORD} line\n`.repeat(50));
        letGitAnswer();
        const entries = yield* WorkspaceEntries.WorkspaceEntries;
        const relative = vi.spyOn(yield* Path.Path, "relative");
        const found = yield* entries.searchContents({
          cwd,
          query: `${WORD} line`,
          limit: 1,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });
        expect(found).toMatchObject({ matches: [{ path: "0/one-line.txt" }], truncated: true });
        const count = (file: string) =>
          relative.mock.calls.filter(([, to]) => to.endsWith(file)).length;
        // Each shown match is looked up.
        expect(count("one-line.txt")).toBeGreaterThan(0);
        expect(count("many-lines.txt")).toBe(count("one-line.txt"));
        expect(count("not-shown.txt") > 0).toBe(ahead);
      }),
    ),
  );

  it.live("are left out when the state folder comes after the index", () =>
    withHome("home", (cwd) =>
      Effect.gen(function* () {
        const entries = yield* WorkspaceEntries.WorkspaceEntries;
        const fileSystem = yield* FileSystem.FileSystem;
        const { baseDir } = yield* ServerConfig.ServerConfig;
        yield* fileSystem.rename(baseDir, `${cwd}/before`);
        const before = yield* collect(cwd, []);
        expect(before.list).toContain("before/userdata/secrets/example-key.bin");

        yield* fileSystem.rename(`${cwd}/before`, baseDir);
        yield* entries.refresh(cwd);
        const after = yield* collect(cwd, ["home/userdata"]);
        expect(Object.values(after).flat().filter(isInternalName)).toEqual([]);
        expect(after.list).toContain("home/userdata/example-note.txt");
      }),
    ),
  );

  it.live("are left out of matches in a nested worktree", () =>
    withHome("home", (cwd) =>
      Effect.gen(function* () {
        yield* git(cwd, ["init", "-q"]);
        yield* writeTextFile(cwd, ".gitignore", "nested/\nhome/\n");
        yield* git(cwd, ["add", ".gitignore"]);
        yield* git(cwd, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"]);
        yield* git(cwd, ["worktree", "add", "-q", "nested/one"]);
        const fileSystem = yield* FileSystem.FileSystem;
        const { secretsDir } = yield* ServerConfig.ServerConfig;
        yield* writeTextFile(cwd, "nested/one/notes/plain.txt", "text");
        yield* fileSystem.symlink(secretsDir, `${cwd}/nested/one/linked`);
        const find = (query: string) => searchWorkspaceEntries({ cwd, query, limit: 10 });
        expect((yield* find("notes/plain.txt")).entries).toEqual([
          { path: "nested/one/notes/plain.txt", kind: "file" },
        ]);
        expect((yield* find("linked/example-key.bin")).entries).toEqual([]);
      }),
    ),
  );

  it.live("are left out behind a link that is newer than the scan", () =>
    withHome("home", (base) =>
      Effect.gen(function* () {
        const entries = yield* WorkspaceEntries.WorkspaceEntries;
        const fileSystem = yield* FileSystem.FileSystem;
        const { secretsDir } = yield* ServerConfig.ServerConfig;
        const cwd = `${base}/src`;
        const create = FileFinder.create.bind(FileFinder);
        vi.spyOn(FileFinder, "create").mockImplementation((options) => {
          const created = create(options);
          if (!created.ok) return created;
          const grep = created.value.grepAsync.bind(created.value);
          // As fff's watcher does for a link made later: a hit under the link's own name.
          created.value.grepAsync = async (...args) => {
            const result = await grep(...args);
            if (!result.ok) return result;
            const items = result.value.items.flatMap((item) => [
              { ...item, relativePath: "late-link", lineContent: `${WORD} key` },
              item,
            ]);
            return { ok: true, value: { ...result.value, items } };
          };
          return created;
        });
        yield* fileSystem.symlink(`${secretsDir}/example-key.bin`, `${cwd}/late-link`);
        const { matches } = yield* entries.searchContents({
          cwd,
          query: WORD,
          limit: 50,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });
        expect(matches.map((match) => match.path)).toEqual(["example-note.txt"]);
      }),
    ),
  );

  /** The real path lookups of a content search with hits in 40 files. */
  const lookups = Effect.fn("lookups")(function* (cwd: string) {
    const entries = yield* WorkspaceEntries.WorkspaceEntries;
    for (let index = 0; index < 40; index += 1) {
      yield* writeTextFile(cwd, `many/file-${index}.txt`, `${WORD} note\n`);
    }
    const realpath = vi.spyOn(NodeFSP, "realpath");
    realpath.mockClear();
    const { matches } = yield* entries.searchContents({
      cwd,
      query: WORD,
      limit: 100,
      caseSensitive: true,
      wholeWord: false,
      useRegex: false,
    });
    expect(matches.length).toBeGreaterThan(40);
    return realpath.mock.calls.filter(([file]) => toPosix(String(file)).includes("/many/")).length;
  });

  /** Keeps the content index from being ready, as Git answers until then. */
  const letGitAnswer = () => {
    const create = FileFinder.create.bind(FileFinder);
    vi.spyOn(FileFinder, "create").mockImplementation((options) => {
      const created = create(options);
      if (created.ok) {
        created.value.getScanProgressAsync = async () => ({ ok: false, error: "not ready" });
      }
      return created;
    });
  };

  it.live("cost an indexed content search one lookup per file", () =>
    withHome("home", (base) =>
      Effect.gen(function* () {
        yield* writeTextFile(base, "src/many/file-0.txt", "text");
        yield* writeTextFile(base, "src/many/two-lines.txt", `${WORD}\n${WORD}\n`);
        expect(yield* lookups(`${base}/src`)).toBe(41);
      }),
    ),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when an indexed folder or file becomes a link",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const entries = yield* WorkspaceEntries.WorkspaceEntries;
          const fileSystem = yield* FileSystem.FileSystem;
          const { secretsDir } = yield* ServerConfig.ServerConfig;
          const cwd = `${base}/src`;
          yield* writeTextFile(secretsDir, "example-key.txt", WORD);
          yield* writeTextFile(cwd, "folder/example-key.txt", WORD);
          yield* writeTextFile(cwd, "file", WORD);
          const find = entries
            .searchContents({
              cwd,
              query: WORD,
              limit: 50,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            })
            .pipe(Effect.map(({ matches }) => matches.map((match) => match.path)));
          expect(yield* find).toHaveLength(3);

          yield* fileSystem.rename(`${cwd}/folder`, `${base}/moved`);
          yield* fileSystem.symlink(secretsDir, `${cwd}/folder`);
          yield* fileSystem.remove(`${cwd}/file`);
          yield* fileSystem.symlink(`${secretsDir}/example-key.bin`, `${cwd}/file`);
          expect(yield* find).toEqual(["example-note.txt"]);
        }),
      ),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out of a Git content search when a tracked folder or file becomes a link",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          letGitAnswer();
          const entries = yield* WorkspaceEntries.WorkspaceEntries;
          const fileSystem = yield* FileSystem.FileSystem;
          const { secretsDir } = yield* ServerConfig.ServerConfig;
          const cwd = `${base}/src`;
          yield* writeTextFile(secretsDir, "example-key.txt", WORD);
          yield* writeTextFile(cwd, "folder/example-key.txt", WORD);
          yield* writeTextFile(cwd, "file.txt", WORD);
          yield* git(cwd, ["init", "-q"]);
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"]);
          const find = entries
            .searchContents({
              cwd,
              query: WORD,
              limit: 50,
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
            })
            .pipe(Effect.map(({ matches }) => matches.map((match) => match.path)));
          const ordinary = (yield* find).filter((file) => file.startsWith("example-note"));
          expect(yield* find).toEqual(
            expect.arrayContaining([...ordinary, "file.txt", "folder/example-key.txt"]),
          );

          yield* fileSystem.rename(`${cwd}/folder`, `${base}/moved`);
          yield* fileSystem.symlink(secretsDir, `${cwd}/folder`);
          yield* fileSystem.remove(`${cwd}/file.txt`);
          yield* fileSystem.symlink(`${secretsDir}/example-key.txt`, `${cwd}/file.txt`);
          expect(ordinary).toContain("example-note.txt");
          expect(yield* find).toEqual(ordinary);
        }),
      ),
  );

  /** A Git content search where `change` happens once Git has its lines, before it answers. */
  const searchDuring = Effect.fn("searchDuring")(function* (
    cwd: string,
    change: Effect.Effect<void, PlatformError.PlatformError>,
  ) {
    letGitAnswer();
    const entries = yield* WorkspaceEntries.WorkspaceEntries;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const answers: Array<string> = [];
    const run = vcsProcess.run.bind(vcsProcess);
    vi.spyOn(vcsProcess, "run").mockImplementation((input) => {
      const answer = run(input);
      if (!input.args.includes("grep")) return answer;
      return answer.pipe(
        Effect.tap(({ stdout }) => {
          answers.push(stdout);
          return Effect.orDie(change);
        }),
      );
    });
    const { matches } = yield* entries.searchContents({
      cwd,
      query: WORD,
      limit: 50,
      caseSensitive: true,
      wholeWord: false,
      useRegex: false,
    });
    return { answers, matches };
  });
  const line = `${WORD} behind the link`;

  it.live.skipIf(!symlinksSupported)(
    "are left out when a folder becomes a link during a Git content search",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const { secretsDir } = yield* ServerConfig.ServerConfig;
          const cwd = `${base}/src`;
          yield* writeTextFile(secretsDir, "example-key.txt", line);
          yield* writeTextFile(cwd, "folder/example-key.txt", line);
          yield* git(cwd, ["init", "-q"]);
          const { answers, matches } = yield* searchDuring(
            cwd,
            fileSystem
              .rename(`${cwd}/folder`, `${base}/moved`)
              .pipe(Effect.andThen(fileSystem.symlink(secretsDir, `${cwd}/folder`))),
          );
          expect(answers).toEqual([expect.stringContaining(line)]);
          expect(matches.map((match) => match.path)).toContain("example-note.txt");
          expect(matches.map((match) => match.lineContent)).not.toContain(line);
        }),
      ),
  );

  it.live.skipIf(!symlinksSupported)(
    "are left out when the workspace link is set elsewhere during a Git content search",
    () =>
      withHome("home", (base) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const { secretsDir, stateDir } = yield* ServerConfig.ServerConfig;
          const cwd = `${base}/workspace`;
          yield* writeTextFile(secretsDir, "example-key.txt", line);
          yield* git(stateDir, ["init", "-q"]);
          yield* fileSystem.symlink(stateDir, cwd);
          const { answers, matches } = yield* searchDuring(
            cwd,
            fileSystem.remove(cwd).pipe(Effect.andThen(fileSystem.symlink(`${base}/src`, cwd))),
          );
          expect(answers).toEqual([expect.stringContaining(line)]);
          expect(matches.map((match) => match.path)).toEqual(["example-note.txt"]);
        }),
      ),
  );
});
