import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CLI_RELEASE_BASE_URL_ENV } from "@lecturn/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import serverPackageJson from "../../../server/package.json" with { type: "json" };

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { DEFAULT_DESKTOP_SETTINGS } from "../settings/DesktopAppSettings.ts";
import { resolveDesktopSshCliRunner } from "./DesktopSshEnvironment.ts";

const desktopEnvironment = (
  input: { readonly appVersion?: string; readonly env?: Record<string, string> } = {},
) =>
  DesktopEnvironment.DesktopEnvironment.pipe(
    Effect.provide(
      DesktopEnvironment.layer({
        dirname: "/Applications/Lecturn.app/Contents/Resources/app.asar/dist-electron",
        homeDirectory: "/Users/alice",
        platform: "darwin",
        processArch: "arm64",
        appVersion: input.appVersion ?? "0.0.22",
        appPath: "/Applications/Lecturn.app/Contents/Resources/app.asar",
        isPackaged: input.env === undefined,
        resourcesPath: "/Applications/Lecturn.app/Contents/Resources",
        runningUnderArm64Translation: false,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodePath.layerPosix,
            DesktopConfig.layerTest(input.env ?? {}),
          ),
        ),
      ),
    ),
  );

const nodeEngineRange = serverPackageJson.engines.node;

describe("resolveDesktopSshCliRunner", () => {
  it.effect("downloads the remote runner from the release mirror", () =>
    Effect.gen(function* () {
      const environment = yield* desktopEnvironment();

      const runner = resolveDesktopSshCliRunner(environment, DEFAULT_DESKTOP_SETTINGS, {
        [CLI_RELEASE_BASE_URL_ENV]: "https://mirror.example.com/lecturn",
      });

      assert.deepStrictEqual(runner, {
        archiveVersion: "0.0.22",
        releaseBaseUrl: "https://mirror.example.com/lecturn",
        packageSpec: "lecturn@0.0.22",
        nodeEngineRange,
      });
    }),
  );

  it.effect("runs the package of its update channel when its version cannot be published", () =>
    Effect.gen(function* () {
      const environment = yield* desktopEnvironment({ appVersion: "0.0.22+local" });

      const runner = resolveDesktopSshCliRunner(
        environment,
        { ...DEFAULT_DESKTOP_SETTINGS, updateChannel: "nightly" },
        {},
      );

      assert.equal(runner.packageSpec, "lecturn@nightly");
      assert.isFalse("releaseBaseUrl" in runner);
    }),
  );

  it.effect("has no release to download in development", () =>
    Effect.gen(function* () {
      const env = { VITE_DEV_SERVER_URL: "http://localhost:5733" };

      assert.deepStrictEqual(
        resolveDesktopSshCliRunner(
          yield* desktopEnvironment({ env }),
          DEFAULT_DESKTOP_SETTINGS,
          {},
        ),
        { packageSpec: "lecturn@nightly", nodeEngineRange },
      );
      assert.deepStrictEqual(
        resolveDesktopSshCliRunner(
          yield* desktopEnvironment({
            env: { ...env, LECTURN_DEV_REMOTE_LECTURN_SERVER_ENTRY_PATH: "/remote/server.mjs" },
          }),
          DEFAULT_DESKTOP_SETTINGS,
          {},
        ),
        { nodeScriptPath: "/remote/server.mjs", nodeEngineRange },
      );
    }),
  );
});
