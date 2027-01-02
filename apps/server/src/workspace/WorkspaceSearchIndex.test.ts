// @effect-diagnostics nodeBuiltinImport:off - a stubbed library call removes the folder.
import * as NodeFS from "node:fs";
import {
  FileFinder,
  type FileItem,
  type GrepCursor,
  type GrepOptions,
  type GrepResult,
  type Result,
  type ScanProgress,
  type WatchEvent,
} from "@ff-labs/fff-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, expect, it } from "@effect/vitest";
import * as HostProcess from "@lecturn/shared/HostProcess";
import { PROJECT_FAVICON_EXTENSIONS, isProjectFaviconPath } from "@lecturn/shared/projectFavicon";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceSearchIndex from "./WorkspaceSearchIndex.ts";

const testLayer = Layer.mergeAll(
  VcsProcess.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-search-index-test-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

afterEach(() => {
  vi.restoreAllMocks();
});

/** An index takes the real path of its folder, and the temporary folder can lie behind a link. */
const makeRealTempFolder = Effect.fn(function* (prefix: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped({ prefix }));
});

function fileItem(relativePath: string): FileItem {
  return {
    relativePath,
    fileName: relativePath.slice(relativePath.lastIndexOf("/") + 1),
    size: 1,
    modified: 0,
    accessFrecencyScore: 0,
    modificationFrecencyScore: 0,
    totalFrecencyScore: 0,
    gitStatus: "clean",
  };
}

it.live("image searches match the image subset of a file search without fetching every file", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const writeFiles = Effect.fn(function* (root: string, relativePaths: ReadonlyArray<string>) {
      for (const relativePath of relativePaths) {
        yield* fileSystem.makeDirectory(path.dirname(path.join(root, relativePath)), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(path.join(root, relativePath), "");
        yield* fileSystem.utimes(path.join(root, relativePath), 0, 0);
      }
    });

    const cwd = yield* makeRealTempFolder("lecturn-image-search-");
    yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fileSystem.writeFileString(path.join(cwd, ".git/info/exclude"), "hidden/\n");
    yield* writeFiles(cwd, [
      ...Array.from({ length: 220 }, (_, index) => `assets/source-${index}.ts`),
      ...PROJECT_FAVICON_EXTENSIONS.flatMap((extension) => [
        `assets/logo${extension}`,
        `other/logo${extension.toUpperCase()}`,
      ]),
      "assets/logo.ts",
      "assets/logotype.png",
      "assetss/logotype.png",
      "assets/images/logo.PNG",
      "assets/foo{bar}.png",
      "assets/[id].png",
      "hidden/logo.png",
    ]);

    const fileSearch = vi.spyOn(FileFinder.prototype, "fileSearchAsync");
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    yield* searchIndex.search("", 200, undefined, true);
    const nativeResult = yield* Effect.promise(
      (): ReturnType<FileFinder["fileSearchAsync"]> => fileSearch.mock.results[0]?.value,
    );
    if (!nativeResult.ok) return yield* Effect.die(nativeResult.error);
    expect(nativeResult.value.items.length).toBeLessThanOrEqual(201);

    // The image glob must not change fff's parse of fuzzy paths, globs, negations or locations.
    for (const query of [
      "",
      "logo",
      "lgo",
      "*.png",
      "!*.png",
      "assets/**",
      "!assets/",
      "assets*/",
      "/assets",
      "assets/",
      "logo:12",
      "/assets/logotype.png",
      "assets/images/",
      "logo *.svg !other",
      "foo{bar}.png",
      "[id].png",
      "*.{png,svg}",
      "hidden/",
    ]) {
      const ordinary = yield* searchIndex.search(query, 1000, "file");
      const expected = ordinary.entries.filter((entry) => isProjectFaviconPath(entry.path));
      for (const limit of [1, 200]) {
        const images = yield* searchIndex.search(query, limit, "directory", true);
        expect(images, `query=${query} limit=${limit}`).toEqual({
          entries: expected.slice(0, limit),
          truncated: expected.length > limit,
        });
      }
    }

    // Past 15,000 matches fff drops its filename fallback, which the image glob would otherwise
    // reorder: "x/logo/logo.png" must keep its place relative to "a/xxlogo.png".
    const largeCwd = yield* makeRealTempFolder("lecturn-image-rank-");
    yield* writeFiles(largeCwd, [
      ...Array.from({ length: 14_998 }, (_, index) => `b/logo-${index}.png`),
      "x/logo/source.ts",
      "a/xxlogo.png",
      "x/logo/logo.png",
    ]);
    const largeIndex = yield* WorkspaceSearchIndex.make(largeCwd);
    const pairPaths = ["a/xxlogo.png", "x/logo/logo.png"];
    const ordinary = yield* largeIndex.search("logo", 20_000, "file");
    const images = yield* largeIndex.search("logo", 20_000, "file", true);
    expect(images.entries).toHaveLength(15_000);
    expect(images.entries.filter((entry) => pairPaths.includes(entry.path))).toEqual(
      ordinary.entries.filter((entry) => pairPaths.includes(entry.path)),
    );
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

// Our patch of the library reads its C structs itself, so a wrong layout shows only in real results.
it.live("reads each field of the search library's results", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* makeRealTempFolder("lecturn-search-fields-");
    const lines = ["before", "function needle() {} // größe needle", "after"];
    yield* fileSystem.makeDirectory(path.join(cwd, "src"));
    yield* fileSystem.writeFileString(path.join(cwd, "src", "größe.ts"), lines.join("\n"));
    yield* fileSystem.utimes(path.join(cwd, "src", "größe.ts"), 1_700_000_000, 1_700_000_000);
    const size = Buffer.byteLength(lines.join("\n"));

    const created = FileFinder.create({ basePath: cwd, aiMode: false });
    if (!created.ok) return yield* Effect.die(created.error);
    const finder = yield* Effect.acquireRelease(Effect.succeed(created.value), (finder) =>
      Effect.sync(() => finder.destroy()),
    );
    const ask = Effect.fn(function* <A>(answer: () => Promise<Result<A>>) {
      const result = yield* Effect.promise(answer);
      return result.ok ? result.value : yield* Effect.die(result.error);
    });
    expect(yield* ask(() => finder.waitForIndexReady(15_000))).toBe(true);
    const file = {
      relativePath: "src/größe.ts",
      fileName: "größe.ts",
      size,
      modified: 1_700_000_000,
    };

    const names = yield* ask(() => finder.fileSearchAsync("größe.ts"));
    expect(names).toMatchObject({ items: [file], totalMatched: 1, totalFiles: 1 });
    expect(names.scores).toEqual([
      expect.objectContaining({ exactMatch: true, matchType: expect.stringMatching(/^exact/) }),
    ]);
    const mixed = yield* ask(() => finder.mixedSearchAsync(""));
    expect(mixed.items.toSorted((a, b) => a.type.localeCompare(b.type))).toMatchObject([
      { type: "directory", item: { relativePath: "src/", dirName: "src/" } },
      { type: "file", item: file },
    ]);
    const folders = yield* ask(() => finder.directorySearchAsync("src"));
    expect(folders).toMatchObject({ items: [{ relativePath: "src/", dirName: "src/" }] });

    const contents = yield* ask(() =>
      finder.grepAsync("needle", { beforeContext: 1, afterContext: 1, classifyDefinitions: true }),
    );
    expect(contents).toMatchObject({
      items: [
        {
          ...file,
          lineNumber: 2,
          lineContent: lines[1],
          // Counted in bytes, as the two letters before the second match take two each.
          matchRanges: [
            [9, 15],
            [32, 38],
          ],
          contextBefore: ["before"],
          contextAfter: ["after"],
          isBinary: false,
          isDefinition: true,
        },
      ],
      totalMatched: 1,
      totalFilesSearched: 1,
    });
    const fuzzy = yield* ask(() => finder.grepAsync("nedle", { mode: "fuzzy" }));
    expect(fuzzy.items).toMatchObject([{ lineNumber: 2, isBinary: false }]);
    expect(fuzzy.items[0]?.fuzzyScore).toBeGreaterThan(0);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

/** Changes the scan progress that the first finder reports. */
const changeScanProgress = (
  change: (progress: Result<ScanProgress>, finder: FileFinder) => Promise<Result<ScanProgress>>,
) => {
  const finders = { destroyed: 0, reads: 0 };
  let readsAfterScan = 0;
  const createFinder = FileFinder.create.bind(FileFinder);
  vi.spyOn(FileFinder, "create").mockImplementationOnce((options) => {
    const created = createFinder(options);
    if (!created.ok) return created;
    const finder = created.value;
    // fff's isScanning waits on the picker lock on the JS thread.
    finder.isScanning = () => {
      throw new Error("isScanning must not run on the JS thread");
    };
    const getScanProgress = finder.getScanProgressAsync.bind(finder);
    finder.getScanProgressAsync = async () => {
      finders.reads += 1;
      const progress = await change(await getScanProgress(), finder);
      if (progress.ok && !progress.value.isScanning) readsAfterScan += 1;
      if (readsAfterScan > 10) throw new Error("the scan is over, but the wait goes on");
      return progress;
    };
    const destroy = finder.destroy.bind(finder);
    finder.destroy = () => {
      finders.destroyed += 1;
      destroy();
    };
    return created;
  });
  return finders;
};

const withProgress = (progress: Result<ScanProgress>, change: Partial<ScanProgress>) =>
  progress.ok ? { ok: true as const, value: { ...progress.value, ...change } } : progress;

const makeNeedleFolder = Effect.fn(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* makeRealTempFolder("lecturn-search-scan-");
  yield* fileSystem.writeFileString(path.join(cwd, "needle.ts"), "");
  return cwd;
});

const findNeedle = Effect.fn(function* (
  searchIndex: WorkspaceSearchIndex.WorkspaceSearchIndex["Service"],
) {
  const names = yield* searchIndex.search("needle", 10);
  return { paths: names.entries.map((entry) => entry.path), truncated: names.truncated };
});

it.live("finds file names once the scan is over, before the library's later work is", () =>
  Effect.gen(function* () {
    const cwd = yield* makeNeedleFolder();
    changeScanProgress(async (progress) => withProgress(progress, { isWarmupComplete: false }));
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    yield* searchIndex.refresh();
    expect(yield* findNeedle(searchIndex)).toEqual({ paths: ["needle.ts"], truncated: false });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("lists better matches first in the first answer of a new index", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* makeRealTempFolder("lecturn-search-first-");
    const files = [
      "needle.ts",
      "needleNotes.md",
      "src/needle.test.ts",
      "src/knitNeedles.ts",
      "docs/new-edge-log.md",
    ];
    for (const file of ["other.ts", ...files.toReversed()]) {
      yield* fileSystem.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
      yield* fileSystem.writeFileString(path.join(cwd, file), "");
    }
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    expect(yield* findNeedle(searchIndex)).toEqual({ paths: files, truncated: false });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("answers as incomplete when the first scan outlasts the wait", () =>
  Effect.gen(function* () {
    const cwd = yield* makeNeedleFolder();
    const now = performance.now.bind(performance);
    let skipped = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now() + skipped);
    let isScanning = true;
    changeScanProgress(async (progress, finder) => {
      finder.waitForScanBlocking(5_000);
      skipped = 15_000;
      return withProgress(progress, { isScanning });
    });
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    expect(yield* findNeedle(searchIndex)).toEqual({ paths: ["needle.ts"], truncated: true });
    isScanning = false;
    expect(yield* findNeedle(searchIndex)).toEqual({ paths: ["needle.ts"], truncated: false });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("stops asking about the scan when the index is closed", () =>
  Effect.gen(function* () {
    const cwd = yield* makeNeedleFolder();
    const asked = yield* Deferred.make<void>();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
    const finders = changeScanProgress(async (progress) => {
      Deferred.doneUnsafe(asked, Effect.void);
      return withProgress(progress, { isScanning: true });
    });
    const opening = yield* Effect.forkChild(Effect.scoped(WorkspaceSearchIndex.make(cwd)));
    yield* Deferred.await(asked);
    yield* Fiber.interrupt(opening);
    const reads = finders.reads;
    yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1_000));
    expect({ ...finders, reads: finders.reads - reads }).toEqual({ destroyed: 1, reads: 0 });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live.each([
  { when: "fails", fail: async () => ({ ok: false as const, error: "scan failed" }) },
  { when: "rejects", fail: () => Promise.reject(new Error("scan failed")) },
])("gives up the index when asking about the scan $when", ({ fail }) =>
  Effect.gen(function* () {
    const cwd = yield* makeNeedleFolder();
    let first = true;
    const finders = changeScanProgress(async (progress) => {
      if (!first) return fail();
      first = false;
      return withProgress(progress, { isScanning: true });
    });
    const error = yield* Effect.flip(Effect.scoped(WorkspaceSearchIndex.make(cwd)));
    expect(error._tag).toBe("WorkspaceSearchIndexCreateFailed");
    expect(finders).toEqual({ destroyed: 1, reads: 2 });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("ends the wait when the folder disappears during the scan", () =>
  Effect.gen(function* () {
    const cwd = yield* makeNeedleFolder();
    let first = true;
    changeScanProgress(async (progress, finder) => {
      if (!first) return progress;
      first = false;
      finder.waitForScanBlocking(5_000);
      NodeFS.rmSync(cwd, { recursive: true });
      await finder.scanFilesAsync();
      return withProgress(progress, { isScanning: true });
    });
    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    expect(yield* findNeedle(searchIndex)).toEqual({ paths: [], truncated: false });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("fetches past a first page of Git-ignored results", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeRealTempFolder("lecturn-search-ignored-");
      const vcsProcess = yield* VcsProcess.VcsProcess;
      yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fs.writeFileString(path.join(cwd, ".git", "info", "exclude"), "hidden/\n");
      yield* fs.makeDirectory(path.join(cwd, "hidden"));
      yield* fs.writeFileString(path.join(cwd, "hidden", "a.ts"), "");

      const items = [
        fileItem("hidden/a.ts"),
        fileItem("hidden/b.ts"),
        fileItem("hidden/c.ts"),
        fileItem("src/a.ts"),
      ];
      const fileSearch = vi.fn(async (_query: string, options?: { pageSize?: number }) => ({
        ok: true as const,
        value: {
          items: items.slice(0, options?.pageSize),
          scores: [],
          totalMatched: items.length,
          totalFiles: items.length,
        },
      }));
      const finder = {
        destroy: vi.fn(),
        getScanProgressAsync: async () => ({
          ok: true as const,
          value: { isScanning: false },
        }),
        watchAsync: async () => ({ ok: true as const, value: () => undefined }),
        fileSearchAsync: fileSearch,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
      const result = yield* searchIndex.search("a", 1, "file", false);

      expect(result).toEqual({ entries: [{ kind: "file", path: "src/a.ts" }], truncated: false });
    }),
  ).pipe(Effect.provide(testLayer)),
);

// A backslash is a file name character on Linux and macOS, so only Windows may treat it as a separator.
it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "keeps a backslash in a POSIX folder name as part of the search result path",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const items = [fileItem("dir\\one/report.txt")];
        const finder = {
          destroy: vi.fn(),
          getScanProgressAsync: async () => ({
            ok: true as const,
            value: { isScanning: false },
          }),
          watchAsync: async () => ({ ok: true as const, value: () => undefined }),
          fileSearchAsync: vi.fn(async () => ({
            ok: true as const,
            value: { items, scores: [], totalMatched: 1, totalFiles: 1 },
          })),
        } as unknown as FileFinder;
        vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

        const searchIndex = yield* WorkspaceSearchIndex.make("/workspace/project");
        const result = yield* searchIndex.search("report", 50, "file");

        expect(result.entries).toEqual([{ kind: "file", path: "dir\\one/report.txt" }]);
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.effect("continues whole-word searches after a filtered grep page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const nextCursor = {
        __brand: "GrepCursor",
        _offset: 1,
      } as GrepCursor;
      const grepResult = (
        lineContent: string,
        matchRanges: Array<[number, number]>,
        cursor: GrepCursor | null,
      ): GrepResult => ({
        items: [
          {
            relativePath: "src/words.ts",
            fileName: "words.ts",
            gitStatus: "unmodified",
            size: lineContent.length,
            modified: 0,
            isBinary: false,
            totalFrecencyScore: 0,
            accessFrecencyScore: 0,
            modificationFrecencyScore: 0,
            lineNumber: 1,
            col: 0,
            byteOffset: 0,
            lineContent,
            matchRanges,
          },
        ],
        totalMatched: 1,
        totalFilesSearched: 1,
        totalFiles: 1,
        filteredFileCount: 1,
        nextCursor: cursor,
      });
      const grep = vi.fn(async (_query: string, options?: GrepOptions) =>
        options?.cursor
          ? { ok: true as const, value: grepResult("needle", [[0, 6]], null) }
          : {
              ok: true as const,
              value: grepResult("needleSuffix", [[0, 6]], nextCursor),
            },
      );
      const finder = {
        destroy: vi.fn(),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        getScanProgressAsync: async () => ({
          ok: true as const,
          value: { isScanning: false },
        }),
        watchAsync: async () => ({ ok: true as const, value: () => undefined }),
        grepAsync: grep,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const cwd = yield* makeRealTempFolder("lecturn-search-pages-");
      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const result = yield* searchIndex.searchContents({
        query: "needle",
        limit: 1,
        caseSensitive: true,
        wholeWord: true,
        useRegex: false,
      });

      expect(result).toEqual({
        matches: [
          {
            path: "src/words.ts",
            lineNumber: 1,
            lineContent: "needle",
            matchRanges: [{ start: 0, end: 6 }],
          },
        ],
        truncated: false,
      });
      expect(grep).toHaveBeenCalledTimes(2);
      expect(grep.mock.calls[0]?.[0]).toBe(String.raw`(?-u)\bneedle\b`);
      expect(grep.mock.calls[0]?.[1]?.mode).toBe("regex");
      expect(grep.mock.calls[1]?.[1]?.cursor).toBe(nextCursor);
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.live("answers content searches with git grep while a slow content index builds", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const repoRoot = yield* makeRealTempFolder("lecturn-content-warmup-");
    yield* vcsProcess.run({
      operation: "test.gitInit",
      command: "git",
      args: ["init"],
      cwd: repoRoot,
    });
    // User git config must not change git grep's records or make it refuse --untracked.
    for (const setting of ["grep.column", "grep.fullName", "submodule.recurse"]) {
      yield* vcsProcess.run({
        operation: "test.gitConfig",
        command: "git",
        args: ["config", setting, "true"],
        cwd: repoRoot,
      });
    }
    const cwd = path.join(repoRoot, "project");
    yield* fileSystem.makeDirectory(cwd);
    yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), "ignored.txt\n");
    yield* fileSystem.makeDirectory(path.join(cwd, "src"));
    yield* fileSystem.writeFileString(
      path.join(cwd, "src/a.ts"),
      "const Needle = 1;\r\nneedles(a.b);\nnone\n",
    );
    yield* fileSystem.writeFileString(path.join(cwd, "ignored.txt"), "needle\n");
    // fff leaves out what `.ignore` excludes, so git results must leave it out too.
    yield* fileSystem.writeFileString(path.join(cwd, ".ignore"), "out/\n");
    yield* fileSystem.makeDirectory(path.join(cwd, "out/deep"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(cwd, "out/deep/g.txt"), "needle\n");

    let isWarmupComplete = false;
    const grep = vi.fn(async () => ({
      ok: true as const,
      value: {
        items: [],
        totalMatched: 0,
        totalFilesSearched: 0,
        totalFiles: 0,
        filteredFileCount: 0,
        nextCursor: null,
      } satisfies GrepResult,
    }));
    const finder = {
      destroy: vi.fn(),
      waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: false })),
      getScanProgressAsync: async () => ({
        ok: true as const,
        value: { isScanning: false, isWarmupComplete },
      }),
      watchAsync: async () => ({ ok: true as const, value: () => undefined }),
      grepAsync: grep,
    } as unknown as FileFinder;
    const noPcreFinder = {
      ...finder,
      waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
    } as unknown as FileFinder;
    vi.spyOn(FileFinder, "create")
      .mockReturnValueOnce({ ok: true, value: finder })
      .mockReturnValueOnce({ ok: true, value: noPcreFinder })
      .mockReturnValueOnce({ ok: true, value: noPcreFinder })
      .mockReturnValueOnce({ ok: true, value: noPcreFinder });

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (input: Partial<Parameters<typeof searchIndex.searchContents>[0]>) =>
      searchIndex.searchContents({
        query: "needle",
        limit: 10,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
        ...input,
      });

    expect(yield* search({})).toEqual({
      matches: [
        {
          path: "src/a.ts",
          lineNumber: 1,
          lineContent: "const Needle = 1;",
          matchRanges: [{ start: 6, end: 12 }],
        },
        {
          path: "src/a.ts",
          lineNumber: 2,
          lineContent: "needles(a.b);",
          matchRanges: [{ start: 0, end: 6 }],
        },
      ],
      truncated: false,
    });
    expect((yield* search({ caseSensitive: true, wholeWord: true })).matches).toEqual([]);
    expect((yield* search({ query: "a.b" })).matches.map((match) => match.matchRanges)).toEqual([
      [{ start: 8, end: 11 }],
    ]);
    expect(
      (yield* search({ query: "ne+dles?", useRegex: true })).matches.map(
        (match) => match.matchRanges,
      ),
    ).toEqual([[{ start: 6, end: 12 }], [{ start: 0, end: 7 }]]);
    expect(
      (yield* search({ query: "[a-z]e", useRegex: true })).matches.map(
        (match) => match.matchRanges,
      ),
    ).toEqual([
      [{ start: 4, end: 6 }],
      [
        { start: 6, end: 8 },
        { start: 10, end: 12 },
      ],
      [
        { start: 0, end: 2 },
        { start: 4, end: 6 },
      ],
      [{ start: 2, end: 4 }],
    ]);
    const invalid = yield* search({ query: "a.b(", useRegex: true });
    expect(invalid.matches).toEqual([]);
    expect(invalid.regexFallbackError).toBeDefined();
    expect(yield* search({ limit: 1 })).toMatchObject({ truncated: true });
    expect(grep).not.toHaveBeenCalled();

    // When git cannot give regex results or their ranges, fff answers once ready instead.
    const failingGitIndex = (
      failingArgument: string,
      stderr: string,
      output: { readonly exitCode: number; readonly stdout: string } = {
        exitCode: 128,
        stdout: "",
      },
    ) =>
      WorkspaceSearchIndex.make(cwd, "content").pipe(
        Effect.provideService(
          VcsProcess.VcsProcess,
          VcsProcess.VcsProcess.of({
            run: (input) =>
              input.args.includes(failingArgument)
                ? Effect.succeed({
                    exitCode: ChildProcessSpawner.ExitCode(output.exitCode),
                    stdout: output.stdout,
                    stderr,
                    stdoutTruncated: output.exitCode === 0,
                    stderrTruncated: false,
                  })
                : vcsProcess.run(input),
          }),
        ),
      );
    const regexInput = {
      query: "ne+dles?",
      limit: 10,
      caseSensitive: false,
      wholeWord: true,
      useRegex: true,
    };
    const noPcreIndex = yield* failingGitIndex(
      "-P",
      "fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE\n",
    );
    expect((yield* noPcreIndex.searchContents(regexInput)).regexFallbackError).toBeUndefined();
    expect(grep).toHaveBeenCalledTimes(1);
    const noRangesIndex = yield* failingGitIndex("-o", "fatal: unexpected failure\n");
    yield* noRangesIndex.searchContents(regexInput);
    expect(grep).toHaveBeenCalledTimes(2);
    // Ranges output cut off after line 1: line 2 is left out and the result says so.
    const cutRangesIndex = yield* failingGitIndex("-o", "", {
      exitCode: 0,
      stdout: "src/a.ts\u00001\u00007\u0000Needle\nsrc/a.ts\u00002",
    });
    expect(yield* cutRangesIndex.searchContents(regexInput)).toEqual({
      matches: [
        {
          path: "src/a.ts",
          lineNumber: 1,
          lineContent: "const Needle = 1;",
          matchRanges: [{ start: 6, end: 12 }],
        },
      ],
      truncated: true,
    });

    isWarmupComplete = true;
    yield* search({});
    expect(grep).toHaveBeenCalledTimes(3);
    expect(finder.destroy).not.toHaveBeenCalled();
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

function fakeSymlinkFinder(
  directories: ReadonlyArray<string>,
  options: {
    readonly indexed?: ReadonlyArray<{
      readonly path: string;
      readonly kind: "file" | "directory";
    }>;
    readonly watchFailures?: number;
  } = {},
) {
  const watchers: Array<(events: ReadonlyArray<WatchEvent>) => void> = [];
  let watchFailures = options.watchFailures ?? 0;
  // fff's pageIndex is an offset into the results, not a page number.
  const directorySearch = vi.fn(
    async (_query: string, searchOptions?: { pageIndex?: number; pageSize?: number }) => {
      const offset = searchOptions?.pageIndex ?? 0;
      const items = directories.slice(offset, offset + (searchOptions?.pageSize ?? 100));
      return {
        ok: true as const,
        value: {
          items: items.map((relativePath) => ({ relativePath })),
          totalMatched: directories.length,
        },
      };
    },
  );
  const indexedItems = (options.indexed ?? []).map((entry) => ({
    type: entry.kind,
    item: { relativePath: entry.path, fileName: entry.path.split("/").at(-1) },
  }));
  const finder = {
    destroy: vi.fn(),
    // fff's isScanning waits on the picker lock on the JS thread.
    isScanning: () => {
      throw new Error("isScanning must not run on the JS thread");
    },
    getScanProgressAsync: async () => ({
      ok: true as const,
      value: { isScanning: false },
    }),
    // fff's watch waits on the picker lock on the JS thread.
    watch: () => {
      throw new Error("watch must not run on the JS thread");
    },
    watchAsync: async (callback: (events: ReadonlyArray<WatchEvent>) => void) => {
      if (watchFailures > 0) {
        watchFailures -= 1;
        return { ok: false as const, error: "File system watcher is not ready" };
      }
      watchers.push(callback);
      return { ok: true as const, value: () => undefined };
    },
    directorySearchAsync: directorySearch,
    fileSearchAsync: async () => {
      const items = indexedItems.flatMap((entry) => (entry.type === "file" ? [entry.item] : []));
      return { ok: true as const, value: { items, scores: [], totalMatched: items.length } };
    },
    mixedSearchAsync: async () => ({
      ok: true as const,
      value: { items: indexedItems, totalMatched: indexedItems.length },
    }),
  } as unknown as FileFinder;
  vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });
  return {
    directorySearch,
    notifyWatchers: (events: ReadonlyArray<WatchEvent>) =>
      watchers.forEach((watcher) => watcher(events)),
  };
}

const listedPaths = (searchIndex: WorkspaceSearchIndex.WorkspaceSearchIndex["Service"]) =>
  searchIndex.list().pipe(Effect.map((result) => result.entries.map((entry) => entry.path)));

it.effect("reads symlinks again after the watcher reports a change", () =>
  Effect.scoped(
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeRealTempFolder("lecturn-symlink-watch-");
      const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "lecturn-outside-" });
      yield* fileSystem.writeFileString(path.join(cwd, "a.ts"), "");
      yield* fileSystem.symlink("a.ts", path.join(cwd, "old-link.ts"));
      const { directorySearch, notifyWatchers } = fakeSymlinkFinder([]);

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
      const concurrent = yield* Effect.all(
        Array.from({ length: 8 }, () => listedPaths(searchIndex)),
        { concurrency: "unbounded" },
      );
      yield* fileSystem.remove(path.join(cwd, "old-link.ts"));
      yield* fileSystem.symlink("a.ts", path.join(cwd, "new-link.ts"));
      const beforeNotice = yield* listedPaths(searchIndex);
      // Editing a file cannot move a link, so it does not cost a rescan.
      notifyWatchers([{ kind: "modified", path: path.join(cwd, "a.ts") }]);
      const afterEdit = yield* listedPaths(searchIndex);
      notifyWatchers([{ kind: "created", path: path.join(cwd, "new-link.ts") }]);
      const afterNotice = yield* listedPaths(searchIndex);
      // fff reports a link replaced in place as modified.
      yield* fileSystem.remove(path.join(cwd, "new-link.ts"));
      yield* fileSystem.symlink(outside, path.join(cwd, "new-link.ts"));
      notifyWatchers([{ kind: "modified", path: path.join(cwd, "new-link.ts") }]);
      const afterReplace = yield* listedPaths(searchIndex);

      expect(concurrent).toEqual(Array.from({ length: 8 }, () => ["old-link.ts"]));
      expect(beforeNotice).toEqual(["old-link.ts"]);
      expect(afterEdit).toEqual(["old-link.ts"]);
      expect(afterNotice).toEqual(["new-link.ts"]);
      expect(afterReplace).toEqual([]);
      expect(directorySearch).toHaveBeenCalledTimes(3);
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.effect("answers from the last symlink scan while a slow rescan runs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeRealTempFolder("lecturn-symlink-stale-");
      yield* fileSystem.writeFileString(path.join(cwd, "a.ts"), "");
      yield* fileSystem.symlink("a.ts", path.join(cwd, "old-link.ts"));
      const { notifyWatchers } = fakeSymlinkFinder([]);
      // Holding git's ignore check open keeps the rescan from finishing.
      const gate = yield* Deferred.make<void>();
      let holdIgnoreChecks = false;
      const vcsProcess = yield* VcsProcess.VcsProcess;
      const searchIndex = yield* WorkspaceSearchIndex.make(cwd).pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          ...vcsProcess,
          run: (input) =>
            holdIgnoreChecks && input.operation === "WorkspaceSearchIndex.listGitIgnored"
              ? Deferred.await(gate).pipe(Effect.andThen(vcsProcess.run(input)))
              : vcsProcess.run(input),
        }),
      );
      expect(yield* listedPaths(searchIndex)).toEqual(["old-link.ts"]);

      holdIgnoreChecks = true;
      yield* fileSystem.symlink("a.ts", path.join(cwd, "new-link.ts"));
      notifyWatchers([{ kind: "created", path: path.join(cwd, "new-link.ts") }]);
      const duringRescan = yield* Effect.forkChild(listedPaths(searchIndex));
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(duringRescan)).toEqual(["old-link.ts"]);

      yield* Deferred.succeed(gate, undefined);
      expect(yield* listedPaths(searchIndex)).toEqual(["new-link.ts", "old-link.ts"]);
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.effect("keeps symlinks once the watcher subscribes after starting late", () =>
  Effect.scoped(
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeRealTempFolder("lecturn-symlink-watch-");
      yield* fileSystem.writeFileString(path.join(cwd, "a.ts"), "");
      yield* fileSystem.symlink("a.ts", path.join(cwd, "link.ts"));
      const { directorySearch } = fakeSymlinkFinder([], { watchFailures: 2 });

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
      const scansAfterRound: number[] = [];
      for (let round = 0; round < 5; round += 1) {
        expect(yield* listedPaths(searchIndex)).toEqual(["link.ts"]);
        expect(yield* listedPaths(searchIndex)).toEqual(["link.ts"]);
        scansAfterRound.push(directorySearch.mock.calls.length);
        yield* TestClock.adjust("1 minute");
      }

      // An unwatched scan serves reads only briefly; the third has a watcher and is kept.
      expect(scansAfterRound).toEqual([1, 2, 3, 3, 3]);
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.effect(
  "lists a symlink the watcher indexed once, with the link's kind, and drops rejected ones",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeRealTempFolder("lecturn-symlink-dupe-");
        const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "lecturn-outside-" });
        yield* fileSystem.makeDirectory(path.join(cwd, "src"));
        yield* fileSystem.symlink("src", path.join(cwd, "src-link"));
        // A link the scan rejects stays out even when the watcher indexed it.
        yield* fileSystem.symlink(outside, path.join(cwd, "outside-link"));
        fakeSymlinkFinder([], {
          indexed: [
            { path: "outside-link", kind: "file" },
            { path: "src-link", kind: "file" },
            { path: "link-file.ts", kind: "file" },
          ],
        });

        const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
        const searched = yield* searchIndex.search("link", 10);
        const files = yield* searchIndex.search("link", 1, "file");
        const listed = yield* searchIndex.list();

        expect(searched.entries).toEqual([
          { path: "src-link", kind: "directory" },
          { path: "link-file.ts", kind: "file" },
        ]);
        // The dropped link does not take the only slot.
        expect(files).toEqual({
          entries: [{ path: "link-file.ts", kind: "file" }],
          truncated: false,
        });
        expect(listed.entries).toEqual([
          { path: "link-file.ts", kind: "file" },
          { path: "src-link", kind: "directory" },
        ]);
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.effect("finds symlinks in folders past the first page of the index", () =>
  Effect.scoped(
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeRealTempFolder("lecturn-symlink-pages-");
      yield* fileSystem.makeDirectory(path.join(cwd, "late"));
      yield* fileSystem.writeFileString(path.join(cwd, "late/a.ts"), "");
      yield* fileSystem.symlink("a.ts", path.join(cwd, "late/link.ts"));
      // Folders fff lists but that are gone by the time they are read are skipped.
      const firstPage = Array.from({ length: 1_000 }, (_, index) => `missing-${index}`);
      const { directorySearch } = fakeSymlinkFinder([...firstPage, "late"]);

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);

      expect(yield* listedPaths(searchIndex)).toEqual(["late", "late/link.ts"]);
      expect(directorySearch.mock.calls.map(([, options]) => options?.pageIndex)).toEqual([
        0, 1_000,
      ]);
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.effect("keeps symlinks Git does not ignore when a link's name looks like a git pathspec", () =>
  Effect.scoped(
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess.VcsProcess;
      const cwd = yield* makeRealTempFolder("lecturn-symlink-pathspec-");
      yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), "ignored-link\n");
      yield* fileSystem.writeFileString(path.join(cwd, "a.ts"), "");
      yield* fileSystem.symlink("a.ts", path.join(cwd, "docs-link"));
      yield* fileSystem.symlink("a.ts", path.join(cwd, ":(link)"));
      yield* fileSystem.symlink("a.ts", path.join(cwd, "ignored-link"));
      // Stage so `ls-files --others` skips it and `listGitIgnored` must hide it.
      yield* vcsProcess.run({
        operation: "test.gitAdd",
        command: "git",
        args: ["add", "-f", "ignored-link"],
        cwd,
      });
      fakeSymlinkFinder([]);

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);

      expect(yield* listedPaths(searchIndex)).toEqual([":(link)", "docs-link"]);
    }),
  ).pipe(Effect.provide(testLayer)),
);

// fff reads HOME on Linux and macOS but the user profile on Windows, so a temp HOME cannot stand in there.
it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "refuses to index a workspace rooted at the home directory",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* makeRealTempFolder("lecturn-search-home-");
        yield* fs.makeDirectory(path.join(home, "OneDrive", "Remix"), { recursive: true });
        yield* fs.writeFileString(path.join(home, "OneDrive", "Remix", "part.stl"), "solid part\n");
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("HOME", home)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );

        const result = yield* WorkspaceSearchIndex.make(home).pipe(
          Effect.flatMap((searchIndex) => searchIndex.search("stl", 50, undefined, false)),
          Effect.map(({ entries }) => entries),
          Effect.catchTags({
            WorkspaceSearchIndexCreateFailed: (error) => Effect.succeed(error._tag),
          }),
        );

        expect(result).toBe("WorkspaceSearchIndexCreateFailed");
      }),
    ).pipe(Effect.provide(testLayer)),
);

// ripgrep and fff let a matching `.ignore` decide ahead of `.gitignore`, so Git's list must not hide it.
it.live("finds Git-ignored files that a root .ignore re-includes", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const cwd = yield* makeRealTempFolder("lecturn-search-reinclude-");
    yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), "notes/\n");
    yield* fileSystem.writeFileString(
      path.join(cwd, ".ignore"),
      "!notes/\nnotes/**/*\n!notes/**/\n!notes/**/*.md\n",
    );
    yield* fileSystem.makeDirectory(path.join(cwd, "notes", "daily"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(cwd, "notes", "daily", "standup.md"), "");
    yield* fileSystem.writeFileString(path.join(cwd, "notes", "daily", "standup.txt"), "");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    const result = yield* searchIndex.search("standup", 50, "file");

    expect(result.entries).toEqual([{ kind: "file", path: "notes/daily/standup.md" }]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

// Real fff: the native whole-word pattern must return what the plain search and the JS word check did.
it.live.each([
  { query: "needle", caseSensitive: true, expected: ["notes.md:1:0-6", "words.ts:2:0-6,8-14"] },
  { query: "NEEDLE", caseSensitive: false, expected: ["notes.md:1:0-6", "words.ts:2:0-6,8-14"] },
  // fff reads `*.ts` as a file constraint, which a regex built around the whole query would lose.
  { query: "*.ts needle", caseSensitive: true, expected: ["words.ts:2:0-6,8-14"] },
  // Plain search folds ASCII case only: `ſ` is not an `s`, and the Kelvin sign is not a `k`.
  { query: "s", caseSensitive: false, expected: ["fold.txt:2:0-1"] },
  { query: "k", caseSensitive: false, expected: ["fold.txt:4:0-1"] },
])("matches whole words in a real workspace for $query", ({ query, caseSensitive, expected }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* makeRealTempFolder("lecturn-search-whole-word-");
    yield* fileSystem.writeFileString(
      path.join(cwd, "words.ts"),
      "needleSuffix\nneedle, needle.\n\u00e9needle\n",
    );
    yield* fileSystem.writeFileString(path.join(cwd, "notes.md"), "needle *.ts\n");
    yield* fileSystem.writeFileString(path.join(cwd, "fold.txt"), "\u017f\ns\n\u212a\nk\n");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const result = yield* searchIndex.searchContents({
      query,
      limit: 500,
      caseSensitive,
      wholeWord: true,
      useRegex: false,
    });

    expect(
      result.matches
        .map(
          (match) =>
            `${match.path}:${match.lineNumber}:${match.matchRanges.map((range) => `${range.start}-${range.end}`).join(",")}`,
        )
        .toSorted(),
    ).toEqual(expected);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
