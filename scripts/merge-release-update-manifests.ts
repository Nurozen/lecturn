#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command } from "effect/cli";

import { fromYaml } from "@lecturn/shared/schemaYaml";

import { mergeUpdateManifestFiles, type UpdateManifestPlatform } from "./merge-update-manifests.ts";

interface ReleaseUpdateManifestMerge {
  readonly platform: UpdateManifestPlatform;
  readonly primary: string;
  readonly secondary: string;
  readonly output: string;
}

interface ReleaseUpdateManifestSource {
  readonly fileName: string;
  /** How the installer this manifest has to offer ends. */
  readonly asset: string;
}

interface ReleaseUpdateManifestPlan {
  readonly sources: ReadonlyArray<ReleaseUpdateManifestSource>;
  readonly merges: ReadonlyArray<ReleaseUpdateManifestMerge>;
}

class InvalidReleaseManifestError extends Schema.TaggedError<InvalidReleaseManifestError>()(
  "InvalidReleaseManifestError",
  { fileName: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Invalid updater manifest ${this.fileName}.`;
  }
}

const decodeReleaseManifest = Schema.decodeEffect(
  fromYaml(
    Schema.Struct({
      version: Schema.String,
      files: Schema.Array(
        Schema.Struct({ url: Schema.String, sha512: Schema.String, size: Schema.Number }),
      ),
    }),
  ),
);

function pairArchitectures(
  platformLabel: string,
  arm64: ReadonlyMap<string, string>,
  x64: ReadonlyMap<string, string>,
): ReadonlyArray<{ readonly channel: string; readonly arm64: string; readonly x64: string }> {
  const channels = new Set([...arm64.keys(), ...x64.keys()]);
  if (channels.size === 0) {
    throw new Error(
      `Incomplete ${platformLabel} updater manifests: no architecture manifests found.`,
    );
  }
  return [...channels].toSorted().map((channel) => {
    const arm64Manifest = arm64.get(channel);
    const x64Manifest = x64.get(channel);
    if (arm64Manifest === undefined || x64Manifest === undefined) {
      const missing = arm64Manifest === undefined ? "arm64" : "x64";
      throw new Error(
        `Incomplete ${platformLabel} updater manifests: ${channel} is missing its ${missing} manifest.`,
      );
    }
    return { channel, arm64: arm64Manifest, x64: x64Manifest };
  });
}

function requireManifest(
  platformLabel: string,
  fileNames: ReadonlyArray<string>,
  fileName: string,
): void {
  if (!fileNames.includes(fileName)) {
    throw new Error(`Incomplete ${platformLabel} updater manifests: ${fileName} is missing.`);
  }
}

function planReleaseUpdateManifestMerges(
  fileNames: ReadonlyArray<string>,
): ReleaseUpdateManifestPlan {
  const macArm64 = new Map<string, string>();
  const macX64 = new Map<string, string>();
  const winArm64 = new Map<string, string>();
  const winX64 = new Map<string, string>();

  for (const fileName of fileNames) {
    if (fileName.startsWith("builder-debug")) continue;

    const macArm64Match = /^(.+)-mac\.yml$/u.exec(fileName);
    if (macArm64Match?.[1] !== undefined) {
      macArm64.set(macArm64Match[1], fileName);
      continue;
    }
    const macX64Match = /^(.+)-mac-x64\.yml$/u.exec(fileName);
    if (macX64Match?.[1] !== undefined) {
      macX64.set(macX64Match[1], fileName);
      continue;
    }
    const winMatch = /^(.+)-win-(arm64|x64)\.yml$/u.exec(fileName);
    if (winMatch?.[1] !== undefined) {
      (winMatch[2] === "arm64" ? winArm64 : winX64).set(winMatch[1], fileName);
    }
  }

  const macPairs = pairArchitectures("macOS", macArm64, macX64);
  // Linux ships one manifest per channel. So does Windows while Lecturn builds it
  // for x64 only: it is already named `<channel>.yml` and needs no merge.
  const winPairs =
    winArm64.size > 0 || winX64.size > 0 ? pairArchitectures("Windows", winArm64, winX64) : [];
  const sources: ReleaseUpdateManifestSource[] = [];
  for (const { channel, arm64, x64 } of macPairs) {
    sources.push({ fileName: arm64, asset: "-arm64.zip" }, { fileName: x64, asset: "-x64.zip" });
    requireManifest("Linux", fileNames, `${channel}-linux.yml`);
    sources.push({ fileName: `${channel}-linux.yml`, asset: ".AppImage" });
    if (winPairs.length === 0) {
      requireManifest("Windows", fileNames, `${channel}.yml`);
      sources.push({ fileName: `${channel}.yml`, asset: ".exe" });
    }
  }
  for (const { arm64, x64 } of winPairs) {
    sources.push({ fileName: arm64, asset: "-arm64.exe" }, { fileName: x64, asset: "-x64.exe" });
  }

  // electron-builder names the macOS arm64 manifest without an arch suffix,
  // so the merged macOS feed keeps that name; Windows gets `<channel>.yml`.
  const merges = [
    ...macPairs.map(({ arm64, x64 }): ReleaseUpdateManifestMerge => ({
      platform: "mac",
      primary: arm64,
      secondary: x64,
      output: arm64,
    })),
    ...winPairs.map(({ channel, arm64, x64 }): ReleaseUpdateManifestMerge => ({
      platform: "win",
      primary: x64,
      secondary: arm64,
      output: `${channel}.yml`,
    })),
  ];
  return { sources, merges };
}

/** Reads every manifest before the first one is written, so a refused release is left untouched. */
const requireMatchingManifests = Effect.fn("requireMatchingManifests")(function* (
  releaseAssetsDir: string,
  sources: ReadonlyArray<ReleaseUpdateManifestSource>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const versions = new Map<string, string>();
  for (const { fileName, asset } of sources) {
    const manifest = yield* fs.readFileString(path.join(releaseAssetsDir, fileName)).pipe(
      Effect.flatMap(decodeReleaseManifest),
      Effect.mapError((cause) => new InvalidReleaseManifestError({ fileName, cause })),
    );
    if (!manifest.files.some((file) => file.url.endsWith(asset))) {
      throw new Error(`Mismatched updater manifest: ${fileName} lists no *${asset} file.`);
    }
    versions.set(fileName, manifest.version);
  }
  if (new Set(versions.values()).size > 1) {
    const found = [...versions].map(([fileName, version]) => `${fileName} has ${version}`);
    throw new Error(`Updater manifests are for different versions: ${found.join(", ")}.`);
  }
});

export const mergeReleaseUpdateManifestFiles = Effect.fn("mergeReleaseUpdateManifestFiles")(
  function* (releaseAssetsDirArg: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const releaseAssetsDir = path.resolve(releaseAssetsDirArg);
    const { sources, merges } = planReleaseUpdateManifestMerges(
      yield* fs.readDirectory(releaseAssetsDir),
    );
    yield* requireMatchingManifests(releaseAssetsDir, sources);

    yield* Effect.forEach(
      merges,
      (plan) => {
        const primary = path.join(releaseAssetsDir, plan.primary);
        const secondary = path.join(releaseAssetsDir, plan.secondary);
        const output = path.join(releaseAssetsDir, plan.output);
        return mergeUpdateManifestFiles(plan.platform, primary, secondary, output).pipe(
          Effect.andThen(
            Effect.forEach(
              [primary, secondary].filter((source) => source !== output),
              (source) => fs.remove(source),
              { discard: true },
            ),
          ),
        );
      },
      { discard: true },
    );
  },
);

export const mergeReleaseUpdateManifestsCommand = Command.make(
  "merge-release-update-manifests",
  {
    releaseAssetsDir: Argument.String("release-assets-dir").pipe(
      Argument.withDescription("Directory containing every desktop release artifact."),
    ),
  },
  ({ releaseAssetsDir }) => mergeReleaseUpdateManifestFiles(releaseAssetsDir),
).pipe(
  Command.withDescription(
    "Require every platform's updater manifest, in one version, and merge the arm64/x64 pairs.",
  ),
);

if (import.meta.main) {
  Command.run(mergeReleaseUpdateManifestsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
