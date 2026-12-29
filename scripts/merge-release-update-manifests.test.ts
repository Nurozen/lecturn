import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { mergeReleaseUpdateManifestFiles } from "./merge-release-update-manifests.ts";

const manifest = (fileName: string, version = "1.2.3") => `version: ${version}
files:
  - url: ${fileName}
    sha512: ${fileName}-sha
    size: 123
releaseDate: '2026-10-22T00:00:00.000Z'
`;

it.layer(NodeServices.layer)("merge release update manifests", (it) => {
  it.effect("merges complete macOS and Windows architecture pairs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-release-update-manifests-",
      });
      const fixtures = {
        "latest-mac.yml": manifest("Lecturn-1.2.3-arm64.zip"),
        "latest-mac-x64.yml": manifest("Lecturn-1.2.3-x64.zip"),
        "latest-win-arm64.yml": manifest("Lecturn-1.2.3-arm64.exe"),
        "latest-win-x64.yml": manifest("Lecturn-1.2.3-x64.exe"),
        "latest-linux.yml": manifest("Lecturn-1.2.3-x86_64.AppImage"),
      };
      yield* Effect.forEach(Object.entries(fixtures), ([fileName, contents]) =>
        fs.writeFileString(path.join(releaseAssetsDir, fileName), contents),
      );

      yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir);

      const mac = yield* fs.readFileString(path.join(releaseAssetsDir, "latest-mac.yml"));
      const win = yield* fs.readFileString(path.join(releaseAssetsDir, "latest.yml"));
      assert.include(mac, "Lecturn-1.2.3-arm64.zip");
      assert.include(mac, "Lecturn-1.2.3-x64.zip");
      assert.include(win, "Lecturn-1.2.3-arm64.exe");
      assert.include(win, "Lecturn-1.2.3-x64.exe");
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-mac-x64.yml")));
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-win-arm64.yml")));
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-win-x64.yml")));
    }),
  );

  it.effect("keeps the single Windows and Linux manifests of a Lecturn nightly", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-release-update-manifests-lecturn-",
      });
      const windows = manifest("Lecturn-1.2.3-x64.exe");
      const linux = manifest("Lecturn-1.2.3-x86_64.AppImage");
      const fixtures = {
        "nightly-mac.yml": manifest("Lecturn-1.2.3-arm64.zip"),
        "nightly-mac-x64.yml": manifest("Lecturn-1.2.3-x64.zip"),
        "nightly.yml": windows,
        "nightly-linux.yml": linux,
        "builder-debug.yml": "nsis: {}",
      };
      yield* Effect.forEach(Object.entries(fixtures), ([fileName, contents]) =>
        fs.writeFileString(path.join(releaseAssetsDir, fileName), contents),
      );

      yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir);

      const mac = yield* fs.readFileString(path.join(releaseAssetsDir, "nightly-mac.yml"));
      assert.include(mac, "Lecturn-1.2.3-arm64.zip");
      assert.include(mac, "Lecturn-1.2.3-x64.zip");
      assert.equal(yield* fs.readFileString(path.join(releaseAssetsDir, "nightly.yml")), windows);
      assert.equal(
        yield* fs.readFileString(path.join(releaseAssetsDir, "nightly-linux.yml")),
        linux,
      );
      assert.sameMembers(yield* fs.readDirectory(releaseAssetsDir), [
        "builder-debug.yml",
        "nightly-linux.yml",
        "nightly-mac.yml",
        "nightly.yml",
      ]);
    }),
  );

  it.effect.each([
    {
      platform: "macOS",
      fixtures: ["latest-mac.yml", "latest-win-arm64.yml", "latest-win-x64.yml"],
    },
    {
      platform: "macOS",
      fixtures: ["latest-mac-x64.yml", "latest-win-arm64.yml", "latest-win-x64.yml"],
    },
    {
      platform: "Windows",
      fixtures: [
        "latest-mac.yml",
        "latest-mac-x64.yml",
        "latest-linux.yml",
        "latest-win-arm64.yml",
      ],
    },
    {
      platform: "Windows",
      fixtures: ["latest-mac.yml", "latest-mac-x64.yml", "latest-linux.yml", "latest-win-x64.yml"],
    },
    {
      platform: "Windows",
      fixtures: ["latest-mac.yml", "latest-mac-x64.yml", "latest-linux.yml", "builder-debug.yml"],
    },
    {
      platform: "Linux",
      fixtures: ["latest-mac.yml", "latest-mac-x64.yml", "latest.yml"],
    },
  ] as const)("refuses a release with incomplete $platform manifests", ({ platform, fixtures }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-release-update-manifests-incomplete-",
      });
      yield* Effect.forEach(fixtures, (fileName) =>
        fs.writeFileString(path.join(releaseAssetsDir, fileName), manifest(fileName)),
      );

      const exit = yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir).pipe(Effect.exit);

      assert.equal(exit._tag, "Failure");
      assert.include(String(exit), `Incomplete ${platform} updater manifests`);
    }),
  );

  const complete = {
    "latest-mac.yml": manifest("Lecturn-1.2.3-arm64.zip"),
    "latest-mac-x64.yml": manifest("Lecturn-1.2.3-x64.zip"),
    "latest.yml": manifest("Lecturn-1.2.3-x64.exe"),
    // electron-builder adds a block map size to an AppImage entry only.
    "latest-linux.yml": manifest("Lecturn-1.2.3-x86_64.AppImage").replace(
      "    size: 123",
      "    size: 123\n    blockMapSize: 45",
    ),
  };

  it.effect.each([
    {
      name: "an older Windows version",
      broken: { "latest.yml": manifest("Lecturn-1.2.2-x64.exe", "1.2.2") },
      message: "Updater manifests are for different versions",
    },
    {
      name: "an older Linux version",
      broken: { "latest-linux.yml": manifest("Lecturn-1.2.2-x86_64.AppImage", "1.2.2") },
      message: "Updater manifests are for different versions",
    },
    {
      name: "an older macOS version",
      broken: { "latest-mac-x64.yml": manifest("Lecturn-1.2.2-x64.zip", "1.2.2") },
      message: "Updater manifests are for different versions",
    },
    {
      name: "the arm64 build in the x64 macOS manifest",
      broken: { "latest-mac-x64.yml": manifest("Lecturn-1.2.3-arm64.zip") },
      message: "latest-mac-x64.yml lists no *-x64.zip file",
    },
    {
      name: "another platform's file in the Windows manifest",
      broken: { "latest.yml": manifest("Lecturn-1.2.3-x86_64.AppImage") },
      message: "latest.yml lists no *.exe file",
    },
    {
      name: "a Linux manifest that is not one",
      broken: { "latest-linux.yml": "nsis: {}" },
      message: "Invalid updater manifest latest-linux.yml",
    },
  ])("refuses a release with $name and writes nothing", ({ broken, message }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-release-update-manifests-mismatched-",
      });
      const fixtures: Record<string, string> = { ...complete, ...broken };
      yield* Effect.forEach(Object.entries(fixtures), ([fileName, contents]) =>
        fs.writeFileString(path.join(releaseAssetsDir, fileName), contents),
      );

      const exit = yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir).pipe(Effect.exit);

      assert.equal(exit._tag, "Failure");
      assert.include(String(exit), message);
      for (const [fileName, contents] of Object.entries(fixtures)) {
        assert.equal(yield* fs.readFileString(path.join(releaseAssetsDir, fileName)), contents);
      }
    }),
  );
});
