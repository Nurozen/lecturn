#!/usr/bin/env node
/**
 * App Store / Google Play screenshot harness (`pnpm screenshots:mobile --list`).
 * Shares Metro port 8199 across checkouts (run one at a time; `--skip-build --skip-metro` reuses it).
 * Needs Xcode + AXe (`AXE_PATH`) on iOS, `agent-device` for Duo fold pose, and Android SDK/AVD on Android.
 * Outputs store-validated 24-bit RGB PNGs to `artifacts/app-store/screenshots/`; edit targets in `mobile-showcase.config.ts`.
 */
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Host-side simulator and emulator automation uses Node subprocess and timing APIs directly.

import { startCaptureGitHub, writeCaptureGh } from "./capture-github.ts";
import { noteKinds, noteMemory, quiet, watchOpening } from "./capture-openings.mjs";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import { PNG } from "pngjs";

import showcaseConfig, {
  type ShowcaseAppearance,
  type ShowcaseAndroidDevice,
  type ShowcaseConfig,
  type ShowcaseDevice,
  type ShowcaseIosDevice,
  type ShowcaseStoreAssetSpec,
  SHOWCASE_SCENES,
  type ShowcaseScene,
  SHOWCASE_THEMES,
  type ShowcaseTheme,
} from "./mobile-showcase.config.ts";
import {
  SHOWCASE_ENVIRONMENTS,
  SHOWCASE_PROJECTS,
  SHOWCASE_THREADS,
  seedShowcaseEnvironment,
} from "./mobile-showcase-environment.ts";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const MOBILE_ROOT = NodePath.join(REPO_ROOT, "apps/mobile");
const ANDROID_PACKAGE = "com.cloudgatherer.lecturn";
const APP_SCHEME = "lecturn";
// expo-dev-launcher strips these off the launch URL and applies them to the dev
// menu before the app loads, keeping captures free of dev chrome. An iOS
// --initialUrl launch honors only the reserved __expo_ names.
const DEV_CLIENT_LAUNCH_FLAGS =
  "__expo_disable_onboarding=1&__expo_disable_fab=1&__expo_disable_auto_launch=1";
const IOS_READY_FILENAME = "LecturnShowcaseReadyScene";
const SERVER_HOST = "0.0.0.0";
const IOS_SIMULATOR_ARCH = NodeProcess.arch === "arm64" ? "arm64" : "x86_64";
// Capture-only (F9): the app that users get, with its JavaScript inside and without Metro.
const IOS_RELEASE = NodeProcess.env.LECTURN_SHOWCASE_RELEASE === "1";
const IOS_APP_PATH = NodePath.join(
  MOBILE_ROOT,
  `.showcase/ios-derived-data/Build/Products/${IOS_RELEASE ? "Release" : "Debug"}-iphonesimulator/Lecturn.app`,
);
const ANDROID_APK_PATH = NodePath.join(
  MOBILE_ROOT,
  "android/app/build/outputs/apk/debug/app-debug.apk",
);
export function resolveAndroidSdkRoot(
  environment: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = NodeProcess.platform,
): string {
  const configured = environment.ANDROID_HOME ?? environment.ANDROID_SDK_ROOT;
  if (configured) return configured;
  const home = environment.HOME ?? environment.USERPROFILE ?? "";
  const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
  return path.join(home, platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk");
}

const ANDROID_SDK_ROOT = resolveAndroidSdkRoot(NodeProcess.env);
const MOBILE_BUILD_ENV = {
  ...NodeProcess.env,
  ANDROID_HOME: ANDROID_SDK_ROOT,
  APP_VARIANT: "production",
  EXPO_NO_GIT_STATUS: "1",
  // Metro resolves the runtime version for every launch manifest. Fingerprinting
  // the native project overruns the dev launcher's 10s manifest timeout on a
  // loaded CI host, which leaves the app on the launcher's home screen.
  MOBILE_VERSION_POLICY: "appVersion",
  // iPad self-rotation needs the capture build's fullscreen mode (app.config.ts).
  LECTURN_SHOWCASE_CAPTURE_BUILD: "1",
  JAVA_HOME:
    NodeProcess.env.JAVA_HOME ??
    (NodeProcess.platform === "darwin"
      ? "/Applications/Android Studio.app/Contents/jbr/Contents/Home"
      : undefined),
  NODE_ENV: IOS_RELEASE ? "production" : "development",
  ...(IOS_RELEASE ? { EXPO_PUBLIC_SHOWCASE: "1", LECTURN_MOBILE_UPDATES_ENABLED: "0" } : {}),
};

interface CliOptions {
  readonly platforms: ReadonlySet<ShowcaseDevice["platform"]>;
  readonly deviceIds: ReadonlySet<string>;
  readonly scenes: ReadonlySet<ShowcaseScene>;
  readonly appearances: ReadonlySet<ShowcaseAppearance>;
  readonly themes: ReadonlySet<ShowcaseTheme>;
  readonly skipBuild: boolean;
  readonly skipMetro: boolean;
  readonly keepRunning: boolean;
  readonly validateOnly: boolean;
  readonly list: boolean;
}

export interface ShowcaseCapture {
  readonly device: ShowcaseDevice;
  readonly scenes: ReadonlyArray<ShowcaseScene>;
  readonly appearance: ShowcaseAppearance;
  readonly theme: ShowcaseTheme;
}

interface IosCaptureCleanup {
  readonly udid: string;
  readonly startedByRunner: boolean;
  readonly createdByRunner: boolean;
}

interface AndroidCaptureCleanup {
  readonly device: ShowcaseAndroidDevice;
  readonly serial: string;
  readonly startedByRunner: boolean;
}

interface NetworkAddress {
  readonly address: string;
  readonly family: string;
  readonly internal: boolean;
}

export function selectLanIpv4Address(addresses: ReadonlyArray<NetworkAddress>): string | null {
  return (
    addresses.find(
      ({ address, family, internal }) =>
        family === "IPv4" && !internal && !address.startsWith("169.254."),
    )?.address ?? null
  );
}

function lanIpv4Address(): string {
  const address = selectLanIpv4Address(
    Object.values(NodeOS.networkInterfaces()).flatMap((addresses) => addresses ?? []),
  );
  if (!address) {
    throw new Error("No LAN IPv4 address is available for the iOS Simulator to reach Metro.");
  }
  return address;
}

export interface PngMetadata {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly hasAlpha: boolean;
}

export function readPngMetadata(bytes: Uint8Array): PngMetadata {
  const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.byteLength < 26 || !pngSignature.every((value, index) => bytes[index] === value)) {
    throw new Error("Captured file is not a valid PNG.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const colorType = view.getUint8(25);
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: view.getUint8(24),
    colorType,
    hasAlpha: colorType === 4 || colorType === 6,
  };
}

export function readPngDimensions(bytes: Uint8Array): {
  readonly width: number;
  readonly height: number;
} {
  const { width, height } = readPngMetadata(bytes);
  return { width, height };
}

export function normalizeStorePng(bytes: Uint8Array): Buffer {
  const png = PNG.sync.read(Buffer.from(bytes));
  return PNG.sync.write(png, {
    bitDepth: 8,
    colorType: 2,
    inputColorType: 6,
    inputHasAlpha: true,
  });
}

export function validateStoreAsset(
  spec: ShowcaseStoreAssetSpec,
  bytes: Uint8Array,
  label = "Screenshot",
): PngMetadata {
  const metadata = readPngMetadata(bytes);
  if (metadata.width !== spec.width || metadata.height !== spec.height) {
    throw new Error(
      `${label} is ${metadata.width}×${metadata.height}; ${spec.store} requires ${spec.width}×${spec.height}.`,
    );
  }
  if (metadata.bitDepth !== 8 || metadata.colorType !== 2 || metadata.hasAlpha) {
    throw new Error(
      `${label} must be an 8-bit, 24-bit RGB PNG without alpha (found bit depth ${metadata.bitDepth}, color type ${metadata.colorType}).`,
    );
  }
  if (spec.maximumFileSizeBytes && bytes.byteLength > spec.maximumFileSizeBytes) {
    throw new Error(
      `${label} is ${bytes.byteLength} bytes; ${spec.store} allows at most ${spec.maximumFileSizeBytes} bytes.`,
    );
  }
  if (spec.store === "google-play") {
    const shortestSide = Math.min(metadata.width, metadata.height);
    const longestSide = Math.max(metadata.width, metadata.height);
    if (shortestSide < 320 || longestSide > 3_840 || longestSide > shortestSide * 2) {
      throw new Error(
        `${label} does not meet Google Play's 320–3,840 px bounds and 2:1 maximum aspect ratio.`,
      );
    }
    if (metadata.width * 16 !== metadata.height * 9) {
      throw new Error(`${label} must use Google Play's recommended portrait 9:16 aspect ratio.`);
    }
  }
  try {
    PNG.sync.read(Buffer.from(bytes));
  } catch (cause) {
    throw new Error(`${label} is not a valid PNG.`, { cause });
  }
  return metadata;
}

export function validateStoreAssetCount(
  spec: ShowcaseStoreAssetSpec,
  count: number,
  requireMinimum: boolean,
): void {
  if (count > spec.maximumUploadCount) {
    throw new Error(
      `${spec.directory} contains ${count} screenshots; ${spec.store} allows at most ${spec.maximumUploadCount}.`,
    );
  }
  if (requireMinimum && count < spec.minimumUploadCount) {
    throw new Error(
      `${spec.directory} contains ${count} screenshots; ${spec.store} requires at least ${spec.minimumUploadCount}.`,
    );
  }
}

export function showcaseCaptureDirectory(
  outputDirectory: string,
  capture: Pick<ShowcaseCapture, "device" | "appearance" | "theme">,
): string {
  return NodePath.join(
    outputDirectory,
    capture.device.storeAsset.directory,
    capture.appearance,
    capture.theme,
  );
}

async function finalizeCapture(destination: string, device: ShowcaseDevice): Promise<void> {
  const normalized = normalizeStorePng(await NodeFSP.readFile(destination));
  await NodeFSP.writeFile(destination, normalized);
  const metadata = validateStoreAsset(
    device.storeAsset,
    normalized,
    NodePath.basename(destination),
  );
  NodeProcess.stdout.write(
    `Captured ${NodePath.relative(REPO_ROOT, destination)} (${metadata.width}×${metadata.height}, 24-bit RGB, validated for ${device.storeAsset.store})\n`,
  );
}

// Capture-only: "<scene>~N" repeats a scene in one sequence; its frame is "<scene>-rN.png".
/** Capture-only (F9): did a server refuse a pairing code since this launch? Then the app only repeats a spent code. */
async function pairingCodeRefused(since: number): Promise<boolean> {
  const folder = NodeProcess.env.F9_DIR;
  if (!folder) return false;
  const from = new Date(since).toISOString().slice(11, 23);
  const names = (await NodeFSP.readdir(folder).catch(() => [])).filter((name) => /^server-pairing-\d+\.txt$/.test(name));
  for (const name of names) {
    const lines = (await NodeFSP.readFile(NodePath.join(folder, name), "utf8").catch(() => "")).split("\n");
    if (lines.some((line) => line.slice(0, 12) >= from && line.includes("code-for-token ANSWERED 401"))) return true;
  }
  return false;
}
export const showcaseBaseScene = (shot: string) => shot.replace(/~\d+$/, "") as ShowcaseScene;
const showcaseShotFile = (shot: string) => `${shot.replace(/~(\d+)$/, "-r$1")}.png`;

async function validateCaptureSet(
  capture: ShowcaseCapture,
  outputDirectory: string,
  requireMinimum: boolean,
): Promise<void> {
  const directory = showcaseCaptureDirectory(outputDirectory, capture);
  const files = (await NodeFSP.readdir(directory)).filter((file) => file.endsWith(".png")).sort();
  const expectedFiles = capture.scenes.map((scene) => showcaseShotFile(scene)).sort();
  const missingFiles = expectedFiles.filter((file) => !files.includes(file));
  if (missingFiles.length > 0) {
    throw new Error(`${capture.device.id} is missing ${missingFiles.join(", ")} in ${directory}.`);
  }
  validateStoreAssetCount(capture.device.storeAsset, files.length, requireMinimum);
  for (const file of files) {
    const bytes = await NodeFSP.readFile(NodePath.join(directory, file));
    validateStoreAsset(capture.device.storeAsset, bytes, `${capture.device.id}/${file}`);
  }
  NodeProcess.stdout.write(
    `Validated ${files.length} upload-ready ${capture.device.storeAsset.store} screenshots in ${NodePath.relative(REPO_ROOT, directory)}/\n`,
  );
}

function argumentValue(args: ReadonlyArray<string>, index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

export function parseShowcaseCliArgs(args: ReadonlyArray<string>): CliOptions {
  const platforms = new Set<ShowcaseDevice["platform"]>();
  const deviceIds = new Set<string>();
  const scenes = new Set<ShowcaseScene>();
  const appearances = new Set<ShowcaseAppearance>();
  const themes = new Set<ShowcaseTheme>();
  let skipBuild = false;
  let skipMetro = false;
  let keepRunning = false;
  let validateOnly = false;
  let list = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--platform") {
      const value = argumentValue(args, index, argument);
      if (value !== "ios" && value !== "android" && value !== "all") {
        throw new Error(`Unsupported platform '${value}'. Use ios, android, or all.`);
      }
      if (value === "all") {
        platforms.add("ios");
        platforms.add("android");
      } else {
        platforms.add(value);
      }
      index += 1;
    } else if (argument === "--device") {
      deviceIds.add(argumentValue(args, index, argument));
      index += 1;
    } else if (argument === "--scene") {
      const value = argumentValue(args, index, argument);
      if (!SHOWCASE_SCENES.includes(showcaseBaseScene(value))) {
        throw new Error(`Unsupported scene '${value}'. Use ${SHOWCASE_SCENES.join(", ")}.`);
      }
      scenes.add(value as ShowcaseScene);
      index += 1;
    } else if (argument === "--appearance") {
      const value = argumentValue(args, index, argument);
      if (value !== "light" && value !== "dark" && value !== "both") {
        throw new Error(`Unsupported appearance '${value}'. Use light, dark, or both.`);
      }
      if (value === "both") {
        appearances.add("light");
        appearances.add("dark");
      } else {
        appearances.add(value);
      }
      index += 1;
    } else if (argument === "--theme") {
      const value = argumentValue(args, index, argument);
      if (value === "all") {
        for (const theme of SHOWCASE_THEMES) themes.add(theme);
      } else if (SHOWCASE_THEMES.some((theme) => theme === value)) {
        themes.add(value as ShowcaseTheme);
      } else {
        // Unknown themes silently use the default palette; reject mislabeled captures.
        throw new Error(`Unsupported theme '${value}'. Use ${SHOWCASE_THEMES.join(", ")}, or all.`);
      }
      index += 1;
    } else if (argument === "--skip-build") {
      skipBuild = true;
    } else if (argument === "--skip-metro") {
      skipMetro = true;
    } else if (argument === "--keep-running") {
      keepRunning = true;
    } else if (argument === "--validate-only") {
      validateOnly = true;
    } else if (argument === "--list") {
      list = true;
    } else if (argument === "--help" || argument === "-h") {
      list = true;
    } else {
      throw new Error(`Unknown option '${argument}'.`);
    }
  }

  return {
    platforms,
    deviceIds,
    scenes,
    appearances,
    themes,
    skipBuild,
    skipMetro,
    keepRunning,
    validateOnly,
    list,
  };
}

export function planShowcaseCaptures(
  config: ShowcaseConfig,
  options: Pick<CliOptions, "platforms" | "deviceIds" | "scenes" | "appearances" | "themes">,
): ReadonlyArray<ShowcaseCapture> {
  const captures = config.devices
    .filter((device) => options.platforms.size === 0 || options.platforms.has(device.platform))
    .filter((device) => options.deviceIds.size === 0 || options.deviceIds.has(device.id))
    .flatMap((device) => {
      const appearances =
        options.appearances.size === 0 ? [device.appearance] : options.appearances;
      const themes = options.themes.size === 0 ? [device.theme] : options.themes;
      return [...appearances].flatMap((appearance) =>
        [...themes].map((theme) => ({
          device,
          appearance,
          theme,
          scenes:
            options.scenes.size === 0
              ? device.scenes
              : [...options.scenes].filter(
                  (scene) => scene === "pr-watch" || device.scenes.includes(showcaseBaseScene(scene)),
                ),
        })),
      );
    })
    .filter((capture) => capture.scenes.length > 0);

  const knownDeviceIds = new Set(config.devices.map((device) => device.id));
  for (const id of options.deviceIds) {
    if (!knownDeviceIds.has(id)) {
      throw new Error(`Unknown device '${id}'. Run with --list to see configured devices.`);
    }
  }
  if (captures.length === 0) {
    throw new Error("No captures match the selected platform, device, and scene filters.");
  }
  return captures;
}

function printUsage(config: ShowcaseConfig): void {
  NodeProcess.stdout.write(`App screenshot showcase

Usage:
  pnpm --filter @lecturn/mobile screenshots [options]

Options:
  --platform ios|android|all  Capture one platform (repeatable)
  --device <id>              Capture one configured device (repeatable)
  --scene <name>             Capture one scene (repeatable)
  --appearance light|dark|both
                             Override the configured appearance
  --theme <id>|all           Override the configured palette (repeatable)
  --skip-build               Reuse the existing simulator app / debug APK
  --skip-metro               Reuse an already running showcase Metro server
  --keep-running             Leave devices and Metro running after capture
  --validate-only            Validate existing upload assets without capturing
  --list                     Print this help and the configured matrix

Scenes: ${SHOWCASE_SCENES.join(", ")}
Themes: ${SHOWCASE_THEMES.join(", ")}

Configured devices:
${config.devices
  .map((device) => {
    const target = device.platform === "ios" ? device.simulator : device.avd;
    return `  ${device.id.padEnd(18)} ${device.platform.padEnd(8)} ${target} -> ${device.storeAsset.directory}/{light|dark}/<theme> (${device.storeAsset.width}×${device.storeAsset.height}, default ${device.appearance} ${device.theme}) [${device.scenes.join(", ")}]`;
  })
  .join("\n")}
`);
}

function spawnProcess(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions = {},
): NodeChildProcess.ChildProcess {
  return NodeChildProcess.spawn(command, args, {
    cwd: REPO_ROOT,
    env: NodeProcess.env,
    stdio: "inherit",
    ...options,
  });
}

async function runCommand(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions = {},
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawnProcess(command, args, options);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `${command} ${args.join(" ")} failed ${signal ? `with signal ${signal}` : `with code ${String(code)}`}.`,
          ),
        );
      }
    });
  });
}

async function commandOutput(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.ExecFileOptions = {},
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 10 * 1024 * 1024, ...options },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(String(stdout));
      },
    );
  });
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function stopProcess(child: NodeChildProcess.ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  child.kill("SIGTERM");
  await Promise.race([exited, delay(5_000)]);
  if (child.exitCode !== null || child.signalCode !== null) return;

  child.kill("SIGKILL");
  await Promise.race([exited, delay(1_000)]);
}

export async function waitForPort(
  port: number,
  label = "Process",
  timeoutMs = 240_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = NodeNet.createConnection({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
      socket.setTimeout(500, () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (open) return;
    await delay(500);
  }
  throw new Error(`${label} did not begin listening on port ${port} within ${timeoutMs}ms.`);
}

async function waitForFileContent(
  filePath: string,
  label: string,
  timeoutMs = 60_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const content = await NodeFSP.readFile(filePath, "utf8").then(
      (value) => value.trim(),
      () => "",
    );
    if (content) return content;
    await delay(250);
  }
  throw new Error(`${label} was not written to ${filePath} within ${timeoutMs}ms.`);
}

export async function reserveAvailablePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not reserve a local port for the showcase environment."));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function createShowcaseShell(baseDir: string): Promise<string> {
  const shellPath = NodePath.join(baseDir, "showcase-shell");
  await NodeFSP.writeFile(
    shellPath,
    `#!/bin/sh
if [ "$1" = "-ilc" ] || [ "$1" = "-lic" ]; then
  exec /bin/sh -c "$2"
fi
exec /bin/cat
`,
    { mode: 0o755 },
  );
  return shellPath;
}

// Capture-only (batch-e41a7c): extra fixture rows only when a requested scene needs them, so other scene lists keep their frames.
const captureWants = (pattern: RegExp) => pattern.test(NodeProcess.env.CAPTURE_SCENES ?? "");

async function createShowcaseLabelProbe(baseDir: string, label: string): Promise<string> {
  const binDirectory = NodePath.join(baseDir, "showcase-bin");
  await NodeFSP.mkdir(binDirectory, { recursive: true });
  if (label === "Suspense Station" && captureWants(/compact-/)) {
    // The compaction notice needs an installed Claude; this one only answers the version question.
    await NodeFSP.writeFile(
      NodePath.join(binDirectory, "claude"),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.210 (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then echo "{}"; exit 0; fi\nexit 1\n`,
      { mode: 0o755 },
    );
  }
  if (captureWants(GITHUB_SCENES)) await writeCaptureGh(binDirectory, await captureGitHub());
  const probeScript = `#!/bin/sh
if [ "$1" = "--get" ] && [ "$2" = "ComputerName" ]; then
  printf '%s\\n' ${JSON.stringify(label)}
  exit 0
fi
if [ "$1" = "--pretty" ]; then
  printf '%s\\n' ${JSON.stringify(label)}
  exit 0
fi
exit 1
`;
  await Promise.all(
    ["scutil", "hostnamectl"].map((executable) =>
      NodeFSP.writeFile(NodePath.join(binDirectory, executable), probeScript, { mode: 0o755 }),
    ),
  );
  return binDirectory;
}

function startShowcaseServer(
  baseDir: string,
  workspaceRoot: string,
  port: number,
  shellPath: string,
  labelProbeDirectory: string,
): NodeChildProcess.ChildProcess {
  return spawnProcess(
    "node",
    [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      SERVER_HOST,
      "--port",
      String(port),
      "--base-dir",
      baseDir,
      "--no-browser",
      "--log-level",
      "error",
      workspaceRoot,
    ],
    {
      env: {
        ...NodeProcess.env,
        PATH: `${labelProbeDirectory}:${NodeProcess.env.PATH ?? ""}`,
        SHELL: shellPath,
      },
    },
  );
}

export interface ShowcaseEnvironment {
  readonly baseDir: string;
  readonly environmentId: string;
  readonly label: string;
  readonly port: number;
  /** Restarts the seeded server on the same port and base dir. */
  readonly start: () => NodeChildProcess.ChildProcess;
}

/** Boot one seeded fixture server per showcase environment; `track` receives every spawned server. */
export async function startShowcaseEnvironments(
  rootDir: string,
  track: (server: NodeChildProcess.ChildProcess) => void,
  environments: ReadonlyArray<(typeof SHOWCASE_ENVIRONMENTS)[number]> = SHOWCASE_ENVIRONMENTS,
): Promise<ShowcaseEnvironment[]> {
  const started: ShowcaseEnvironment[] = [];
  for (const environment of environments) {
    const projectId = environment.projectIds[0];
    const project = SHOWCASE_PROJECTS.find((candidate) => candidate.id === projectId);
    if (!project) throw new Error(`Showcase environment '${environment.id}' has no project.`);

    const baseDir = NodePath.join(rootDir, "environments", environment.id);
    const workspaceRoot = NodePath.join(baseDir, "workspace", project.directory);
    const port = await reserveAvailablePort();
    await NodeFSP.mkdir(workspaceRoot, { recursive: true });
    const shellPath = await createShowcaseShell(baseDir);
    const labelProbeDirectory = await createShowcaseLabelProbe(baseDir, environment.label);
    const server = startShowcaseServer(
      baseDir,
      workspaceRoot,
      port,
      shellPath,
      labelProbeDirectory,
    );
    track(server);
    await waitForPort(port, `${environment.label} server`);
    await seedShowcaseEnvironment({ baseDir, projectIds: environment.projectIds });
    // Legacy fixture threads are imported into V2 during server startup.
    await stopProcess(server);
    const start = () =>
      startShowcaseServer(baseDir, workspaceRoot, port, shellPath, labelProbeDirectory);
    let running = start();
    track(running);
    await waitForPort(port, `${environment.label} seeded server`);
    if (environment.label === "Suspense Station" && captureWants(/compact-/)) {
      // The shell list is read at startup, so the thread's provider changes while the server is down.
      await seedCaptureRows("claude thread", baseDir, "hydration-haikus", async (database, item) => {
        await stopProcess(running);
        const selection = { instanceId: "claudeAgent", model: "claude-opus-5-5" };
        database
          .prepare("UPDATE orchestration_v2_projection_threads SET default_provider = 'claudeAgent', active_provider_thread_id = 'capture-claude-thread', payload_json = json_set(payload_json, '$.modelSelection', json(?), '$.providerInstanceId', 'claudeAgent', '$.activeProviderThreadId', 'capture-claude-thread') WHERE thread_id = ?")
          .run(JSON.stringify(selection), item.thread_id);
        // Runs by another provider would make the next send a handoff, which never compacts first.
        database
          .prepare("UPDATE orchestration_v2_projection_runs SET payload_json = json_set(payload_json, '$.modelSelection', json(?), '$.providerInstanceId', 'claudeAgent') WHERE thread_id = ?")
          .run(JSON.stringify(selection), item.thread_id);
        const runs = database.prepare("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(item.thread_id) as Array<{ payload_json: string }>;
        NodeProcess.stdout.write(`CLAUDE-THREAD runs=${runs.map((run) => run.payload_json.slice(0, 600)).join(" | ")}\n`);
      });
      running = start();
      track(running);
      await waitForPort(port, `${environment.label} Claude server`);
      await seedCaptureRows("claude context", baseDir, "hydration-haikus", async (database, item) => {
        const at = new Date(Date.now() - 5 * 3_600_000).toISOString();
        // The app gets the provider threads that the loaded rows name, or active ones; the server ends an active one without a session.
        database
          .prepare("UPDATE orchestration_v2_projection_turn_items SET payload_json = json_set(payload_json, '$.providerThreadId', 'capture-claude-thread') WHERE thread_id = ?")
          .run(item.thread_id);
        insertCaptureRow(database, "orchestration_v2_projection_provider_threads", {
          provider_thread_id: "capture-claude-thread", thread_id: item.thread_id, provider: "claudeAgent", driver: "claudeAgent",
          provider_instance_id: "claudeAgent", status: "idle", updated_at: at,
          payload_json: JSON.stringify({
            id: "capture-claude-thread", driver: "claudeAgent", providerInstanceId: "claudeAgent", providerSessionId: null,
            appThreadId: item.thread_id, ownerNodeId: null, nativeThreadRef: null, nativeConversationHeadRef: null, status: "idle",
            firstRunOrdinal: null, lastRunOrdinal: null, handoffIds: [], forkedFrom: null,
            contextUsage: { usedTokens: 412_000, maxTokens: 1_000_000 }, createdAt: at, updatedAt: at,
          }),
        });
      });
    }
    if (environment.label === "Suspense Station" && captureWants(/question-/)) await seedQuestion(baseDir);
    if (environment.label === "Kernel Cabin" && captureWants(/squire-/)) {
      await seedSquireHome(baseDir, () => stopProcess(running));
      running = start();
      track(running);
      await waitForPort(port, `${environment.label} Squire server`);
    }
    // The server begins listening before the ServerEnvironment layer
    // persists the environment id, so poll rather than read once.
    const environmentId = await waitForFileContent(
      NodePath.join(baseDir, "userdata", "environment-id"),
      `${environment.label} environment id`,
    );
    started.push({ baseDir, environmentId, label: environment.label, port, start });
  }
  const kernelCabin = started.find((environment) => environment.label === "Kernel Cabin");
  if (kernelCabin) await seedToolCommands(kernelCabin.baseDir);
  if (kernelCabin && captureWants(/status-rows/)) await seedStatusRows(kernelCabin.baseDir);
  if (started[0] && captureWants(/(?:^| )approval(?: |$)/)) await seedApproval(started[0].baseDir);
  if (started[0]) await seedB2daRows(started[0].baseDir);
  // Capture-only (batch-001704 AFTER): Moonbase Terminal links to the other two fixture servers (#16698).
  const [primary, ...peers] = started;
  if (primary) {
    try {
      const database = new NodeSqlite.DatabaseSync(
        NodePath.join(primary.baseDir, "userdata", "statev2.sqlite"),
        { timeout: 30_000 },
      );
      const now = Date.now();
      const insert = database.prepare(
        `INSERT OR REPLACE INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at,
          last_reached_at, last_error, fenced
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)`,
      );
      for (const [index, peer] of peers.entries()) {
        insert.run(
          peer.environmentId,
          `showcase-peer-link-${index}`,
          peer.label,
          JSON.stringify([`http://127.0.0.1:${peer.port}/`]),
          index === 0 ? "approval-required" : "read-only",
          new Date(now - 2 * 86_400_000).toISOString(),
          new Date(now + (index === 0 ? 28 : 3) * 86_400_000).toISOString(),
          new Date(now - 60_000).toISOString(),
        );
      }
      database.close();
      NodeProcess.stdout.write(`showcase peer links seeded: ${peers.length}\n`);
    } catch (error) {
      NodeProcess.stdout.write(`showcase peer links not seeded: ${String(error)}\n`);
    }
  }
  return started;
}

export function parsePairingCredentialOutput(output: string): string {
  const jsonStart = output.indexOf("{");
  const jsonEnd = output.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd < jsonStart) {
    throw new Error("Pairing credential command did not return JSON.");
  }
  const parsed = JSON.parse(output.slice(jsonStart, jsonEnd + 1)) as {
    readonly credential?: unknown;
  };
  if (typeof parsed.credential !== "string" || parsed.credential.length === 0) {
    throw new Error("Pairing credential command returned no credential.");
  }
  return parsed.credential;
}

// Capture-only (batch-7c1d58): command rows between the request and the answer of "quieter-oom" (#33957).
const SHOWCASE_COMMANDS: ReadonlyArray<readonly [input: string, output: string, exitCode: number]> = [
  ["rg -n 'oom_score_adj' mm/oom_kill.c | head -20", "214:\t * Do not even consider tasks which are explicitly marked oom\n217:\tadj = (long)p->signal->oom_score_adj;", 0],
  ['for f in boot-log-0*.md; do\n  wc -l "$f"\ndone', "       3 boot-log-01.md\n       3 boot-log-02.md\n       3 boot-log-03.md", 0],
  ["git log --oneline -5 && git status --short", "4f1c2aa Explain the choice in plain words", 0],
  ["make -j8 mm/ 2>&1 | tee build.log", "mm/oom_kill.c:431: error: expected ';' before 'return'\nmake: *** [mm/oom_kill.o] Error 1", 1],
];
async function seedToolCommands(baseDir: string): Promise<void> {
  const database = new NodeSqlite.DatabaseSync(NodePath.join(baseDir, "userdata", "statev2.sqlite"), { timeout: 30_000 });
  try {
    type Row = { turn_item_id: string; payload_json: string; ordinal: number };
    const find = () =>
      database
        .prepare("SELECT turn_item_id, payload_json, ordinal FROM orchestration_v2_projection_turn_items WHERE thread_id = 'quieter-oom' AND type = 'assistant_message' ORDER BY ordinal DESC LIMIT 1")
        .get() as Row | undefined;
    let answer = find();
    for (let i = 0; answer === undefined && i < 60; i += 1) {
      await delay(1_000);
      answer = find();
    }
    if (answer === undefined) throw new Error("the imported answer is missing");
    const { messageId: _messageId, text: _text, streaming: _streaming, context: _context, ...base } = JSON.parse(answer.payload_json) as Record<string, unknown>;
    const insert = database.prepare(
      "INSERT OR REPLACE INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at, payload_json) VALUES (?, 'quieter-oom', NULL, NULL, NULL, NULL, NULL, ?, 'command_execution', ?, ?, ?)",
    );
    const place = database.prepare("INSERT OR REPLACE INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal) VALUES ('quieter-oom', ?, ?)");
    const last = answer.ordinal + SHOWCASE_COMMANDS.length;
    database.exec("BEGIN IMMEDIATE");
    place.run(answer.turn_item_id, last);
    database
      .prepare("UPDATE orchestration_v2_projection_turn_items SET ordinal = ?, payload_json = json_set(payload_json, '$.ordinal', ?) WHERE turn_item_id = ?")
      .run(last, last, answer.turn_item_id);
    for (const [index, [input, output, exitCode]] of SHOWCASE_COMMANDS.entries()) {
      const id = `showcase-command-${index}`;
      const ordinal = answer.ordinal + index;
      const status = exitCode === 0 ? "completed" : "failed";
      const payload = { ...base, id, ordinal, status, type: "command_execution", input, output, exitCode };
      insert.run(id, ordinal, status, String(base.updatedAt), JSON.stringify(payload));
      place.run(id, ordinal);
    }
    database.exec("COMMIT");
    NodeProcess.stdout.write(`showcase tool commands seeded at ${answer.ordinal}\n`);
  } catch (error) {
    NodeProcess.stdout.write(`showcase tool commands not seeded: ${String(error)}\n`);
  } finally {
    database.close();
  }
}

// Capture-only (batch-d4000a): one made-up GitHub for all fixture servers of this run.
const GITHUB_SCENES = /(?:^| )(?:issue|pull|pr-|source-control-|settings-source-control)/;
let captureGitHubSocket: Promise<string> | null = null;
function captureGitHub(): Promise<string> {
  captureGitHubSocket ??= (async () => {
    const socketPath = `/tmp/lecturn-gh-${NodeProcess.pid}.sock`;
    const server = await startCaptureGitHub(socketPath, (line) => NodeProcess.stdout.write(`${line}\n`));
    server.unref();
    return socketPath;
  })();
  return captureGitHubSocket;
}
/** An approval that waits in the pocket thread of the first server. */
async function seedApproval(baseDir: string): Promise<void> {
  await seedCaptureRows("approval", baseDir, "pocket-command-center", (database, last) => {
    const { messageId: _messageId, text: _text, streaming: _streaming, context: _context, ...base } = JSON.parse(last.payload_json) as Record<string, unknown>;
    const at = String(base.updatedAt);
    const ordinal = last.ordinal + 1;
    const id = "capture-approval";
    const request = { id, nodeId: `${id}-node`, providerTurnId: null, nativeRequestRef: null, kind: "command", status: "pending", responseCapability: { type: "live", providerSessionId: "capture-session" }, createdAt: at, resolvedAt: null };
    insertCaptureRow(database, "orchestration_v2_projection_runtime_requests", {
      runtime_request_id: id, thread_id: last.thread_id, node_id: request.nodeId, kind: request.kind, status: request.status, created_at: at, payload_json: JSON.stringify(request),
    });
    insertCaptureRow(database, "orchestration_v2_projection_turn_items", {
      turn_item_id: `${id}-item`, thread_id: last.thread_id, ordinal, type: "approval_request", status: "waiting", updated_at: at,
      payload_json: JSON.stringify({ ...base, id: `${id}-item`, ordinal, status: "waiting", completedAt: null, type: "approval_request", requestId: id, requestKind: "command", prompt: "pnpm handoff push --all --to moonbase", reason: "The handoff leaves this machine." }),
    });
    insertCaptureRow(database, "orchestration_v2_turn_item_positions", { thread_id: last.thread_id, turn_item_id: `${id}-item`, ordinal });
  });
}
/** A command that still runs after the answer of the snoozed penguin thread: both rows at the end of the feed. */
async function seedStatusRows(baseDir: string): Promise<void> {
  // The recovery at startup would cancel the running command.
  await delay(15_000);
  await seedCaptureRows("status rows", baseDir, "patient-penguins", (database, last) => {
    const { messageId: _messageId, text: _text, streaming: _streaming, context: _context, ...base } = JSON.parse(last.payload_json) as Record<string, unknown>;
    const at = String(base.updatedAt);
    const runId = "capture-status-run";
    const request = database.prepare("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'user_message' LIMIT 1").get(last.thread_id) as { payload_json: string };
    const run = {
      id: runId, threadId: last.thread_id, ordinal: 1, status: "completed", userMessageId: (JSON.parse(request.payload_json) as { messageId: string }).messageId,
      providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "gpt-5.4" }, providerThreadId: null, rootNodeId: null, activeAttemptId: null,
      requestedAt: at, startedAt: at, completedAt: at, checkpointId: null, contextHandoffId: null,
    };
    insertCaptureRow(database, "orchestration_v2_projection_runs", {
      run_id: runId, thread_id: last.thread_id, ordinal: 1, provider: "codex", provider_thread_id: null, status: run.status, requested_at: at, completed_at: at, payload_json: JSON.stringify(run),
    });
    database.prepare("UPDATE orchestration_v2_projection_turn_items SET run_id = ?, payload_json = json_set(payload_json, '$.runId', ?) WHERE thread_id = ?").run(runId, runId, last.thread_id);
    // Capture-only (batch-d4000a): two files the run changed, for the card under the answer.
    database.prepare("UPDATE orchestration_v2_projection_messages SET run_id = ?, payload_json = json_set(payload_json, '$.runId', ?) WHERE thread_id = ?").run(runId, runId, last.thread_id);
    const checkpoint = {
      id: "capture-checkpoint", threadId: last.thread_id, scopeId: "capture-scope", runId, nodeId: "capture-scope-node", parentCheckpointId: null, ordinalWithinScope: 1, appRunOrdinal: 1,
      ref: "refs/lecturn/capture", status: "ready", capturedAt: at,
      files: [{ path: "kernel/sched/trace.c", kind: "modified", additions: 42, deletions: 7 }, { path: "docs/delayed-work.md", kind: "added", additions: 18, deletions: 0 }],
    };
    insertCaptureRow(database, "orchestration_v2_projection_checkpoints", {
      checkpoint_id: checkpoint.id, thread_id: last.thread_id, scope_id: checkpoint.scopeId, run_id: runId, node_id: checkpoint.nodeId, parent_checkpoint_id: null,
      ordinal_within_scope: 1, app_run_ordinal: 1, status: "ready", captured_at: at, payload_json: JSON.stringify(checkpoint),
    });
    const id = "capture-status-command";
    const ordinal = last.ordinal + 1;
    insertCaptureRow(database, "orchestration_v2_projection_turn_items", {
      turn_item_id: id, thread_id: last.thread_id, run_id: runId, node_id: null, ordinal, type: "command_execution", status: "running", updated_at: at,
      payload_json: JSON.stringify({ ...base, id, runId, ordinal, status: "running", completedAt: null, type: "command_execution", title: "Watch the scheduler trace", input: "make trace-watch", output: "" }),
    });
    insertCaptureRow(database, "orchestration_v2_turn_item_positions", { thread_id: last.thread_id, turn_item_id: id, ordinal });
  });
}
/** Turns the settled thread of Kernel Cabin into the home of a Lead; the shell list is read at startup, so the server is down meanwhile. */
async function seedSquireHome(baseDir: string, whileDown: () => Promise<void>): Promise<void> {
  await seedCaptureRows("Squire home", baseDir, "quieter-oom", async (database, last) => {
    await whileDown();
    const at = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const project = (database.prepare("SELECT json_extract(payload_json, '$.projectId') AS id FROM orchestration_v2_projection_threads WHERE thread_id = ?").get(last.thread_id) as { id: string }).id;
    insertCaptureRow(database, "squire", {
      id: "showcase-squire", role: "lead", name: "Percival", lifecycle: "ready", home_generation: 1, home_thread_id: last.thread_id, home_project_id: project,
      provider_instance_id: "codex", model_selection_json: JSON.stringify({ instanceId: "codex", model: "gpt-5.4" }), summary_model_selection_json: null,
      brief: "Keep the kernel threads moving.", status: "active", events_json: "{}", permissions_json: JSON.stringify({ manageSquires: "recommend" }), budgets_json: "{}",
      undo_window_seconds: 10, digest_json: null, onboarded_at: at, companion_json: JSON.stringify({ palette: "gold", equipment: "armillary" }), revision: 1, created_at: at, updated_at: at, timezone: "Europe/Berlin",
    });
    database
      .prepare("UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.squire', json(?), '$.title', 'Percival', '$.settledOverride', NULL, '$.settledAt', NULL) WHERE thread_id = ?")
      .run(JSON.stringify({ squireId: "showcase-squire", role: "home" }), last.thread_id);
  });
}

// Capture-only (batch-e41a7c): V2 rows for scenes the V1 fixture cannot express.
type CaptureItem = { thread_id: string; turn_item_id: string; payload_json: string; ordinal: number };
function insertCaptureRow(database: NodeSqlite.DatabaseSync, table: string, row: Record<string, string | number | null>): void {
  const known = new Set((database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
  const names = Object.keys(row).filter((name) => known.has(name));
  database.prepare(`INSERT OR REPLACE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((name) => row[name] ?? null));
}
async function seedCaptureRows(
  label: string,
  baseDir: string,
  threadId: string,
  write: (database: NodeSqlite.DatabaseSync, last: CaptureItem) => Promise<void> | void,
): Promise<void> {
  const database = new NodeSqlite.DatabaseSync(NodePath.join(baseDir, "userdata", "statev2.sqlite"), { timeout: 30_000 });
  try {
    let last: CaptureItem | undefined;
    for (let i = 0; last === undefined && i < 60; i += 1) {
      if (i > 0) await delay(1_000);
      last = database
        .prepare("SELECT thread_id, turn_item_id, payload_json, ordinal FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'assistant_message' ORDER BY ordinal DESC LIMIT 1")
        .get(threadId) as CaptureItem | undefined;
    }
    if (last === undefined) throw new Error("the imported answer is missing");
    await write(database, last);
    NodeProcess.stdout.write(`showcase ${label} seeded\n`);
  } catch (error) {
    NodeProcess.stdout.write(`showcase ${label} not seeded: ${String(error)}\n`);
  } finally {
    database.close();
  }
}
const CAPTURE_QUESTIONS = [
  {
    id: "shell",
    header: "Shell",
    question: "Which shell should paint first? The notes are in [README.md](README.md).",
    options: [
      { label: "Static shell", description: "Header and navigation only", preview: "```tsx\n<Shell>\n  <Header />\n  <Suspense fallback={<Rows count={8} />}>\n    <Feed />\n  </Suspense>\n</Shell>\n```" },
      { label: "Streamed shell", description: "Header, navigation and the first rows", preview: "First byte in **80 ms**\nRows follow in order\n\n- keeps scroll position\n- needs one more boundary" },
      { label: "Keep it as it is", description: "No change to the first paint" },
    ],
    multiSelect: false,
  },
];
async function seedQuestion(
  baseDir: string,
  threadId = "streaming-shell",
  questions: ReadonlyArray<Record<string, unknown>> = CAPTURE_QUESTIONS,
): Promise<void> {
  const key = threadId === "streaming-shell" ? "capture-question" : `capture-question-${threadId}`;
  await seedCaptureRows("question", baseDir, threadId, (database, last) => {
    const { messageId: _messageId, text: _text, streaming: _streaming, context: _context, ...base } = JSON.parse(last.payload_json) as Record<string, unknown>;
    const at = String(base.updatedAt);
    const ordinal = last.ordinal + 1;
    insertCaptureRow(database, "orchestration_v2_projection_runtime_requests", {
      runtime_request_id: key, thread_id: last.thread_id, node_id: `${key}-node`, kind: "user_input",
      status: "pending", created_at: at,
      payload_json: JSON.stringify({
        id: key, nodeId: `${key}-node`, providerTurnId: null, nativeRequestRef: null, kind: "user_input",
        status: "pending", responseCapability: { type: "message" }, createdAt: at, resolvedAt: null,
      }),
    });
    insertCaptureRow(database, "orchestration_v2_projection_turn_items", {
      turn_item_id: `${key}-item`, thread_id: last.thread_id, ordinal, type: "user_input_request", status: "waiting", updated_at: at,
      payload_json: JSON.stringify({ ...base, id: `${key}-item`, ordinal, status: "waiting", completedAt: null, type: "user_input_request", requestId: key, questions, responseMode: "message" }),
    });
    insertCaptureRow(database, "orchestration_v2_turn_item_positions", { thread_id: last.thread_id, turn_item_id: `${key}-item`, ordinal });
  });
}

// Capture-only (batch-b2da7f): V2 rows for the sheet, steer, app card and secret scenes.
async function seedB2daRows(baseDir: string): Promise<void> {
  captureWorkspace = NodePath.join(baseDir, "workspace", "lecturn");
  type Payload = Record<string, unknown>;
  const parts = (last: CaptureItem) => {
    const { messageId: _messageId, text: _text, streaming: _streaming, context: _context, ...base } = JSON.parse(last.payload_json) as Payload;
    return { base, at: String(base.updatedAt) };
  };
  const before = (at: string, seconds: number) => new Date(Date.parse(at) - seconds * 1_000).toISOString();
  const putItem = (database: NodeSqlite.DatabaseSync, threadId: string, item: Payload) => {
    insertCaptureRow(database, "orchestration_v2_projection_turn_items", {
      turn_item_id: String(item.id), thread_id: threadId, run_id: (item.runId as string | null) ?? null, node_id: (item.nodeId as string | null) ?? null,
      ordinal: item.ordinal as number, type: String(item.type), status: String(item.status), updated_at: String(item.updatedAt), payload_json: JSON.stringify(item),
    });
    insertCaptureRow(database, "orchestration_v2_turn_item_positions", { thread_id: threadId, turn_item_id: String(item.id), ordinal: item.ordinal as number });
  };
  const selection = { instanceId: "codex", model: "gpt-5.4" };
  const putRun = (database: NodeSqlite.DatabaseSync, run: Payload) => {
    const payload: Payload = {
      providerInstanceId: "codex", modelSelection: selection, providerThreadId: null, rootNodeId: null, activeAttemptId: null,
      startedAt: null, completedAt: null, checkpointId: null, contextHandoffId: null, ...run,
    };
    insertCaptureRow(database, "orchestration_v2_projection_runs", {
      run_id: String(run.id), thread_id: String(run.threadId), ordinal: run.ordinal as number, provider: "codex", provider_thread_id: null,
      status: String(run.status), requested_at: String(run.requestedAt), completed_at: (payload.completedAt as string | null) ?? null, payload_json: JSON.stringify(payload),
    });
  };
  /** Moves the imported answer to the end of a finished run and leaves room for `room` items before it. */
  const claimRun = (database: NodeSqlite.DatabaseSync, last: CaptureItem, room: number) => {
    const { at } = parts(last);
    const runId = `capture-run-${last.thread_id}`;
    const rows = database
      .prepare("SELECT turn_item_id, type, payload_json, ordinal FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal")
      .all(last.thread_id) as Array<{ turn_item_id: string; type: string; payload_json: string; ordinal: number }>;
    const request = rows.find((row) => row.type === "user_message");
    putRun(database, {
      id: runId, threadId: last.thread_id, ordinal: 1, status: "completed", userMessageId: String((JSON.parse(request?.payload_json ?? "{}") as Payload).messageId ?? `${last.thread_id}-request`),
      requestedAt: before(at, 300), startedAt: before(at, 298), completedAt: at,
    });
    for (const row of rows) {
      const ordinal = row.turn_item_id === last.turn_item_id ? last.ordinal + room : row.ordinal;
      putItem(database, last.thread_id, { ...(JSON.parse(row.payload_json) as Payload), runId, ordinal });
    }
    return { runId, at };
  };
  if (captureWants(/device-approval/)) {
    // A synthetic device that waits for approval; its credential opens nothing after the run.
    const database = new NodeSqlite.DatabaseSync(NodePath.join(baseDir, "userdata", "statev2.sqlite"), { timeout: 30_000 });
    try {
      insertCaptureRow(database, "auth_pairing_links", {
        id: "capture-device", credential: "capture-device-credential", method: "one-time-token", scopes: JSON.stringify(["orchestration:read"]),
        subject: "capture-device", label: null, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 6 * 3_600_000).toISOString(),
        consumed_at: null, revoked_at: null, proof_key_thumbprint: "Kq3vT8xWcapturedevice0000000000000000000000",
        requires_connect_approval: 1, connect_denied: 0, requested_client_json: JSON.stringify({ label: "Alex's iPad", deviceType: "tablet", os: "iPadOS", browser: "Safari", ipAddress: "203.0.113.7" }),
      });
      NodeProcess.stdout.write("showcase device approval seeded\n");
    } catch (error) {
      NodeProcess.stdout.write(`showcase device approval not seeded: ${String(error)}\n`);
    } finally {
      database.close();
    }
  }
  if (captureWants(/steer-/)) {
    await seedCaptureRows("steer", baseDir, "steer-tour", (database, last) => {
      const { runId, at } = claimRun(database, last, 5);
      const { base } = parts(last);
      const request = JSON.parse((database.prepare("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = 'steer-tour' AND type = 'user_message' LIMIT 1").get() as { payload_json: string }).payload_json) as Payload;
      const command = (index: number, input: string, seconds: number): Payload => ({
        ...base, id: `capture-steer-${index}`, runId, ordinal: last.ordinal + index, status: "completed", type: "command_execution", input, output: "ok", exitCode: 0,
        startedAt: before(at, seconds), completedAt: before(at, seconds - 20), updatedAt: before(at, seconds - 20),
      });
      putItem(database, "steer-tour", command(0, "pnpm handoff check moonbase", 280));
      putItem(database, "steer-tour", command(1, "pnpm handoff check suspense", 220));
      putItem(database, "steer-tour", {
        ...request, id: "capture-steer-message", messageId: "capture-steer-message", runId, ordinal: last.ordinal + 2, inputIntent: "steer",
        text: "Skip the network test, it is slow today.", attachments: [], startedAt: before(at, 180), completedAt: before(at, 180), updatedAt: before(at, 180),
      });
      putItem(database, "steer-tour", command(3, "pnpm handoff check cabin", 140));
      putItem(database, "steer-tour", command(4, "pnpm handoff report", 60));
    });
  }
  if (captureWants(/mcp-card/)) {
    await seedCaptureRows("app card", baseDir, "mcp-tour", (database, last) => {
      const { runId } = claimRun(database, last, 1);
      const { base } = parts(last);
      putItem(database, "mcp-tour", {
        ...base, id: "capture-mcp", runId, ordinal: last.ordinal, status: "completed", type: "dynamic_tool", toolName: "show_board", input: { board: "release" },
        output: {
          lecturnMcpApp: { attachmentId: "capture-board", server: "Release board", tool: "show_board", resourceUri: "ui://board/release" },
          result: { content: [{ type: "text", text: "Three releases: web 2.4, desktop 2.4, mobile 2.5 (in review)." }] },
        },
      });
    });
  }
  if (captureWants(/secret-/)) {
    await seedCaptureRows("secret request", baseDir, "secret-tour", (database, last) => {
      const { base } = parts(last);
      putItem(database, "secret-tour", {
        ...base, id: "capture-secret", nodeId: "capture-secret-node", ordinal: last.ordinal + 1, status: "waiting", completedAt: null, type: "secret_request",
        label: "Registry token", reason: "Publishes the preview package. The token stays on this machine.", placeholder: "Registry token", secretStatus: "pending",
      });
    });
  }
  if (captureWants(/question-tall/)) {
    const options = ["One machine first", "All machines at once", "Only machines without a running command", "Only machines on the office network", "Every machine except the build host", "The newest machines first", "The oldest machines first", "Wait for the weekend"];
    await seedQuestion(baseDir, "tall-question", [
      {
        id: "rollout", header: "Rollout",
        question: "Which machines get the new handoff first? A handoff keeps the terminal, the diff and the scroll position, and a machine that runs a command joins after the command ends.",
        options: options.map((label, index) => ({ label, description: `Takes about ${index + 2} days and keeps the old handoff for the other machines` })),
        multiSelect: true,
      },
    ]);
  }
  if (captureWants(/thread-prs|queue-sheet|agents-sheet|work-sheet/)) {
    await seedCaptureRows("sheets", baseDir, "sheet-tour", (database, last) => {
      const { runId, at } = claimRun(database, last, 0);
      for (let i = 1; i <= 12; i += 1) {
        const id = `capture-queued-${i}`;
        const created = before(at, -60 * i);
        insertCaptureRow(database, "orchestration_v2_projection_messages", {
          message_id: `${id}-message`, thread_id: "sheet-tour", run_id: id, node_id: null, role: "user", streaming: 0, created_at: created, updated_at: created,
          payload_json: JSON.stringify({
            createdBy: "user", creationSource: "web", id: `${id}-message`, threadId: "sheet-tour", runId: id, nodeId: null, role: "user",
            text: `Part ${i}: move the handoff of machine ${i}, then report the time it took.`, attachments: [], streaming: false, createdAt: created, updatedAt: created,
          }),
        });
        putRun(database, { id, threadId: "sheet-tour", ordinal: i + 1, status: "queued", queuePosition: i, queueHeld: true, userMessageId: `${id}-message`, requestedAt: created });
      }
      for (let i = 1; i <= 14; i += 1) {
        const id = `capture-agent-${i}`;
        const status = i % 5 === 0 ? "failed" : "completed";
        insertCaptureRow(database, "orchestration_v2_projection_subagents", {
          subagent_id: id, thread_id: "sheet-tour", run_id: runId, parent_node_id: "capture-agents-node", provider: "codex", provider_thread_id: null, child_thread_id: null,
          origin: "provider_native", status, started_at: before(at, 290 - i), completed_at: before(at, 200 - i * 5), updated_at: before(at, 200 - i * 5),
          payload_json: JSON.stringify({
            id, threadId: "sheet-tour", runId, parentNodeId: "capture-agents-node", origin: "provider_native", createdBy: "agent", driver: "codex", providerInstanceId: "codex",
            providerThreadId: null, childThreadId: null, nativeTaskRef: null, prompt: `Check the handoff of machine ${i}.`, title: `Check machine ${i}`, model: "gpt-5.4", status,
            result: status === "failed" ? "The machine did not answer." : `Machine ${i} is ready.`, startedAt: before(at, 290 - i), completedAt: before(at, 200 - i * 5), updatedAt: before(at, 200 - i * 5),
          }),
        });
      }
    });
  }
}

let relaunchPairingUrls: (() => Promise<ReadonlyArray<string>>) | null = null;

export async function issuePairingCredential(baseDir: string): Promise<string> {
  const output = await commandOutput(
    "node",
    // Outlives a slow first launch; the default five minutes can lapse before the
    // app first runs JS, and it then retries a rejected credential forever.
    [
      "apps/server/src/bin.ts",
      "auth",
      "pairing",
      "create",
      "--base-dir",
      baseDir,
      "--ttl",
      "1h",
      "--json",
    ],
    { env: { ...NodeProcess.env, NO_COLOR: "1" } },
  );
  return parsePairingCredentialOutput(output);
}

export function buildShowcasePairingUrl(host: string, port: number, credential: string): string {
  const url = new URL(`http://${host}:${port}/`);
  url.hash = new URLSearchParams([["token", credential]]).toString();
  return url.toString();
}

export function encodeAndroidPairingUrls(pairingUrls: ReadonlyArray<string>): string {
  return `json-uri:${encodeURIComponent(JSON.stringify(pairingUrls))}`;
}

function startMetro(config: ShowcaseConfig): NodeChildProcess.ChildProcess {
  return spawnProcess(
    "pnpm",
    ["exec", "expo", "start", "--dev-client", "--port", String(config.metroPort)],
    {
      cwd: MOBILE_ROOT,
      env: {
        ...MOBILE_BUILD_ENV,
        // Each lazy chunk is its own Metro graph, built on demand while the app
        // starts, which starves the showcase servers on a small CI host.
        EXPO_NO_METRO_LAZY: "1",
        EXPO_PUBLIC_SHOWCASE: "1",
      },
    },
  );
}

async function fetchMetroManifest(
  platform: ShowcaseDevice["platform"],
  host: string,
  config: ShowcaseConfig,
  timeoutMs: number,
): Promise<unknown> {
  const manifest = await commandOutput("curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--max-time",
    String(timeoutMs / 1_000),
    "--header",
    "accept: application/expo+json,application/json",
    "--header",
    `expo-platform: ${platform}`,
    `http://${host}:${config.metroPort}/`,
  ]);
  return JSON.parse(manifest);
}

export function manifestBundleUrl(manifest: unknown): string {
  const url = (manifest as { readonly launchAsset?: { readonly url?: unknown } } | null)
    ?.launchAsset?.url;
  if (typeof url !== "string" || url.length === 0) {
    throw new Error("Metro manifest has no launch asset URL.");
  }
  return url;
}

// Warms the bundle URL the dev client actually loads. Metro builds a separate
// graph for any other query, which the device would then wait on.
async function warmMetroBundle(
  platform: ShowcaseDevice["platform"],
  host: string,
  config: ShowcaseConfig,
): Promise<void> {
  const url = manifestBundleUrl(await fetchMetroManifest(platform, host, config, 120_000));
  await runCommand("curl", ["--fail", "--silent", "--show-error", "--output", "/dev/null", url]);
}

// The dev launcher gives up after two 10s manifest requests. A freshly booted
// simulator can starve Metro for minutes, so launch once Metro answers quickly.
async function waitForResponsiveMetro(host: string, config: ShowcaseConfig): Promise<void> {
  if (IOS_RELEASE) return;
  const deadline = Date.now() + 600_000;
  while (
    !(await fetchMetroManifest("ios", host, config, 5_000).then(
      () => true,
      () => false,
    ))
  ) {
    if (Date.now() > deadline) {
      throw new Error("Metro did not answer a manifest request within 5s for 10 minutes.");
    }
    await delay(5_000);
  }
}

async function buildIos(): Promise<string> {
  const derivedData = NodePath.join(MOBILE_ROOT, ".showcase/ios-derived-data");
  const started = Date.now();
  await runCommand("bash", ["scripts/capture-intel.sh"], { cwd: REPO_ROOT });
  // Capture-only: a runner can lose its network for a moment; prebuild then ends without the workspace.
  for (let round = 1; round <= 4; round += 1) {
    await runCommand("pnpm", ["exec", "expo", "prebuild", "--clean", "--platform", "ios"], {
      cwd: MOBILE_ROOT,
      env: MOBILE_BUILD_ENV,
    }).catch((error: unknown) => NodeProcess.stdout.write(`G1 prebuild ${round}: ${String(error).slice(0, 200)}\n`));
    if (await NodeFSP.access(NodePath.join(MOBILE_ROOT, "ios/Lecturn.xcworkspace")).then(() => true, () => false)) break;
    NodeProcess.stdout.write(`G1 prebuild ${round} left no workspace, again in 60 s\n`);
    await delay(60_000);
  }
  // Capture-only: which Expo packages still link a prebuilt framework, and how long each part takes.
  const pods = await NodeFSP.readFile(NodePath.join(MOBILE_ROOT, "ios/Pods/Pods.xcodeproj/project.pbxproj"), "utf8").catch(() => "");
  const switches = [...new Set(pods.match(/\[Expo\] Switch \w+ XCFramework/g) ?? [])].sort();
  NodeProcess.stdout.write(`G1 prebuild and pods ${Math.round((Date.now() - started) / 1000)}s; ${switches.length} XCFramework switches: ${switches.map((name) => name.split(" ")[2]).join(" ")}\n`);
  const compiling = Date.now();
  await runCommand(
    "xcodebuild",
    [
      "-workspace",
      NodePath.join(MOBILE_ROOT, "ios/Lecturn.xcworkspace"),
      "-scheme",
      "Lecturn",
      "-configuration",
      IOS_RELEASE ? "Release" : "Debug",
      "-sdk",
      "iphonesimulator",
      "-derivedDataPath",
      derivedData,
      "-quiet",
      `ARCHS=${IOS_SIMULATOR_ARCH}`,
      "ONLY_ACTIVE_ARCH=YES",
      "build",
    ],
    { cwd: MOBILE_ROOT, env: MOBILE_BUILD_ENV },
  );
  NodeProcess.stdout.write(`G1 xcodebuild ${Math.round((Date.now() - compiling) / 1000)}s\n`);
  return IOS_APP_PATH;
}

async function buildAndroid(abis: ReadonlyArray<string>): Promise<string> {
  await runCommand("pnpm", ["exec", "expo", "prebuild", "--clean", "--platform", "android"], {
    cwd: MOBILE_ROOT,
    env: MOBILE_BUILD_ENV,
  });
  await runCommand(
    "./gradlew",
    [
      "app:assembleDebug",
      ...(abis.length > 0 ? [`-PreactNativeArchitectures=${abis.join(",")}`] : []),
    ],
    {
      cwd: NodePath.join(MOBILE_ROOT, "android"),
      env: MOBILE_BUILD_ENV,
    },
  );
  return ANDROID_APK_PATH;
}

async function existingArtifact(path: string): Promise<string | null> {
  return await NodeFSP.access(path).then(
    () => path,
    () => null,
  );
}

interface SimctlDevice {
  readonly name: string;
  readonly udid: string;
  readonly state: "Booted" | "Shutdown" | string;
  readonly isAvailable: boolean;
}

async function findIosSimulator(name: string): Promise<SimctlDevice | null> {
  const parsed = JSON.parse(
    await commandOutput("xcrun", ["simctl", "list", "devices", "available", "-j"]),
  ) as {
    readonly devices: Readonly<Record<string, ReadonlyArray<SimctlDevice>>>;
  };
  const candidates = Object.entries(parsed.devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([, devices]) => devices)
    .filter((device) => device.isAvailable && device.name === name);
  return candidates.at(-1) ?? null;
}

async function ensureIosSimulator(device: ShowcaseIosDevice): Promise<{
  readonly simulator: SimctlDevice;
  readonly createdByRunner: boolean;
}> {
  const existing = await findIosSimulator(device.simulator);
  if (existing) return { simulator: existing, createdByRunner: false };
  if (!device.simulatorDeviceType) {
    throw new Error(
      `iOS simulator '${device.simulator}' is not installed and has no simulatorDeviceType configured.`,
    );
  }
  const udid = (
    await commandOutput("xcrun", ["simctl", "create", device.simulator, device.simulatorDeviceType])
  ).trim();
  if (!udid) throw new Error(`Could not create iOS simulator '${device.simulator}'.`);
  return {
    simulator: {
      name: device.simulator,
      udid,
      state: "Shutdown",
      isAvailable: true,
    },
    createdByRunner: true,
  };
}

async function iosSimulatorDataPath(udid: string): Promise<string> {
  const parsed = JSON.parse(await commandOutput("xcrun", ["simctl", "list", "devices", "-j"])) as {
    readonly devices: Readonly<
      Record<string, ReadonlyArray<SimctlDevice & { readonly dataPath: string }>>
    >;
  };
  const dataPath = Object.values(parsed.devices)
    .flat()
    .find((device) => device.udid === udid)?.dataPath;
  if (!dataPath) throw new Error(`Could not resolve the data path of iOS simulator ${udid}.`);
  return dataPath;
}

// Apple Intelligence posts persistent first-boot banners; mark readiness and clear queued CoreFollowUp notices.
async function suppressIosSystemFollowUps(udid: string): Promise<void> {
  const dataPath = await iosSimulatorDataPath(udid);
  const preferences = NodePath.join(dataPath, "Library/Preferences");
  await NodeFSP.mkdir(preferences, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(preferences, "com.apple.generativeexperiences.corefollowup.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>DateOfLastAppleIntelligenceReadinessCFU</key>
\t<date>2020-01-01T00:00:00Z</date>
</dict>
</plist>
`,
  );
  await NodeFSP.rm(NodePath.join(dataPath, "Library/CoreFollowUp"), {
    recursive: true,
    force: true,
  });
}

async function normalizeIosSimulator(appearance: ShowcaseAppearance, udid: string): Promise<void> {
  await runCommand("xcrun", ["simctl", "ui", udid, "appearance", appearance]);
  // Disable always-on dimming so lock-screen wake can distinguish off from fully lit.
  await runCommand("xcrun", [
    "simctl",
    "spawn",
    udid,
    "defaults",
    "write",
    "com.apple.springboard",
    "SBEnableAlwaysOn",
    "-bool",
    "false",
  ]);
  await runCommand("xcrun", [
    "simctl",
    "status_bar",
    udid,
    "override",
    "--time",
    "9:41",
    "--batteryState",
    "charged",
    "--batteryLevel",
    "100",
    "--wifiBars",
    "3",
    "--cellularBars",
    "4",
  ]);
}

// iPadOS 26 windowing forces fullscreen apps into portrait, defeating capture-build rotation.
async function ensureIosFullScreenAppsMode(udid: string): Promise<void> {
  const current = await commandOutput("xcrun", [
    "simctl",
    "spawn",
    udid,
    "defaults",
    "read",
    "com.apple.springboard",
    "SBChamoisWindowingEnabled",
  ]).catch(() => "");
  if (current.trim() === "0") return;
  // Fresh devices honor the Settings toggle only when all three keys are written.
  for (const key of [
    "SBChamoisWindowingEnabled",
    "SBMedusaMultitaskingEnabled",
    "SBFlexibleWindowingPreviouslyEnabledAutomaticStageCreation",
  ]) {
    await runCommand("xcrun", [
      "simctl",
      "spawn",
      udid,
      "defaults",
      "write",
      "com.apple.springboard",
      key,
      "-bool",
      "false",
    ]);
  }
  // New simulators require a reboot, not just SpringBoard restart, before windowing settings take effect.
  await runCommand("xcrun", ["simctl", "shutdown", udid]);
  await runCommand("xcrun", ["simctl", "boot", udid]);
  await runCommand("xcrun", ["simctl", "bootstatus", udid, "-b"]);
  const applied = await commandOutput("xcrun", [
    "simctl",
    "spawn",
    udid,
    "defaults",
    "read",
    "com.apple.springboard",
    "SBChamoisWindowingEnabled",
  ]).catch(() => "");
  if (applied.trim() !== "0") {
    throw new Error(`Simulator ${udid} did not switch to Full Screen Apps mode.`);
  }
}

async function iosAppContainer(udid: string): Promise<string> {
  return (
    await commandOutput("xcrun", ["simctl", "get_app_container", udid, ANDROID_PACKAGE, "data"])
  ).trim();
}

async function waitForIosShowcaseScene(
  udid: string,
  scene: ShowcaseScene,
  timeoutMs = 300_000,
): Promise<void> {
  const readyPath = NodePath.join(
    await iosAppContainer(udid),
    "Library/Caches",
    IOS_READY_FILENAME,
  );
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const readyScene = await NodeFSP.readFile(readyPath, "utf8").catch(() => "");
    if (readyScene.trim() === scene) return;
    await delay(500);
  }
  throw new Error(`iOS showcase scene '${scene}' did not render within ${timeoutMs}ms.`);
}

function iosAxe(): string {
  return NodeProcess.env.AXE_PATH ?? "axe";
}

async function iosDevLauncherVisible(udid: string): Promise<boolean> {
  const ui = await commandOutput(iosAxe(), ["describe-ui", "--udid", udid]).catch(() => "");
  return ui.includes("Enter URL manually");
}

/**
 * A bounded failure receipt for hosted runs, where the simulator is gone once
 * the job ends: what the screen showed, its accessibility tree, the app log,
 * and what the host was busy with.
 */
async function collectIosDiagnostics(udid: string, label: string): Promise<void> {
  const directory = NodeProcess.env.LECTURN_SHOWCASE_DIAGNOSTICS_DIR;
  if (!directory) return;
  await NodeFSP.mkdir(directory, { recursive: true });
  const record = async (file: string, output: Promise<string>) => {
    const text = await output.catch((error: unknown) => `failed: ${String(error)}`);
    await NodeFSP.writeFile(NodePath.join(directory, `${label}-${file}`), text.slice(-1_000_000));
  };
  await runCommand("xcrun", [
    "simctl",
    "io",
    udid,
    "screenshot",
    NodePath.join(directory, `${label}-screen.png`),
  ]).catch(() => undefined);
  await record("ui.json", commandOutput(iosAxe(), ["describe-ui", "--udid", udid]));
  await record(
    "app.log",
    commandOutput(
      "xcrun",
      [
        "simctl",
        "spawn",
        udid,
        "log",
        "show",
        "--last",
        "10m",
        "--style",
        "compact",
        "--predicate",
        'process == "Lecturn"',
      ],
      { maxBuffer: 256 * 1024 * 1024 },
    ),
  );
  await record("host.txt", commandOutput("ps", ["-axo", "pid,pcpu,rss,command", "-r"]));
}

// Error states a scene can settle on when a request timed out on a starved host.
const SHOWCASE_STALL_TEXTS = [
  "Reconnecting",
  "Could not check terminal access",
  "Review unavailable",
  "timed out after",
] as const;

export function showcaseStallText(accessibilityTree: string): string | null {
  return SHOWCASE_STALL_TEXTS.find((text) => accessibilityTree.includes(text)) ?? null;
}

async function iosStallText(udid: string, scene: ShowcaseScene): Promise<string | null> {
  // The lock screen is not the app, and an accessibility query there can
  // disturb the lit, locked state the capture needs.
  if (scene === "agent-activity") return null;
  const ui = await commandOutput(iosAxe(), ["describe-ui", "--udid", udid]).catch(() => "");
  return showcaseStallText(ui);
}

export function screenshotsMatch(first: Uint8Array, second: Uint8Array): boolean {
  const a = PNG.sync.read(Buffer.from(first));
  const b = PNG.sync.read(Buffer.from(second));
  if (a.width !== b.width || a.height !== b.height) return false;
  let differing = 0;
  let sampled = 0;
  for (let offset = 0; offset < a.data.length; offset += 4 * 97) {
    sampled += 1;
    const delta =
      Math.abs((a.data[offset] ?? 0) - (b.data[offset] ?? 0)) +
      Math.abs((a.data[offset + 1] ?? 0) - (b.data[offset + 1] ?? 0)) +
      Math.abs((a.data[offset + 2] ?? 0) - (b.data[offset + 2] ?? 0));
    if (delta > 48) differing += 1;
  }
  return differing / sampled < 0.005;
}

async function runAxe(udid: string, args: ReadonlyArray<string>): Promise<void> {
  // HID events sent right after the simulator settles are dropped without it.
  await runCommand(iosAxe(), [...args, "--udid", udid], {
    env: { ...NodeProcess.env, AXE_HID_STABILIZATION_MS: "3000" },
  }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        "The agent-activity scene drives the simulator with AXe. Install it with `brew tap cameroncooke/axe && brew install axe`, or set AXE_PATH.",
      );
    }
    throw error;
  });
}

async function iosSimulatorLocked(udid: string): Promise<boolean> {
  const state = await commandOutput("xcrun", [
    "simctl",
    "spawn",
    udid,
    "notifyutil",
    "-g",
    "com.apple.springboard.lockstate",
  ]).catch(() => "");
  return state.trim().endsWith(" 1");
}

// simctl has no notification privacy service; answer the staging app's prompt until ready.
async function allowIosNotificationsUntilReady(udid: string, ready: Promise<void>): Promise<void> {
  const state = { settled: false };
  const tapping = (async () => {
    while (!state.settled) {
      await runAxe(udid, ["tap", "--label", "Allow"]).catch(() => undefined);
      if (!state.settled) await delay(1_000);
    }
  })();
  try {
    await ready;
  } finally {
    state.settled = true;
    await tapping;
  }
}

async function presentIosLockScreen(udid: string): Promise<void> {
  // A wake press that lands after the display already lit unlocks the device
  // instead (hosted run 42429542509 captured the thread list), so verify the
  // device is still locked and present the lock screen again once if not.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await runAxe(udid, ["button", "lock"]);
    const deadline = Date.now() + 15_000;
    while (!(await iosSimulatorLocked(udid))) {
      if (Date.now() > deadline) throw new Error(`Simulator ${udid} did not lock.`);
      await delay(500);
    }
    const alert = showcaseAgentAlert();
    await new Promise<void>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        "xcrun",
        ["simctl", "push", udid, ANDROID_PACKAGE, "-"],
        { cwd: REPO_ROOT },
        (error) => (error ? reject(error) : resolve()),
      );
      child.stdin?.end(
        JSON.stringify({
          aps: { alert: { title: alert.title, body: alert.body }, sound: "default" },
        }),
      );
    });
    await wakeIosLockScreen(udid);
    // The first Live Activity on the lock screen asks to keep allowing them.
    await delay(2_000);
    await runAxe(udid, ["tap", "--label", "Allow"]).catch(() => undefined);
    if (await iosSimulatorLocked(udid)) return;
  }
  throw new Error(`Simulator ${udid} unlocked while presenting the lock screen.`);
}

/**
 * Press home only if screenshots prove the lock screen stayed dark; a lit
 * display would unlock instead. On a loaded host it can take seconds to light.
 */
async function wakeIosLockScreen(udid: string): Promise<void> {
  const probe = NodePath.join(NodeOS.tmpdir(), `lecturn-showcase-wake-${udid}.png`);
  const lit = async () => {
    await runCommand("xcrun", ["simctl", "io", udid, "screenshot", probe]);
    return !pngIsBlack(await NodeFSP.readFile(probe));
  };
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      for (let check = 0; check < 4; check += 1) {
        await delay(2_000);
        if (await lit()) return;
      }
      await runAxe(udid, ["button", "home"]);
    }
    throw new Error(`Simulator ${udid} lock screen stayed dark.`);
  } finally {
    await NodeFSP.rm(probe, { force: true });
  }
}

function pngIsBlack(bytes: Uint8Array): boolean {
  const { data } = PNG.sync.read(Buffer.from(bytes));
  for (let offset = 0; offset < data.length; offset += 4 * 997) {
    if ((data[offset] ?? 0) > 8 || (data[offset + 1] ?? 0) > 8 || (data[offset + 2] ?? 0) > 8) {
      return false;
    }
  }
  return true;
}

async function unlockIosSimulator(udid: string): Promise<void> {
  await runAxe(udid, ["button", "home"]);
  await delay(2_000);
  await runAxe(udid, ["button", "home"]);
}

function showcaseAgentAlert(): { readonly title: string; readonly body: string } {
  const thread = SHOWCASE_THREADS.find((candidate) => candidate.id === "pocket-command-center");
  const project = SHOWCASE_PROJECTS.find((candidate) => candidate.id === thread?.projectId);
  if (!thread || !project) throw new Error("The showcase fixture lost its agent-activity thread.");
  return { title: thread.title, body: `Approval: ${project.title}` };
}

async function captureIos(
  capture: ShowcaseCapture & { readonly device: ShowcaseIosDevice },
  appPath: string | null,
  outputDirectory: string,
  config: ShowcaseConfig,
  metroHost: string,
  issuePairingUrls: () => Promise<ReadonlyArray<string>>,
  registerCleanup: (cleanup: IosCaptureCleanup) => void,
): Promise<void> {
  const { simulator, createdByRunner } = await ensureIosSimulator(capture.device);
  const startedByRunner = simulator.state !== "Booted";
  registerCleanup({ udid: simulator.udid, startedByRunner, createdByRunner });
  if (!startedByRunner) {
    await runCommand("xcrun", ["simctl", "shutdown", simulator.udid]);
  }
  await suppressIosSystemFollowUps(simulator.udid);
  await runCommand("xcrun", ["simctl", "boot", simulator.udid]);
  await runCommand("xcrun", ["simctl", "bootstatus", simulator.udid, "-b"]);
  if (capture.device.orientation === "landscape") {
    await ensureIosFullScreenAppsMode(simulator.udid);
  }
  if (capture.device.fold) {
    const command = NodeProcess.env.AGENT_DEVICE_PATH ?? "agent-device";
    const target = [
      "--platform",
      "ios",
      "--udid",
      simulator.udid,
      "--session",
      `showcase-${simulator.udid}`,
    ];
    await runCommand(command, ["open", ...target]);
    try {
      await runCommand(command, ["fold", capture.device.fold, ...target]);
    } finally {
      await runCommand(command, ["close", ...target]);
    }
  }
  await normalizeIosSimulator(capture.appearance, simulator.udid);
  if (appPath) {
    await runCommand("xcrun", ["simctl", "uninstall", simulator.udid, ANDROID_PACKAGE]).catch(
      () => undefined,
    );
    await runCommand("xcrun", ["simctl", "install", simulator.udid, appPath]);
  }
  if (NodeProcess.env.F9_SWITCHES) {
    // Capture-only (F9): which version of the changed files this part runs (captureSwitches.ts).
    const caches = NodePath.join(await iosAppContainer(simulator.udid), "Library/Caches");
    await NodeFSP.mkdir(caches, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(caches, "CaptureF9Switches"), NodeProcess.env.F9_SWITCHES);
    NodeProcess.stdout.write(`F9 SWITCHES ${NodeProcess.env.F9_SWITCHES}\n`);
  }

  const metroUrl = `http://${metroHost}:${config.metroPort}?${DEV_CLIENT_LAUNCH_FLAGS}`;
  const scenePath = NodePath.join(
    await iosAppContainer(simulator.udid),
    "Library/Caches/LecturnShowcaseScene",
  );
  const readyPath = NodePath.join(
    await iosAppContainer(simulator.udid),
    "Library/Caches",
    IOS_READY_FILENAME,
  );
  const firstScene = capture.scenes[0] ?? "threads";
  let iosStart: Awaited<ReturnType<typeof watchOpening>> = null; // Capture-only (F9): the timed start of the app
  const launchShowcaseApp = async (terminateRunningProcess: boolean, launchScene = firstScene) => {
    const pairingUrls = await issuePairingUrls();
    await waitForResponsiveMetro(metroHost, config);
    iosStart?.request(); // counts from the first launch; a later one is only noted
    await runCommand("xcrun", [
      "simctl",
      "launch",
      ...(terminateRunningProcess ? ["--terminate-running-process"] : []),
      simulator.udid,
      ANDROID_PACKAGE,
      "--initialUrl",
      metroUrl,
      "--showcasePairingUrl",
      JSON.stringify(pairingUrls),
      "--showcaseScene",
      launchScene,
      "--showcaseTheme",
      capture.theme,
      // Simulator rotation UI scripting needs Accessibility permission unavailable on CI.
      "--showcaseOrientation",
      capture.device.orientation ?? "portrait",
    ]);
  };
  // Capture-only (batch-93ac95 carryover): N Files-inspector open attempts, each from a fresh launch.
  const inspectorAttempts = Number(
    new RegExp(`(?:^|,)${capture.device.id}=(\\d+)`).exec(NodeProcess.env.LECTURN_SHOWCASE_INSPECTOR_ATTEMPTS ?? "")?.[1] ?? 0,
  );
  if (inspectorAttempts > 0) {
    type AxNode = Record<string, unknown>;
    type AxFrame = { x: number; y: number; width: number; height: number };
    const probeDir = NodePath.join(NodeProcess.env.LECTURN_SHOWCASE_DIAGNOSTICS_DIR ?? NodePath.join(outputDirectory, "probe"), "inspector", capture.device.id);
    await NodeFSP.mkdir(probeDir, { recursive: true });
    const log = (line: string) => NodeProcess.stdout.write(`INSPECTOR ${capture.device.id} ${line}\n`);
    const readUi = async () => {
      const raw = await commandOutput(iosAxe(), ["describe-ui", "--udid", simulator.udid]).catch(() => "");
      const nodes: AxNode[] = [];
      const walk = (node: unknown): void => {
        if (node === null || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const child of node) walk(child); return; }
        nodes.push(node as AxNode);
        for (const value of Object.values(node as AxNode)) if (typeof value === "object") walk(value);
      };
      try { walk(JSON.parse(raw)); } catch { /* not JSON */ }
      return { raw, nodes };
    };
    const text = (n: AxNode, key: string) => (typeof n[key] === "string" ? (n[key] as string) : "");
    const kind = (n: AxNode) => `${text(n, "type")} ${text(n, "role")}`;
    const filesButton = (nodes: AxNode[]) =>
      nodes.find((n) => text(n, "AXUniqueId") === "thread-right-files") ??
      nodes.find((n) => /Button/.test(kind(n)) && /^(?:Files|Open files)$/i.test(text(n, "AXLabel")));
    // Inspector content, not its header button: the pane's search field, refresh button or title.
    const inspectorMarker = (nodes: AxNode[]) =>
      nodes.find((n) => [text(n, "AXLabel"), text(n, "AXValue"), text(n, "title"), text(n, "placeholder")].some((v) => /^(?:Search files|Refresh files|Close inspector)$/i.test(v))) ??
      nodes.find((n) => text(n, "AXLabel") === "Files" && /Heading|StaticText/.test(kind(n)));
    const frameOf = (n: AxNode | undefined) => n?.frame as AxFrame | undefined;
    const sameFrame = (a?: AxFrame, b?: AxFrame) =>
      a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
    const shot = (name: string) =>
      runCommand("xcrun", ["simctl", "io", simulator.udid, "screenshot", NodePath.join(probeDir, `${name}.png`)]).catch(() => undefined);
    // A running app answers a new scene file at once; stop it first so "ready" means the new launch.
    const stopApp = () => runCommand("xcrun", ["simctl", "terminate", simulator.udid, ANDROID_PACKAGE]).catch(() => undefined);
    const launchInto = async (scene: string, terminate: boolean) => {
      if (terminate) await stopApp();
      await NodeFSP.rm(readyPath, { force: true });
      await NodeFSP.writeFile(scenePath, scene);
      await launchShowcaseApp(terminate, scene);
      const deadline = Date.now() + 900_000;
      let launchedAt = Date.now();
      let relaunches = 0;
      while (!(await waitForIosShowcaseScene(simulator.udid, scene as ShowcaseScene, 15_000).then(() => true, () => false))) {
        if (Date.now() > deadline) throw new Error(`inspector probe: '${scene}' did not render within 900000ms.`);
        const launcherGaveUp = await iosDevLauncherVisible(simulator.udid);
        if (relaunches < 4 && (launcherGaveUp || Date.now() - launchedAt > 300_000)) {
          relaunches += 1;
          await launchShowcaseApp(true, scene);
          launchedAt = Date.now();
        }
      }
      return relaunches;
    };
    const waitForInspector = async (timeoutMs: number) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const { nodes } = await readUi();
        const marker = inspectorMarker(nodes);
        if (marker) return { ms: Date.now() - start, marker: `${text(marker, "AXLabel") || text(marker, "AXValue")}|${kind(marker).trim()}` };
        await delay(300);
      }
      return null;
    };
    await launchInto("threads", false);
    const tally = { first: 0, afterRetry: 0, neverOpened: 0, noButton: 0 };
    for (let attempt = 1; attempt <= inspectorAttempts; attempt += 1) {
      const id = `a${attempt}`;
      const relaunches = await launchInto("thread", true);
      const readyAt = Date.now();
      const stall = await iosStallText(simulator.udid, "thread");
      // Present, enabled and at the same frame on two consecutive reads (header layout settled).
      let pre = await readUi();
      let button = filesButton(pre.nodes);
      for (let previous: AxFrame | undefined; Date.now() - readyAt < 30_000; ) {
        button = filesButton(pre.nodes);
        if (button && button.enabled !== false && sameFrame(previous, frameOf(button))) break;
        previous = frameOf(button);
        await delay(400);
        pre = await readUi();
      }
      button = filesButton(pre.nodes);
      const preMarker = inspectorMarker(pre.nodes);
      await NodeFSP.writeFile(NodePath.join(probeDir, `${id}-pre-ui.json`), pre.raw);
      await shot(`${id}-pre`);
      let preOpen = preMarker ? `y:${text(preMarker, "AXLabel") || text(preMarker, "AXValue")}` : "n";
      const pf = frameOf(button);
      if (preMarker && pf) {
        await runAxe(simulator.udid, ["tap", "-x", String(Math.round(pf.x + pf.width / 2)), "-y", String(Math.round(pf.y + pf.height / 2))]).catch(() => undefined);
        await delay(3_000);
        pre = await readUi();
        button = filesButton(pre.nodes);
        preOpen += inspectorMarker(pre.nodes) ? ":still-open" : ":closed";
      }
      const readyToTapMs = Date.now() - readyAt;
      const preLabels = new Set(pre.nodes.map((n) => text(n, "AXLabel")));
      const taps: string[] = [];
      let first: { ms: number; marker: string } | null = null;
      let opened: { ms: number; marker: string } | null = null;
      for (let tap = 0; tap < 3 && button !== undefined; tap += 1) {
        const target = tap === 0 ? button : filesButton((await readUi()).nodes);
        const f = frameOf(target);
        if (!f) { taps.push("lost"); break; }
        const sentAt = Date.now();
        const result = await runAxe(simulator.udid, ["tap", "-x", String(Math.round(f.x + f.width / 2)), "-y", String(Math.round(f.y + f.height / 2))]).then(() => "ok", (error: unknown) => `err:${String(error).slice(0, 80)}`);
        const tapMs = Date.now() - sentAt;
        opened = await waitForInspector(10_000);
        taps.push(`${result}/${tapMs}ms/${opened ? `open@${opened.ms}ms` : "miss"}`);
        if (tap === 0) first = opened;
        if (opened) break;
        const after = await readUi();
        await NodeFSP.writeFile(NodePath.join(probeDir, `${id}-miss${tap + 1}-ui.json`), after.raw);
        await shot(`${id}-miss${tap + 1}`);
        log(`${id} miss${tap + 1} new-labels=${JSON.stringify(after.nodes.map((n) => text(n, "AXLabel")).filter((l) => l && !preLabels.has(l)).slice(0, 15))}`);
      }
      await delay(1_500);
      const final = await readUi();
      const finalOpen = inspectorMarker(final.nodes) !== undefined;
      await NodeFSP.writeFile(NodePath.join(probeDir, `${id}-final-ui.json`), final.raw);
      await shot(`${id}-final`);
      if (!button) tally.noButton += 1;
      else if (first) tally.first += 1;
      else if (opened) tally.afterRetry += 1;
      else tally.neverOpened += 1;
      log(
        `ATTEMPT n=${attempt} launch=fresh relaunches=${relaunches} stall=${stall ?? "none"} button=${button ? "y" : "n"} frame=${JSON.stringify(frameOf(button) ?? null)} enabled=${String(button?.enabled ?? "?")} id=${button ? text(button, "AXUniqueId") || "-" : "-"} ready->tap=${readyToTapMs}ms preopen=${preOpen} ` +
          `first-tap=${first ? `y ${first.ms}ms` : "n"} retries=${Math.max(0, taps.length - 1)} taps=${JSON.stringify(taps)} marker=${JSON.stringify(opened?.marker ?? null)} final=${finalOpen ? "open" : "closed"}`,
      );
    }
    log(`SUMMARY attempts=${inspectorAttempts} opened-first-tap=${tally.first} opened-after-retry=${tally.afterRetry} never=${tally.neverOpened} no-button=${tally.noButton}`);
    await stopApp();
  }
  await NodeFSP.rm(readyPath, { force: true });
  await NodeFSP.writeFile(scenePath, firstScene);
  // Capture-only (batch-e41a7c): short lists show the on-screen keyboard although a hardware one is attached.
  if (capture.scenes.length < 40) {
    for (const domain of ["com.apple.keyboard.preferences", "com.apple.Preferences"]) {
      await runCommand("xcrun", ["simctl", "spawn", simulator.udid, "defaults", "write", domain, "AutomaticMinimizationEnabled", "-bool", "NO"]).catch(() => undefined);
    }
  }
  await quiet(); // Capture-only (F9): the simulator's own start is over
  iosStart = await watchOpening(simulator.udid, "start"); // Capture-only (F9): the pictures run before the launch
  await launchShowcaseApp(inspectorAttempts > 0);
  // Capture-only (batch-7c1d58): "*-large" scenes run at an accessibility text size.
  // The first scene always sets the size: the simulator keeps it from the previous appearance.
  let iosLarge: boolean | undefined;
  const iosTextSize = async (scene: string) => {
    if (scene.endsWith("-large") === iosLarge) return;
    iosLarge = scene.endsWith("-large");
    await runCommand("xcrun", ["simctl", "ui", simulator.udid, "content_size", iosLarge ? "accessibility-medium" : "large"]);
    await delay(3_000);
  };
  for (const [sceneIndex, iosShot] of capture.scenes.entries()) {
   const scene = showcaseBaseScene(iosShot);
   try {
    if (sceneIndex > 0) await NodeFSP.rm(readyPath, { force: true });
    await restoreCaptureWorkspace();
    const iosFresh = (scene as string) === "dpop-relaunch" || (scene as string) === "cold-start" || (sceneIndex > 0 && /~5\d\d$/.test(iosShot));
    let iosColdStart: Buffer | null = null;
    // Capture-only: this scene needs a new app process; end the old one before it can read the scene name.
    if (iosFresh) {
      const appPid = async () =>
        /^(\d+)\s.*$/m.exec(
          (await commandOutput("xcrun", ["simctl", "spawn", simulator.udid, "launchctl", "list"]))
            .split("\n")
            .filter((row) => row.includes(`UIKitApplication:${ANDROID_PACKAGE}[`))
            .join("\n"),
        )?.[1] ?? null;
      const before = await appPid();
      await runCommand("xcrun", ["simctl", "terminate", simulator.udid, ANDROID_PACKAGE]);
      const deadline = Date.now() + 60_000;
      while ((await appPid()) !== null) {
        if (Date.now() > deadline) throw new Error(`the app (pid ${before}) did not end`);
        await delay(1_000);
      }
      NodeProcess.stdout.write(`RELAUNCH ios old pid ${before} is gone\n`);
      await NodeFSP.rm(readyPath, { force: true });
    }
    // Capture-only (F9): "pr-diff~2NN", "thread~2NN" and "threads~2NN" are timed steps; each is left 30 s after the app
    // calls it ready. The first scene is timed from the launch of the app.
    // The first opening waits until the load of the simulator's start is gone, at most 15 minutes; the same on both sides.
    if (sceneIndex === 1 && /^pr-diff~2\d\d$/.test(iosShot)) await quiet(900_000);
    const opening = sceneIndex === 0 ? iosStart : /^(?:pr-diff|threads?)~2\d\d$/.test(iosShot) ? await watchOpening(simulator.udid, iosShot) : null;
    if (sceneIndex > 0) opening?.request();
    await NodeFSP.writeFile(scenePath, scene);
    if (iosFresh) await launchShowcaseApp(true, scene);
    if ((scene as string) === "cold-start") {
      const frame = NodePath.join(NodeOS.tmpdir(), `cold-start-${simulator.udid}.png`);
      iosColdStart = await captureColdStart(`${capture.device.id} ${capture.appearance}`, async () => {
        await runCommand("xcrun", ["simctl", "io", simulator.udid, "screenshot", frame]);
        return NodeFSP.readFile(frame);
      });
    }
    await iosTextSize(scene);
    const waitForScene = (timeoutMs?: number) => {
      const ready = waitForIosShowcaseScene(simulator.udid, scene, timeoutMs);
      return scene === "agent-activity"
        ? allowIosNotificationsUntilReady(simulator.udid, ready)
        : ready;
    };
    if (sceneIndex === 0) {
      // A first launch can strand itself (the dev launcher gives up on a slow manifest, or a slow
      // server spends the one-time pairing credential after the app's 10s timeout), and only a
      // relaunch with fresh credentials recovers. Killing a still-loading launch sends it back to
      // the launcher, so relaunch only once it has given up.
      const deadline = Date.now() + 900_000;
      let launchedAt = Date.now();
      let relaunches = 0;
      while (
        !(await waitForScene(15_000).then(
          () => true,
          () => false,
        ))
      ) {
        if (Date.now() > deadline) {
          throw new Error(`iOS showcase scene '${scene}' did not render within 900000ms.`);
        }
        const launcherGaveUp = await iosDevLauncherVisible(simulator.udid);
        const codeSpent = await pairingCodeRefused(launchedAt);
        if (relaunches < 4 && (launcherGaveUp || codeSpent || Date.now() - launchedAt > 300_000)) {
          relaunches += 1;
          NodeProcess.stdout.write(
            `Relaunching ${capture.device.id} (${launcherGaveUp ? "dev launcher gave up" : codeSpent ? "a server answered 401 to a pairing code, fresh codes" : "no scene after 5 minutes"}).\n`,
          );
          await launchShowcaseApp(true);
          launchedAt = Date.now();
        }
      }
      opening?.ready();
    } else {
      // A starved host can leave a scene undrawn or on a stall screen; re-entering
      // remounts it and retries. agent-activity stages a Live Activity, so it only waits.
      let reentries = 0;
      while (true) {
        const ready = await waitForScene(scene === "agent-activity" || iosFresh ? 300_000 : 120_000).then(
          () => true,
          () => false,
        );
        if (ready) opening?.ready();
        const stall = ready ? await iosStallText(simulator.udid, scene) : null;
        if (ready && stall === null) break;
        if (reentries === 2 || scene === "agent-activity") {
          throw new Error(
            stall === null
              ? `iOS showcase scene '${scene}' did not render after ${reentries} re-entries.`
              : `iOS showcase scene '${scene}' shows a stall screen ("${stall}").`,
          );
        }
        reentries += 1;
        NodeProcess.stdout.write(
          `Re-entering ${capture.device.id} ${scene} (${stall === null ? "not drawn after 120s" : `shows "${stall}"`}).\n`,
        );
        const away = scene === "threads" ? "environments" : "threads";
        await NodeFSP.rm(readyPath, { force: true });
        await NodeFSP.writeFile(scenePath, away);
        await waitForIosShowcaseScene(simulator.udid, away, 120_000);
        await NodeFSP.rm(readyPath, { force: true });
        await NodeFSP.writeFile(scenePath, scene);
      }
    }
    await opening?.finish();
    if (scene === "agent-activity") await presentIosLockScreen(simulator.udid);
    if (/~8\d$/.test(iosShot)) {
      // Capture-only (batch-b2da7f v37): 60 s on the home screen, then the same process comes back.
      const pids = async () => (await commandOutput("xcrun", ["simctl", "spawn", simulator.udid, "launchctl", "list"])).split("\n").filter((row) => row.includes(`UIKitApplication:${ANDROID_PACKAGE}[`)).map((row) => row.split(/\s/)[0]).join(",");
      const before = await pids();
      await runAxe(simulator.udid, ["button", "home"]);
      await delay(60_000);
      await runCommand("xcrun", ["simctl", "io", simulator.udid, "screenshot", NodePath.join(NodeOS.tmpdir(), "background.png")]);
      await runCommand("xcrun", ["simctl", "launch", simulator.udid, ANDROID_PACKAGE]);
      await delay(5_000);
      NodeProcess.stdout.write(`RESUME ${iosShot} pid before=${before} after=${await pids()}\n`);
    }
    if ((scene as string) === "thread-open" || (scene as string) === "composer-open") {
      // Capture-only: tap the showcase thread row by its accessibility frame.
      const ui = await commandOutput(iosAxe(), ["describe-ui", "--udid", simulator.udid]).catch(() => "");
      let frame: { x: number; y: number; width: number; height: number } | null = null;
      const walk = (node: unknown): void => {
        if (frame !== null || node === null || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const child of node) walk(child); return; }
        const record = node as Record<string, unknown>;
        const label = typeof record.AXLabel === "string" ? record.AXLabel : "";
        const f = record.frame as { x: number; y: number; width: number; height: number } | undefined;
        if (label.includes("Make remote coding feel local") && f && f.height < 200) { frame = f; return; }
        for (const value of Object.values(record)) if (typeof value === "object") walk(value);
      };
      try { walk(JSON.parse(ui)); } catch { /* not JSON */ }
      NodeProcess.stdout.write(`ios row tap ${scene} frame=${JSON.stringify(frame)}\n`);
      const target = frame as { x: number; y: number; width: number; height: number } | null;
      if (target !== null) {
        await runAxe(simulator.udid, ["tap", "-x", String(Math.round(target.x + target.width / 2)), "-y", String(Math.round(target.y + target.height / 2))]).catch((error: unknown) =>
          NodeProcess.stdout.write(`ios row tap failed: ${String(error)}\n`),
        );
        await delay(10_000);
      }
    }
    // Capture-only (batch-98882808): AXe drivers for draft typing and Settings search/select/back.
    const iosNodes = async (): Promise<Array<Record<string, unknown>>> => {
      const ui = await commandOutput(iosAxe(), ["describe-ui", "--udid", simulator.udid]).catch(() => "");
      const out: Array<Record<string, unknown>> = [];
      const walk = (node: unknown): void => {
        if (node === null || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const child of node) walk(child); return; }
        out.push(node as Record<string, unknown>);
        for (const value of Object.values(node as Record<string, unknown>)) if (typeof value === "object") walk(value);
      };
      try { walk(JSON.parse(ui)); } catch { /* not JSON */ }
      return out;
    };
    const iosKind = (n: Record<string, unknown>) => `${String(n.type ?? "")} ${String(n.role ?? "")} ${String(n.role_description ?? "")}`;
    const iosTapNode = async (n: Record<string, unknown> | undefined, what: string) => {
      const f = n?.frame as { x: number; y: number; width: number; height: number } | undefined;
      NodeProcess.stdout.write(`ios ${scene} ${what} frame=${JSON.stringify(f ?? null)} kind=${n ? iosKind(n) : "none"}\n`);
      if (!f) return false;
      await runAxe(simulator.udid, ["tap", "-x", String(Math.round(f.x + f.width / 2)), "-y", String(Math.round(f.y + f.height / 2))]).catch((error: unknown) =>
        NodeProcess.stdout.write(`ios ${scene} tap failed: ${String(error)}\n`));
      await delay(2_000);
      return true;
    };
    const iosSwipeBack = async () => {
      const nodes = await iosNodes();
      const back = nodes.find((n) => {
        const f = n.frame as { x: number; y: number; width: number; height: number } | undefined;
        return f !== undefined && f.x < 90 && f.y > 40 && f.y < 200 && f.width < 120 && /Button/.test(iosKind(n));
      });
      if (await iosTapNode(back, "back-button")) { await delay(1_500); return; }
      await runAxe(simulator.udid, ["gesture", "swipe-from-left-edge"]).catch(async (error: unknown) => {
        NodeProcess.stdout.write(`ios ${scene} gesture failed: ${String(error)}; swipe\n`);
        await runAxe(simulator.udid, ["swipe", "--start-x", "4", "--start-y", "500", "--end-x", "360", "--end-y", "500", "--duration", "0.4"]).catch(() => undefined);
      });
      await delay(3_000);
    };
    if ((scene as string) === "draft-long") {
      const fields = (await iosNodes()).filter((n) => /TextArea|TextView|TextField/.test(iosKind(n)) && !/Search/.test(iosKind(n)));
      const field = fields.sort((a, b) => ((b.frame as { y: number } | undefined)?.y ?? 0) - ((a.frame as { y: number } | undefined)?.y ?? 0))[0];
      if (await iosTapNode(field, "composer")) {
        await runAxe(simulator.udid, ["type", "Plan the offline launch checklist for the remote handoff, keep the composer above the keyboard while the draft grows, open review on Changes, then summarize anything that still looks off before the beta goes out this week"]).catch((error: unknown) =>
          NodeProcess.stdout.write(`ios draft-long type failed: ${String(error)}\n`));
        await delay(4_000);
      }
    }
    // Capture-only (batch-b2da7f v33): "~6x" types four rounds and reads the field's value at 0, 3 and 10 s.
    // "fast" is one AXe call, "paced" one AXe call per key; a value that grows later is late, else lost.
    const iosTypeCheck = async (pattern: RegExp, text: string) => {
      const read = async () => {
        const fields = (await iosNodes()).filter((n) => /SearchField|TextField|TextArea|TextView/.test(iosKind(n)) && n.frame !== undefined);
        const hit = fields.find((n) => [n.AXLabel, n.placeholder, n.title].some((v) => pattern.test(String(v ?? "")))) ?? fields.find((n) => /SearchField|search/i.test(iosKind(n)));
        return hit ? String(hit.AXValue ?? "") : null;
      };
      const out = (line: string) => NodeProcess.stdout.write(`TYPECHECK ${iosShot} ${line}\n`);
      const kinds = (await iosNodes()).filter((n) => /Field|Text(?:Area|View)|Keyboard/.test(iosKind(n))).map((n) => `${String(n.AXLabel ?? "")}|${iosKind(n).trim()}|${String(n.AXValue ?? "")}`);
      out(`want=${JSON.stringify(text)} fields=${JSON.stringify(kinds.slice(0, 8))}`);
      const clear = async () => {
        await runAxe(simulator.udid, ["key-sequence", "--keycodes", Array.from({ length: 16 }, () => "42").join(",")]).catch((error: unknown) => out(`clear failed: ${String(error).slice(0, 200)}`));
        await delay(2_500);
      };
      // v41: "~5NN" starts the app anew and types two fast rounds, read at 0 and 3 s; round 1 is the first typing of that process.
      const fresh = /~5\d\d$/.test(iosShot);
      if (/~501$/.test(iosShot)) out(`axe type help=${JSON.stringify(await commandOutput(iosAxe(), ["type", "--help"]).catch(() => ""))}`);
      const modes: ReadonlyArray<"fast" | "paced"> = fresh ? ["fast", "fast"] : ["fast", "paced", "fast", "paced"];
      for (const [round, mode] of modes.entries()) {
        const first = await read();
        if (first !== null && first !== "" && !pattern.test(first)) await clear();
        const before = await read();
        const keysAt: number[] = [];
        const start = Date.now();
        for (const chunk of mode === "fast" ? [text] : [...text]) {
          await runAxe(simulator.udid, ["type", chunk]).catch((error: unknown) => out(`type failed: ${String(error).slice(0, 200)}`));
          keysAt.push(Date.now() - start);
          if (mode === "paced") await delay(300);
        }
        const typed = Date.now();
        const values: Array<string | null> = [];
        const readAt: number[] = [];
        for (const at of fresh ? [0, 3_000] : [0, 3_000, 10_000]) {
          await delay(Math.max(0, typed + at - Date.now()));
          readAt.push(Date.now() - typed);
          values.push(await read());
        }
        const last = values.at(-1);
        const verdict = values[0] === text ? "right" : last === text ? "late" : last === null ? "no-field" : "lost";
        out(`round=${round + 1} ${mode} before=${JSON.stringify(before)} values=${JSON.stringify(values)} readAt=${JSON.stringify(readAt)} keysAt=${JSON.stringify(keysAt)} ${verdict}`);
        // v40: on a wrong value, the list text shows what JS holds, and one more key shows whether later letters arrive.
        const full = `${before === null || pattern.test(before) ? "" : before}${text}`;
        if (last !== null && last !== text && last !== full) {
          const texts = (await iosNodes()).map((n) => String(n.AXLabel ?? "")).filter((l) => /matching|No results|No settings|^Clear/i.test(l));
          await runAxe(simulator.udid, ["type", "z"]).catch(() => undefined);
          const next = await read();
          await delay(3_000);
          out(`round=${round + 1} WRONG native=${JSON.stringify(last)} js=${JSON.stringify(texts)} afterZ=${JSON.stringify([next, await read()])}`);
        }
      }
    };
    const iosTypeRounds = /~(?:6\d|5\d\d)$/.test(iosShot);
    if ((scene as string) === "settings-search") {
      let nodes = await iosNodes();
      NodeProcess.stdout.write(`ios settings-search labels=${JSON.stringify(nodes.map((n) => `${String(n.AXLabel ?? "")}|${iosKind(n).trim()}`).filter((l) => !l.startsWith("|")).slice(0, 40))}\n`);
      if (!nodes.some((n) => /SearchField/.test(iosKind(n)))) {
        const button = nodes.find((n) => /Button/.test(iosKind(n)) && /search/i.test(String(n.AXLabel ?? "")));
        if (await iosTapNode(button, "search-button")) nodes = await iosNodes();
      }
      const field = nodes.find((n) => /SearchField/.test(iosKind(n))) ?? nodes.find((n) => /TextField/.test(iosKind(n)) && /Search/i.test(`${String(n.AXLabel ?? "")} ${String(n.AXValue ?? "")} ${String(n.placeholder ?? "")}`));
      if (await iosTapNode(field, "search")) {
        if (iosTypeRounds) await iosTypeCheck(/^Search(?: settings)?$/, "appear");
        else await runAxe(simulator.udid, ["type", "appear"]).catch(() => undefined);
        await delay(3_000);
      }
    }
    if ((scene as string) === "settings-back" || (scene as string) === "settings-select") {
      await iosSwipeBack();
      if ((scene as string) === "settings-select") {
        const rows = (await iosNodes()).filter((n) => String(n.AXLabel ?? "").startsWith("Appearance") && ((n.frame as { height: number } | undefined)?.height ?? 999) < 150);
        await iosTapNode(rows[0], "appearance-row");
        await delay(4_000);
      }
    }
    if ((scene as string).endsWith("-end")) {
      const iosEndX = (scene as string) === "thread-prs-end" && capture.device.orientation === "landscape" ? "600" : "220";
      // Capture-only: scroll the page to its end.
      // v37: "~7Nx" makes N swipes only.
      const swipes = Number(/~7(\d)\d*$/.exec(iosShot)?.[1] ?? 8);
      for (let i = 0; i < swipes; i += 1) {
        await runAxe(simulator.udid, ["swipe", "--start-x", iosEndX, "--start-y", "760", "--end-x", iosEndX, "--end-y", "220", "--duration", "0.3"]).catch((error: unknown) =>
          NodeProcess.stdout.write(`ios ${scene} swipe failed: ${String(error)}\n`));
        await delay(800);
      }
      await delay(2_000);
    }
    if ((scene as string) === "settings-labs-on") {
      // Capture-only (batch-001704): turn on each "Beta: Linked environments" switch that is off.
      const labels = new Set(["Moonbase Terminal", "Kernel Cabin", "Suspense Station"]);
      const switches = (await iosNodes()).filter((n) => labels.has(String(n.AXLabel ?? "")) && /Switch|CheckBox|Toggle/i.test(iosKind(n)));
      NodeProcess.stdout.write(`ios settings-labs-on switches=${JSON.stringify(switches.map((n) => `${String(n.AXLabel)}=${String(n.AXValue ?? "")}|${iosKind(n).trim()}`))}\n`);
      const switchState = async (label: string) =>
        (await iosNodes()).find((x) => String(x.AXLabel ?? "") === label && /Switch|CheckBox|Toggle/i.test(iosKind(x)));
      for (const n of switches) {
        const label = String(n.AXLabel);
        const value = String(n.AXValue ?? "");
        if (value === "1" || /^on$/i.test(value)) continue;
        NodeProcess.stdout.write(`ios settings-labs-on ${label} node=${JSON.stringify(Object.fromEntries(Object.entries(n).filter(([k]) => k !== "children")))}\n`);
        await iosTapNode(n, `switch ${label}`);
        await delay(3_000);
        let after = await switchState(label);
        NodeProcess.stdout.write(`ios settings-labs-on ${label} after tap value=${String(after?.AXValue ?? "?")}\n`);
        const f = n.frame as { x: number; y: number; width: number; height: number } | undefined;
        if (f && String(after?.AXValue ?? "") !== "1") {
          // Fallback: slide the thumb from left to right, as a finger would.
          const y = String(Math.round(f.y + f.height / 2));
          await runAxe(simulator.udid, ["swipe", "--start-x", String(Math.round(f.x + 10)), "--start-y", y, "--end-x", String(Math.round(f.x + f.width - 6)), "--end-y", y, "--duration", "0.3"]).catch((error: unknown) =>
            NodeProcess.stdout.write(`ios settings-labs-on swipe failed: ${String(error)}\n`));
          await delay(3_000);
          after = await switchState(label);
          NodeProcess.stdout.write(`ios settings-labs-on ${label} after swipe value=${String(after?.AXValue ?? "?")}\n`);
        }
      }
      await delay(3_000);
    }
    if ((scene as string) === "pr-actions" || (scene as string) === "thread-menu") {
      // Capture-only (batch-4a7fdc): open the PR actions menu, or long-press the fixture thread row.
      const nodes = await iosNodes();
      NodeProcess.stdout.write(`ios ${scene} labels=${JSON.stringify(nodes.map((n) => `${String(n.AXLabel ?? "")}|${iosKind(n).trim()}`).filter((l) => !l.startsWith("|")).slice(0, 60))}\n`);
      if ((scene as string) === "pr-actions") {
        const button = nodes.find((n) => /Button/.test(iosKind(n)) && /^(?:More|Pull request|PR|[^|]* actions)$/i.test(String(n.AXLabel ?? "")));
        await iosTapNode(button, "actions-button");
        await delay(3_000);
      } else {
        const row = nodes.find((n) => String(n.AXLabel ?? "").includes("Make remote coding feel local") && ((n.frame as { height: number } | undefined)?.height ?? 999) < 200);
        const f = row?.frame as { x: number; y: number; width: number; height: number } | undefined;
        NodeProcess.stdout.write(`ios thread-menu row=${JSON.stringify(f ?? null)}\n`);
        if (f) {
          const x = String(Math.round(f.x + f.width / 2));
          const y = String(Math.round(f.y + f.height / 2));
          await runAxe(simulator.udid, ["touch", "-x", x, "-y", y, "--down", "--up", "--delay", "1.5"]).catch(async (error: unknown) => {
            NodeProcess.stdout.write(`ios thread-menu touch failed: ${String(error)}; zero-length swipe\n`);
            await runAxe(simulator.udid, ["swipe", "--start-x", x, "--start-y", y, "--end-x", x, "--end-y", String(Number(y) + 1), "--duration", "1.5"]).catch(() => undefined);
          });
          await delay(3_000);
        }
      }
    }
    if (/~[56]$/.test(iosShot)) {
      // Capture-only (batch-d02607): ~5 opens the files inspector, ~6 hides the thread sidebar.
      await delay(2_000);
      const nodes = await iosNodes();
      NodeProcess.stdout.write(`ios ${iosShot} labels=${JSON.stringify(nodes.map((n) => `${String(n.AXLabel ?? "")}|${iosKind(n).trim()}`).filter((l) => !l.startsWith("|")).slice(0, 60))}\n`);
      const pattern = iosShot.endsWith("~5") ? /^(?:Show inspector|Open files|Files|Show files|Inspector)$/i : /^(?:Hide thread sidebar|Maximize content|Hide sidebar|Collapse sidebar)$/i;
      await iosTapNode(nodes.find((n) => /Button/.test(iosKind(n)) && pattern.test(String(n.AXLabel ?? ""))), iosShot.endsWith("~5") ? "inspector-button" : "sidebar-button");
      await delay(3_000);
      const inspectorShown = (list: Array<Record<string, unknown>>) =>
        list.some((n) => [n.AXLabel, n.AXValue, n.title, n.placeholder].some((v) => typeof v === "string" && /^(?:Search files|Refresh files|Close inspector)$/i.test(v)));
      for (let retry = 1; iosShot.endsWith("~5") && retry <= 2 && !inspectorShown(await iosNodes()); retry += 1) {
        NodeProcess.stdout.write(`ios ${iosShot} inspector not shown; retry ${retry}\n`);
        await iosTapNode((await iosNodes()).find((n) => /Button/.test(iosKind(n)) && pattern.test(String(n.AXLabel ?? ""))), "inspector-button");
        await delay(3_000);
      }
      // Capture-only (batch-bf69f7 R3): log the buttons after the tap to see whether the inspector came up.
      const after = await iosNodes();
      NodeProcess.stdout.write(`R3DIAG ${iosShot} after-tap=${JSON.stringify(after.map((n) => `${String(n.AXLabel ?? "")}|${iosKind(n).trim()}|${JSON.stringify(n.frame ?? null)}`).filter((l) => /Button|Search|Files|inspector/i.test(l)).slice(-40))}\n`);
    }
    if (iosShot === "thread~7") {
      // Capture-only (batch-93ac95 D55): focus the sidebar search field; the log names its kind and frame.
      const nodes = await iosNodes();
      const field = nodes.find((n) => /SearchField/.test(iosKind(n))) ?? nodes.find((n) => /TextField/.test(iosKind(n)) && /search/i.test(`${String(n.AXLabel ?? "")} ${String(n.placeholder ?? "")}`));
      NodeProcess.stdout.write(`ios ${iosShot} search-field node=${JSON.stringify(field ? Object.fromEntries(Object.entries(field).filter(([k]) => k !== "children")) : null)}\n`);
      await iosTapNode(field, "sidebar-search");
      await delay(2_000);
    }
    // Capture-only (batch-89fa7d): one re-tap when the retake still shows the previous scene.
    let iosRetap: (() => Promise<unknown>) | null = null;
    let iosCloseAfterShot = (scene as string) === "pr-actions";
    // Capture-only (batch-93ac95): open the thread bar menu (Thread actions, or main's Thread) or Git controls.
    const iosBarMenu = ({ "thread-actions": /^(?:Thread actions|Thread)$/, "thread-git": /^(?:Git controls|Git)$/, "review-files": /^Show changed files$/ } as Record<string, RegExp>)[scene];
    if (iosBarMenu !== undefined) {
      if ((scene as string) === "review-files") await delay(8_000);
      const nodes = await iosNodes();
      NodeProcess.stdout.write(`ios ${iosShot} bar labels=${JSON.stringify(nodes.filter((n) => /Button/.test(iosKind(n))).map((n) => `${String(n.AXLabel ?? "")}|${JSON.stringify(n.frame ?? null)}`).slice(0, 40))}\n`);
      await iosTapNode(nodes.find((n) => /Button/.test(iosKind(n)) && iosBarMenu.test(String(n.AXLabel ?? ""))), "bar-menu");
      await delay(3_000);
      iosRetap = async () =>
        iosTapNode((await iosNodes()).find((n) => /Button/.test(iosKind(n)) && iosBarMenu.test(String(n.AXLabel ?? ""))), "bar-menu-retap");
    }
    // Capture-only (batch-89fa7d v6): "threads" taps Chats so the iPad loop leaves the PRs tab.
    const iosTabLabel = ({ threads: "Chats", "home-accounts": "Chats", "accounts-working": "Chats", "search-empty": "Chats", apps: "Apps", "apps-search": "Apps", "apps-open": "Apps", "apps-back": "Apps", pulls: "PRs", "usage-tab": "Usage", "filter-project": "Chats", "filter-new": "Chats", "filter-clear": "Chats", "pulls-pill": "PRs", "pulls-pill-closed": "PRs", "pulls-views": "PRs", issues: "PRs", "issues-menu": "PRs", "issues-views": "PRs", "issues-leave": "PRs" } as Record<string, string>)[scene];
    if (iosTabLabel !== undefined) {
      // Capture-only (batch-b2da7f v33, S2): what the tab tap met and where the app stood after it.
      const tabState = async (when: string) => {
        if (!/~1\d$/.test(iosShot)) return;
        const nodes = await iosNodes();
        NodeProcess.stdout.write(`TABSTATE ${iosShot} ${when} tabs=${JSON.stringify(nodes.filter((n) => /^(?:Chats|PRs|Apps|Usage|Settings)$/.test(String(n.AXLabel ?? ""))).map((n) => `${String(n.AXLabel)}|${iosKind(n).trim()}|${String(n.AXValue ?? "")}|${JSON.stringify(n.frame ?? null)}`))} labels=${JSON.stringify(nodes.map((n) => String(n.AXLabel ?? "")).filter(Boolean).slice(0, 25))}\n`);
      };
      await tabState("before");
      const midY = (n: Record<string, unknown>) => {
        const f = n.frame as { y: number; height: number } | undefined;
        return f === undefined ? 0 : f.y + f.height / 2;
      };
      await runAxe(simulator.udid, ["tap", "--label", iosTabLabel]).catch(async (error: unknown) => {
        NodeProcess.stdout.write(`ios tab tap ${iosTabLabel} failed: ${String(error)}\n`);
        // The tab is translated, or pull requests' slot holds issues.
        const words = ({ Chats: /^(?:Chats|チャット)$/, Apps: /^(?:Apps|アプリ)$/, PRs: /^(?:PRs?|Issues?)$/, Usage: /^(?:Usage|Nutzung|使用量)$/ } as Record<string, RegExp>)[iosTabLabel];
        const found = (await iosNodes()).filter((n) => words?.test(String(n.AXLabel ?? "")) && midY(n) > 600);
        await iosTapNode(found.at(-1), "tab-by-word");
      });
      await delay(3_000);
      // Capture-only (batch-d4000a): pull requests and issues share a tab; its title menu picks one.
      if (/^(?:issues|pulls)/.test(scene as string)) {
        const wantIssues = (scene as string).startsWith("issues");
        const findTitle = async () => (await iosNodes()).find((n) => /(?:switch list|Liste wechseln|リストを切り替え)$/.test(String(n.AXLabel ?? "")));
        let title = await findTitle();
        // main has no shared tab; elsewhere a slow start draws the title late.
        for (let look = 0; wantIssues && title === undefined && look < 15; look += 1) { await delay(3_000); title = await findTitle(); }
        NodeProcess.stdout.write(`ios ${scene} shared title=${JSON.stringify(title?.AXLabel ?? null)}\n`);
        if (title !== undefined && /^Issues?[,、]/.test(String(title.AXLabel)) !== wantIssues) {
          await iosTapNode(title, "switch-list");
          const word = wantIssues ? /^Issues?$/ : /^(?:Pull requests|Pull Requests|プルリクエスト)$/;
          const items = (await iosNodes()).filter((n) => word.test(String(n.AXLabel ?? "")) && midY(n) < 500);
          await iosTapNode(items.at(-1), "switch-item");
          await delay(3_000);
          NodeProcess.stdout.write(`ios ${scene} shared title now=${JSON.stringify((await findTitle())?.AXLabel ?? null)}\n`);
        }
      }
      await tabState("after");
    }
    // Capture-only (batch-89fa7d): long-press the Markdown image, switch the review section and back,
    // or open (and for *-closed close) a filter pill; a top-edge tap closes what stays open.
    const iosLabelled = async (pattern: RegExp) =>
      (await iosNodes()).filter((n) => pattern.test(String(n.AXLabel ?? "")) && ((n.frame as { width?: number } | undefined)?.width ?? 0) > 0);
    if ((scene as string) === "md-image") {
      const press = async () => {
        const f = (await iosLabelled(/^Handoff map$/))[0]?.frame as { x: number; y: number; width: number; height: number } | undefined;
        NodeProcess.stdout.write(`ios md-image image=${JSON.stringify(f ?? null)}\n`);
        if (!f) return;
        const x = String(Math.round(f.x + f.width / 2));
        const y = String(Math.round(f.y + f.height / 2));
        await runAxe(simulator.udid, ["touch", "-x", x, "-y", y, "--down", "--up", "--delay", "1.5"]).catch(async (error: unknown) => {
          NodeProcess.stdout.write(`ios md-image touch failed: ${String(error)}; zero-length swipe\n`);
          await runAxe(simulator.udid, ["swipe", "--start-x", x, "--start-y", y, "--end-x", x, "--end-y", String(Number(y) + 1), "--duration", "1.5"]).catch(() => undefined);
        });
        await delay(3_000);
      };
      await delay(4_000);
      await press();
      iosRetap = press;
      iosCloseAfterShot = true;
    }
    if ((scene as string) === "review-switch") {
      await delay(6_000);
      for (const section of [/^Uncommitted$/, /^Changes$/]) {
        const menu = (await iosNodes()).find((n) => /Button/.test(iosKind(n)) && /^Select diff$/.test(String(n.AXLabel ?? "")));
        await iosTapNode(menu, "select-diff");
        await delay(2_000);
        const items = await iosLabelled(section);
        NodeProcess.stdout.write(`ios review-switch ${String(section)} matches=${JSON.stringify(items.map((n) => `${iosKind(n).trim()}|${JSON.stringify(n.frame ?? null)}`))}\n`);
        await iosTapNode(items.find((n) => /MenuItem/.test(iosKind(n))) ?? items.at(-1), "section");
        await delay(5_000);
      }
    }
    const iosPill = ({
      "home-pill": /^(?:Filter threads by environment|Filter threads)$/,
      "home-pill-closed": /^(?:Filter threads by environment|Filter threads)$/,
      "pulls-pill": /^Filter by state$/,
      "pulls-pill-closed": /^Filter by state$/,
    } as Record<string, RegExp>)[scene];
    if (iosPill !== undefined) {
      await delay(2_000);
      const open = async () => iosTapNode((await iosLabelled(iosPill))[0], "pill");
      const opened = await open();
      await delay(2_000);
      if (!opened) {
        NodeProcess.stdout.write(`ios ${scene} pill not found\n`);
      } else if ((scene as string).endsWith("-closed")) {
        // v3: a status-bar tap leaves a UIMenu open; tap the content edge outside the menu.
        await runAxe(simulator.udid, ["tap", "-x", "12", "-y", "640"]).catch(() => undefined);
        await delay(3_000);
      } else {
        iosRetap = open;
        iosCloseAfterShot = true;
      }
    }
    // Capture-only (batch-112b85): run the scene's steps by accessibility label or screen fraction.
    const iosSteps = opening ? undefined : CAPTURE_STEPS[iosShot] ?? CAPTURE_STEPS[scene as string];
    let iosFilm: Awaited<ReturnType<typeof watchOpening>> = null; // Capture-only (F9): a video of these steps
    type IosFrame = { x: number; y: number; width: number; height: number };
    const iosPick = (nodes: Array<Record<string, unknown>>, last?: boolean) => {
      const items = nodes.filter((n) => /MenuItem/.test(iosKind(n)));
      const sized = (items.length > 0 ? items : nodes).map((n) => ({ n, f: n.frame as IosFrame }));
      // A container can repeat its child's label, so the smallest match is the control.
      return last ? sized.sort((a, b) => b.f.y - a.f.y)[0]?.n : sized.sort((a, b) => a.f.width * a.f.height - b.f.width * b.f.height)[0]?.n;
    };
    const iosField = async (pattern: RegExp) => {
      const fields = (await iosNodes()).filter((n) => /SearchField|TextField|TextArea|TextView/.test(iosKind(n)) && n.frame !== undefined);
      if (pattern.source === ".*") return iosPick(fields.filter((n) => !/Search/.test(iosKind(n))), true);
      return fields.find((n) => [n.AXLabel, n.AXValue, n.placeholder, n.title].some((v) => pattern.test(String(v ?? "")))) ?? fields.find((n) => /SearchField/.test(iosKind(n)));
    };
    const iosTouch = async (x: number, y: number) =>
      runAxe(simulator.udid, ["touch", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--down", "--up", "--delay", "1.5"]).catch((error: unknown) =>
        NodeProcess.stdout.write(`ios ${iosShot} touch failed: ${String(error)}\n`));
    const runIosSteps = async () => {
      for (const step of iosSteps?.steps ?? []) {
        if (step.only === "android") continue;
        // v42: "~4N" only taps the field; typing through AXe counts as a hardware keyboard and hides the one on screen.
        if (step.type !== undefined && /~4\d$/.test(iosShot)) continue;
        const nodes = await iosNodes();
        const screen = nodes.map((n) => n.frame as IosFrame | undefined).find((f) => f !== undefined && f.width > 300) ?? { x: 0, y: 0, width: 440, height: 956 };
        const pattern = step.tap ?? step.press ?? step.reorder ?? step.drag;
        const found = pattern
          ? nodes.filter((n) => pattern.test(String(n.AXLabel ?? "")) && ((n.frame as IosFrame | undefined)?.width ?? 0) > 0 && ((n.frame as IosFrame).height < 260))
          : [];
        const beside = step.detail ? found.filter((n) => (n.frame as IosFrame).x + (n.frame as IosFrame).width / 2 > screen.width * 0.45) : [];
        const hit = iosPick(beside.length > 0 ? beside : found, step.last);
        NodeProcess.stdout.write(`STEP ios ${iosShot} ${JSON.stringify({ ...step, pattern: String(pattern ?? step.field ?? "") })} hit=${JSON.stringify(hit?.frame ?? null)}\n`);
        if (step.film === "start") { iosFilm = await watchOpening(simulator.udid, iosShot.replace("~", "-film"), true); iosFilm?.request(); continue; }
        if (step.timedTap) {
          // The target is read before the clock starts. AXe waits about 3 s before it taps, so the page's own time runs
          // from the first moved picture, not from this request.
          const find = async () => iosPick((await iosNodes()).filter((n) => step.timedTap!.test(String(n.AXLabel ?? "")) && ((n.frame as IosFrame | undefined)?.height ?? 999) < 260));
          let target = await find();
          for (let round = 0; round < 6; round += 1) {
            const f = target?.frame as IosFrame | undefined;
            const middle = f ? (f.y + f.height / 2) / screen.height : 1;
            if (f && middle > 0.15 && middle < 0.85) break;
            await runAxe(simulator.udid, ["swipe", "--start-x", String(Math.round(screen.width * 0.65)), "--start-y", String(Math.round(screen.height * 0.7)), "--end-x", String(Math.round(screen.width * 0.65)), "--end-y", String(Math.round(screen.height * 0.4)), "--duration", "1"]).catch(() => undefined);
            await delay(4_000);
            target = await find();
          }
          const timed = await watchOpening(simulator.udid, iosShot.replace(/^.*~/, "pr-tap~"));
          timed?.request();
          if (!(await iosTapNode(target, "timed-tap"))) NodeProcess.stdout.write(`ios ${iosShot} no target labels=${JSON.stringify(nodes.map((n) => String(n.AXLabel ?? "")).filter(Boolean).slice(0, 80))}\n`);
          timed?.ready();
          await timed?.finish();
          continue;
        }
        if (step.keep) {
          await runCommand("xcrun", ["simctl", "io", simulator.udid, "screenshot", NodePath.join(NodeProcess.env.F9_DIR ?? outputDirectory, `${iosShot}-${new Date().toISOString().slice(11, 19).replaceAll(":", "")}-${step.keep}.png`)]).catch(() => undefined);
          continue;
        }
        if (step.film === "stop") { iosFilm?.ready(); await iosFilm?.finish(); continue; }
        if (step.tab) {
          // The tabs sit at the bottom; the same word can stand in a page too.
          const tab = nodes.filter((n) => step.tab!.test(String(n.AXLabel ?? "")) && ((n.frame as IosFrame | undefined)?.y ?? 0) > screen.height * 0.85);
          await iosTapNode(iosPick(tab), `first visit of ${String(step.tab)}`);
          await delay(8_000);
          await runCommand("xcrun", ["simctl", "io", simulator.udid, "screenshot", NodePath.join(NodeProcess.env.F9_DIR ?? outputDirectory, `${iosShot}-${new Date().toISOString().slice(11, 19).replaceAll(":", "")}-${String(step.tab).replace(/\W+/g, "")}.png`)]).catch(() => undefined);
          continue;
        }
        if (step.wait) await delay(step.wait);
        // Does the app work without end behind the Issues list?
        if (step.wait && (scene as string) === "issues-leave") NodeProcess.stdout.write(`APP-CPU ${JSON.stringify((await commandOutput("ps", ["-Ao", "pcpu,cputime,comm"])).split("\n").filter((row) => row.endsWith("/Lecturn")))}\n`);
        if (step.hostEdit) await editCaptureWorkspace();
        else if (step.link) {
          await runCommand("xcrun", ["simctl", "openurl", simulator.udid, `${APP_SCHEME}://${step.link}`]).catch(() => undefined);
          // iOS asks "Open in Lecturn?" for a link from outside; unanswered, the prompt covers every later scene.
          // v34: on the iPad the button's own frame can miss, so each round tries another way and looks again.
          let quiet = 0;
          for (let ask = 0; ask < 10 && quiet < 3; ask += 1) {
            await delay(2_000);
            const asked = await iosNodes();
            const prompt = asked.filter((n) => /^Open in /.test(String(n.AXLabel ?? "")) || (/Button/.test(iosKind(n)) && /^(?:Open|Cancel)$/.test(String(n.AXLabel ?? ""))));
            if (!prompt.some((n) => /^Open in /.test(String(n.AXLabel ?? "")))) { quiet += 1; continue; }
            quiet = 0;
            NodeProcess.stdout.write(`ios ${iosShot} open-prompt ${ask} ${JSON.stringify(prompt.map((n) => `${String(n.AXLabel)}|${JSON.stringify(n.frame ?? null)}`))} screen=${JSON.stringify(screen)}\n`);
            if (ask % 3 === 0) await iosTapNode(prompt.find((n) => String(n.AXLabel ?? "") === "Open"), "open-prompt");
            else if (ask % 3 === 1) await runAxe(simulator.udid, ["tap", "-x", String(Math.round(screen.width * 0.552)), "-y", String(Math.round(screen.height * 0.51))]).catch(() => undefined);
            else await runAxe(simulator.udid, ["tap", "--label", "Open"]).catch(() => undefined);
          }
          if (quiet >= 3 && screen.width > 700) await runAxe(simulator.udid, ["tap", "-x", String(Math.round(screen.width * 0.552)), "-y", String(Math.round(screen.height * 0.51))]).catch(() => undefined);
        }
        else if (step.type !== undefined && iosTypeRounds) await iosTypeCheck(iosSteps?.steps.find((s) => s.field)?.field ?? /^Search/, step.type);
        else if (step.type !== undefined) await runAxe(simulator.udid, ["type", step.type]).catch(() => undefined);
        else if (step.swipe) {
          const [px1, y1, px2, y2] = step.swipe;
          // v35: the iPad's Files pane is the right column; 0.4 of the width misses it.
          const pane = (scene as string) === "files-scroll" && screen.width > 700;
          const [x1, x2] = pane ? [0.85, 0.85] : [px1, px2];
          await runAxe(simulator.udid, ["swipe", "--start-x", String(Math.round(screen.width * x1)), "--start-y", String(Math.round(screen.height * y1)), "--end-x", String(Math.round(screen.width * x2)), "--end-y", String(Math.round(screen.height * y2)), "--duration", "0.5"]).catch(() => undefined);
        } else if (step.back) {
          // The iPad's list stays beside the thread, there is no way back to take.
          if (screen.width <= 700) await iosSwipeBack();
        }
        else if (step.tapAt) await runAxe(simulator.udid, ["tap", "-x", String(Math.round(screen.width * step.tapAt[0])), "-y", String(Math.round(screen.height * step.tapAt[1]))]).catch(() => undefined);
        else if (step.pressAt) await iosTouch(screen.width * step.pressAt[0], screen.height * step.pressAt[1]);
        else if (step.field) {
          let field = await iosField(step.field);
          if (!field && (await iosTapNode((await iosLabelled(step.field))[0], "field-opener"))) field = await iosField(step.field);
          await iosTapNode(field, "field");
        } else if (hit && step.reorder) {
          const f = hit.frame as IosFrame;
          const x = String(Math.round(f.x + f.width / 2));
          const y = Math.round(f.y + f.height / 2);
          const pinned = iosPick(await iosLabelled(/^Pinned/), false)?.frame as IosFrame | undefined;
          const pinnedY = pinned ? Math.round(pinned.y + pinned.height / 2 + 8) : y;
          await runAxe(simulator.udid, ["swipe", "--start-x", x, "--start-y", String(y), "--end-x", x, "--end-y", String(pinnedY), "--duration", "2"]).catch(() => undefined);
        } else if (hit && step.drag) {
          // Far enough to open both buttons (116 points), too short for the full swipe.
          let f = hit.frame as IosFrame;
          const swipe = async (startX: number, endX: number, atY: number, duration: string, delta: string) =>
            runAxe(simulator.udid, ["swipe", "--start-x", String(Math.round(startX)), "--start-y", String(Math.round(atY)), "--end-x", String(Math.round(endX)), "--end-y", String(Math.round(atY)), "--duration", duration, ...(delta ? ["--delta", delta] : [])]).catch((error: unknown) => NodeProcess.stdout.write(`ios ${iosShot} drag failed: ${String(error)}\n`));
          const find = (all: Array<Record<string, unknown>>) => iosPick(all.filter((n) => step.drag!.test(String(n.AXLabel ?? "")) && ((n.frame as IosFrame | undefined)?.height ?? 999) < 260))?.frame as IosFrame | undefined;
          const names = (all: Array<Record<string, unknown>>) => all.map((n) => String(n.AXLabel ?? ""));
          // A row left open by the picture before this one is closed first, so every try meets closed rows.
          const open = nodes.find((n) => {
            const title = /^(?:Settle|Un-?settle) (.+)$/i.exec(String(n.AXLabel ?? ""))?.[1];
            const button = n.frame as IosFrame | undefined;
            // The buttons may be listed while they lie under the closed row, so the row must end left of them.
            return title !== undefined && button !== undefined && nodes.some((m) => String(m.AXLabel ?? "").startsWith(title) && ((m.frame as IosFrame | undefined)?.height ?? 999) < 260 && (m.frame as IosFrame).x + (m.frame as IosFrame).width < button.x + 12);
          })?.frame as IosFrame | undefined;
          if (open) {
            await swipe(open.x - 30, open.x + 110, open.y + open.height / 2, "0.4", "8");
            await delay(2_000);
            f = find(await iosNodes()) ?? f;
            NodeProcess.stdout.write(`DRAG-CLOSE ios ${iosShot} button=${JSON.stringify(open)} row now=${JSON.stringify(f)}\n`);
          }
          // First quick, as a finger does it; then slower ones. After a miss the menu is closed and the list asked for anew.
          for (const [index, [length, duration, delta]] of ([[150, "0.3", "8"], [135, "1.2", ""], [150, "1.6", "6"], [150, "3", "4"]] as const).entries()) {
            const from = f.x + f.width - 24;
            const began = Date.now();
            await swipe(from, from - length, f.y + f.height / 2, duration, delta);
            const ended = Date.now();
            await delay(2_500);
            const after = await iosNodes();
            const now = find(after);
            const labels = names(after);
            const menu = labels.some((label) => label === "Copy thread ID");
            const result = now && now.x < f.x - 40 ? "OPENED" : menu ? "MENU" : now ? "MISS" : "GONE";
            NodeProcess.stdout.write(`DRAG ios ${capture.device.id} ${iosShot} try=${index + 1} length=${length} s=${duration} delta=${delta || "50"} x before=${f.x} after=${now?.x ?? "gone"} ${result} axe from=${began} to=${ended} select-a-thread=${labels.includes("Select a thread")}\n`);
            if (result === "OPENED") break;
            await runCommand("xcrun", ["simctl", "io", simulator.udid, "screenshot", "--type=jpeg", NodePath.join(showcaseCaptureDirectory(outputDirectory, capture), `miss-text${NodeProcess.env.CAPTURE_TEXT ?? "16"}-${iosShot.replace("~", "-r")}-${index + 1}.jpg`)]).catch(() => undefined);
            if (menu) await runAxe(simulator.udid, ["tap", "-x", String(Math.round(screen.width * (screen.width > 700 ? 0.9 : 0.03))), "-y", String(Math.round(screen.height * 0.25))]).catch(() => undefined);
            await delay(1_500);
            for (const next of ["environments", scene as string] as const) {
              await NodeFSP.rm(readyPath, { force: true });
              await NodeFSP.writeFile(scenePath, next);
              await waitForIosShowcaseScene(simulator.udid, next as typeof scene, 60_000).catch((error: unknown) => NodeProcess.stdout.write(`ios ${iosShot} reset to ${next}: ${String(error)}\n`));
            }
            await delay(2_000);
            const again = await iosNodes();
            const row = find(again);
            NodeProcess.stdout.write(`DRAG-RESET ios ${iosShot} row=${JSON.stringify(row ?? null)} menu=${names(again).includes("Copy thread ID")} select-a-thread=${names(again).includes("Select a thread")}\n`);
            if (!row) break;
            f = row;
          }
        } else if (hit && step.press) {
          const f = hit.frame as IosFrame;
          await iosTouch(f.x + f.width / 2, f.y + f.height / 2);
        } else if (hit && step.dy !== undefined) {
          const f = hit.frame as IosFrame;
          await iosTapNode({ ...hit, frame: { ...f, y: f.y + step.dy } }, "step-offset");
        } else if (hit) await iosTapNode(hit, "step");
        else if (step.optional || step.wait) continue;
        else {
          NodeProcess.stdout.write(`ios ${iosShot} no match labels=${JSON.stringify(nodes.map((n) => String(n.AXLabel ?? "")).filter(Boolean).slice(0, 80))}\n`);
          break;
        }
        await delay(2_500);
      }
    };
    if (iosSteps && iosSteps.steps.length > 0) {
      if ((scene as string).startsWith("terminal-")) await delay(8_000);
      await runIosSteps();
      // One retry when the frame still shows the previous scene; feed-collapse would toggle again.
      if ((scene as string) !== "feed-collapse" && !/~3\d$/.test(iosShot)) iosRetap = runIosSteps;
    }
    await delay(
      scene === "review" || (scene as string) === "composer-long" || /^(?:code|md|feed|image|svg|terminal|pdf|files|tool|stave|question|compact)/.test(scene as string)
        ? Math.max(config.settleDelayMs, (scene as string) === "composer-long" ? 10_000 : 8_000)
        : config.settleDelayMs,
    );
    const stall = await iosStallText(simulator.udid, scene);
    if (stall !== null) {
      throw new Error(`iOS showcase scene '${scene}' shows a stall screen ("${stall}").`);
    }
    const destination = NodePath.join(
      showcaseCaptureDirectory(outputDirectory, capture),
      showcaseShotFile(iosShot),
    );
    const takeScreenshot = async () => {
      await runCommand("xcrun", [
        "simctl",
        "io",
        simulator.udid,
        "screenshot",
        ...(capture.device.fold ? ["--display", capture.device.fold === "closed" ? "1" : "3"] : []),
        destination,
      ]);
      if (capture.device.orientation === "landscape") {
        // A headless simulator keeps its display portrait while the rotated app
        // renders sideways inside it; with Simulator.app attached the display
        // itself rotates. Only post-rotate the former.
        const { width, height } = readPngDimensions(await NodeFSP.readFile(destination));
        if (height > width) {
          await runCommand("sips", ["--rotate", capture.device.fold ? "90" : "270", destination]);
        }
      }
    };
    await takeScreenshot();
    if (iosColdStart !== null) {
      await NodeFSP.writeFile(destination, iosColdStart);
      // Capture-only (batch-b2da7f v35): the sheet of portrait screens is turned like every other landscape shot.
      const { width, height } = readPngDimensions(iosColdStart);
      if (capture.device.orientation === "landscape" && height > width) await runCommand("sips", ["--rotate", "270", destination]);
    }
    // The app reports a scene ready once its route is current, but on a loaded
    // host the native push can still be drawing the previous screen.
    const previousScene = capture.scenes[sceneIndex - 1];
    const previousPath =
      previousScene === undefined
        ? null
        : NodePath.join(showcaseCaptureDirectory(outputDirectory, capture), showcaseShotFile(previousScene));
    const previousExists =
      previousPath !== null &&
      (await NodeFSP.access(previousPath).then(
        () => true,
        () => false,
      ));
    // Capture-only (batch-89fa7d v3): review-switch may equal review (the diff came back).
    if (previousExists && previousScene !== undefined && previousScene !== "agent-activity" && !["review-switch", "feed-collapse", "terminal-select", "lang-es-page", "lang-en", "lang-en-wait", "compact-kept", "thread-kb", "thread-kb-closed", "secret-typed", "secret-shown", "quote-press", "quote-after", "steer-open", "code-tall-mid", "work-sheet", "filter-clear", "back-usage", "back-pulls", "cold-start", "arrange-drag", "files-scroll", "thread-git", "pulls-pill-closed", "issues-menu", "issues-views", "pulls-views", "pr-large-open", "squire-slash", "issue-tracker", "source-control-github"].includes(scene as string) && !(scene as string).endsWith("-end")) {
      const previous = await NodeFSP.readFile(
        NodePath.join(showcaseCaptureDirectory(outputDirectory, capture), showcaseShotFile(previousScene)),
      );
      for (
        let retake = 0;
        screenshotsMatch(previous, await NodeFSP.readFile(destination));
        retake += 1
      ) {
        if (retake === 5) {
          throw new Error(`iOS showcase scene '${scene}' still shows '${previousScene}'.`);
        }
        if (retake === 1 && iosRetap !== null) {
          NodeProcess.stdout.write(`ios ${iosShot} retake still shows ${previousScene}; re-tap once\n`);
          await iosRetap();
        }
        await delay(3_000);
        await takeScreenshot();
      }
    }
    if (scene === "agent-activity") await unlockIosSimulator(simulator.udid);
    if (iosSteps?.close) {
      const closing = iosSteps.close;
      const button = closing === "dismiss" ? undefined : iosPick(await iosLabelled(closing), false);
      if (button) await iosTapNode(button, "close");
      else iosCloseAfterShot = true;
    }
    if (iosBarMenu !== undefined || iosCloseAfterShot) {
      // Capture-only (batch-93ac95): a tap at the top edge closes the open menu before the next scene.
      await runAxe(simulator.udid, ["tap", "-x", "200", "-y", "8"]).catch(() => undefined);
      // v3: pill and image menus stay open after a status-bar tap; tap the content edge too.
      if (iosCloseAfterShot) await runAxe(simulator.udid, ["tap", "-x", "12", "-y", "640"]).catch(() => undefined);
      await delay(2_000);
    }
    await finalizeCapture(destination, capture.device);
    await noteMemory(simulator.udid, iosShot);
   } catch (error) {
    if (sceneIndex === 0) throw error;
    NodeProcess.stdout.write(
      `SHOWCASE-SCENE-FAILED ${capture.device.id} ${scene}:${error instanceof Error ? error.message : String(error)}\n`,
    );
    await NodeFSP.rm(
      NodePath.join(showcaseCaptureDirectory(outputDirectory, capture), showcaseShotFile(iosShot)),
      { force: true },
    );
   }
  }
  // Capture-only (batch-a6f2ac): lexer link health (Nitro highlights) and React errors in the app log.
  await noteKinds();
  const iosLog = await commandOutput(
    "xcrun",
    ["simctl", "spawn", simulator.udid, "log", "show", "--last", "3h", "--style", "compact", "--predicate", 'process == "Lecturn"'],
    { maxBuffer: 512 * 1024 * 1024 },
  ).catch((error: unknown) => `log show failed: ${String(error)}`);
  const lexerLog = iosLog.split("\n").filter((line) => LEXER_LOG_PATTERN.test(line) || line.startsWith("log show failed"));
  NodeProcess.stdout.write(`LEXER-LOG ${capture.device.id} ${capture.appearance} lines=${lexerLog.length}\n${lexerLog.slice(-200).map((l) => `LEXER-LOG ${l.slice(0, 400)}`).join("\n")}\n`);
}

function androidSdkTool(relativePath: string): string {
  return NodePath.join(ANDROID_SDK_ROOT, relativePath);
}

async function adbOutput(serial: string, args: ReadonlyArray<string>): Promise<string> {
  return await commandOutput(androidSdkTool("platform-tools/adb"), ["-s", serial, ...args]);
}

async function runAdb(serial: string, args: ReadonlyArray<string>): Promise<void> {
  await runCommand(androidSdkTool("platform-tools/adb"), ["-s", serial, ...args]);
}

/** Snooze emulator system notices for an hour so only app notifications appear in captures. */
async function snoozeAndroidSystemNotifications(serial: string): Promise<void> {
  const keys = (await adbOutput(serial, ["shell", "cmd", "notification", "list"]))
    .split("\n")
    .map((line) => line.trim())
    .filter((key) => key.includes("|") && !key.includes(`|${ANDROID_PACKAGE}|`));
  for (const key of keys) {
    // adb joins shell args with spaces, so the key needs quoting for the pipes.
    await runAdb(serial, ["shell", `cmd notification snooze --for 3600000 '${key}'`]);
  }
}

async function runningAndroidAvds(): Promise<ReadonlyMap<string, string>> {
  const adb = androidSdkTool("platform-tools/adb");
  const devices = (await commandOutput(adb, ["devices"]))
    .split("\n")
    .map((line) => line.trim().split(/\s+/u))
    .filter((parts) => parts[0]?.startsWith("emulator-") && parts[1] === "device")
    .map((parts) => parts[0] as string);
  const result = new Map<string, string>();
  for (const serial of devices) {
    const avdName = (await adbOutput(serial, ["emu", "avd", "name"])).split("\n")[0]?.trim();
    if (avdName) result.set(avdName, serial);
  }
  return result;
}

async function waitForAndroidSerial(avd: string, timeoutMs = 120_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const serial = (await runningAndroidAvds()).get(avd);
    if (serial) {
      await runAdb(serial, ["wait-for-device"]);
      const bootCompleted = (
        await adbOutput(serial, ["shell", "getprop", "sys.boot_completed"])
      ).trim();
      if (bootCompleted === "1") return serial;
    }
    await delay(1_000);
  }
  throw new Error(`Android AVD '${avd}' did not finish booting within ${timeoutMs}ms.`);
}

async function normalizeAndroidEmulator(
  device: ShowcaseAndroidDevice,
  appearance: ShowcaseAppearance,
  serial: string,
): Promise<void> {
  await runAdb(serial, ["shell", "settings", "put", "global", "window_animation_scale", "0"]);
  await runAdb(serial, ["shell", "settings", "put", "global", "transition_animation_scale", "0"]);
  await runAdb(serial, ["shell", "settings", "put", "global", "animator_duration_scale", "0"]);
  await runAdb(serial, ["shell", "cmd", "uimode", "night", appearance === "dark" ? "yes" : "no"]);
  await runAdb(serial, ["shell", "settings", "put", "system", "time_12_24", "12"]);
  await runAdb(serial, ["emu", "power", "capacity", "100"]);
  await runAdb(serial, ["shell", "settings", "put", "global", "sysui_demo_allowed", "1"]);
  await runAdb(serial, [
    "shell",
    "am",
    "broadcast",
    "-a",
    "com.android.systemui.demo",
    "-e",
    "command",
    "enter",
  ]);
  await runAdb(serial, [
    "shell",
    "am",
    "broadcast",
    "-a",
    "com.android.systemui.demo",
    "-e",
    "command",
    "clock",
    "-e",
    "hhmm",
    "0941",
  ]);
  await runAdb(serial, [
    "shell",
    "am",
    "broadcast",
    "-a",
    "com.android.systemui.demo",
    "-e",
    "command",
    "battery",
    "-e",
    "level",
    "100",
    "-e",
    "plugged",
    "false",
  ]);
  if (device.viewport) {
    await runAdb(serial, [
      "shell",
      "wm",
      "size",
      `${device.viewport.width}x${device.viewport.height}`,
    ]);
    if (device.viewport.density) {
      await runAdb(serial, ["shell", "wm", "density", String(device.viewport.density)]);
    }
  }
}

async function waitForAndroidShowcaseScene(
  serial: string,
  scene: ShowcaseScene,
  timeoutMs = 300_000, // capture-only: first dev-client bundle takes ~65s on 4 vCPU
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const readyScene = await adbOutput(serial, [
      "shell",
      "run-as",
      ANDROID_PACKAGE,
      "cat",
      "files/lecturn-showcase-ready",
    ]).catch(() => "");
    if (readyScene.trim() === scene) return;
    await delay(500);
  }
  throw new Error(`Android showcase scene '${scene}' did not render within ${timeoutMs}ms.`);
}

async function writeAndroidShowcaseScene(serial: string, scene: ShowcaseScene): Promise<void> {
  await runAdb(serial, [
    "shell",
    `run-as ${ANDROID_PACKAGE} sh -c 'mkdir -p files && rm -f files/lecturn-showcase-ready && printf %s ${scene} > files/lecturn-showcase-scene'`,
  ]);
}

// Gesture/key-command toggles have no URL flags; set preferences separately from DEV_CLIENT_LAUNCH_FLAGS.
async function prepareAndroidShowcaseApp(serial: string): Promise<void> {
  const preferences = `<?xml version="1.0" encoding="utf-8" standalone="yes" ?>
<map>
  <boolean name="motionGestureEnabled" value="false" />
  <boolean name="touchGestureEnabled" value="false" />
  <boolean name="keyCommandsEnabled" value="false" />
</map>`;
  const encodedPreferences = Buffer.from(preferences).toString("base64");
  await runAdb(serial, [
    "shell",
    `run-as ${ANDROID_PACKAGE} sh -c 'mkdir -p shared_prefs && printf %s ${encodedPreferences} | base64 -d > shared_prefs/expo.modules.devmenu.sharedpreferences.xml'`,
  ]);
}

async function captureAndroid(
  capture: ShowcaseCapture & { readonly device: ShowcaseAndroidDevice },
  apkPath: string | null,
  outputDirectory: string,
  config: ShowcaseConfig,
  pairingUrls: ReadonlyArray<string>,
  registerCleanup: (cleanup: AndroidCaptureCleanup) => void,
): Promise<void> {
  const running = await runningAndroidAvds();
  const existingSerial = running.get(capture.device.avd);
  const startedByRunner = !existingSerial;
  let launchedEmulator: NodeChildProcess.ChildProcess | null = null;
  if (startedByRunner) {
    const installedAvds = (await commandOutput(androidSdkTool("emulator/emulator"), ["-list-avds"]))
      .split("\n")
      .map((value) => value.trim());
    if (!installedAvds.includes(capture.device.avd)) {
      throw new Error(
        `Android AVD '${capture.device.avd}' is not installed. Run emulator -list-avds.`,
      );
    }
    launchedEmulator = spawnProcess(
      androidSdkTool("emulator/emulator"),
      ["-avd", capture.device.avd, "-no-snapshot-load", "-no-boot-anim"],
      { stdio: "ignore", detached: true },
    );
    launchedEmulator.unref();
  }
  const serial =
    existingSerial ??
    (await waitForAndroidSerial(capture.device.avd).catch(async (error: unknown) => {
      if (launchedEmulator) await stopProcess(launchedEmulator);
      throw error;
    }));
  registerCleanup({ device: capture.device, serial, startedByRunner });
  await normalizeAndroidEmulator(capture.device, capture.appearance, serial);
  if (apkPath) {
    await runAdb(serial, ["install", "-r", apkPath]);
  }
  await runAdb(serial, ["shell", "pm", "clear", ANDROID_PACKAGE]);
  await runAdb(serial, [
    "shell",
    "pm",
    "grant",
    ANDROID_PACKAGE,
    "android.permission.POST_NOTIFICATIONS",
  ]);
  await prepareAndroidShowcaseApp(serial);
  await runAdb(serial, ["reverse", `tcp:${config.metroPort}`, `tcp:${config.metroPort}`]);
  const metroUrl = encodeURIComponent(`http://127.0.0.1:${config.metroPort}?disableOnboarding=1`);
  const firstScene = capture.scenes[0] ?? "threads";
  await runAdb(serial, [
    "shell",
    "am",
    "start",
    "-W",
    "-a",
    "android.intent.action.VIEW",
    "-d",
    `'${APP_SCHEME}://expo-development-client/?url=${metroUrl}&${DEV_CLIENT_LAUNCH_FLAGS}'`,
    "--es",
    "showcasePairingUrl",
    encodeAndroidPairingUrls(pairingUrls),
    "--es",
    "showcaseScene",
    firstScene,
    "--es",
    "showcaseTheme",
    capture.theme,
    ANDROID_PACKAGE,
  ]);
  let androidLarge = false;
  for (const [sceneIndex, shot] of capture.scenes.entries()) {
    const scene = showcaseBaseScene(shot);
    // A new font scale restarts the activity, which leaves the dev client blank: start a new process.
    await restoreCaptureWorkspace();
    if (sceneIndex > 0 && capture.scenes[sceneIndex - 1]!.startsWith("back-")) {
      // Capture-only (batch-b2da7f): Back may have left the app; bring its task to the front again.
      await runAdb(serial, ["shell", "monkey", "-p", ANDROID_PACKAGE, "-c", "android.intent.category.LAUNCHER", "1"]).catch(() => undefined);
      await delay(4_000);
    }
    let coldStart: Buffer | null = null;
    const androidFrame = () => new Promise<Buffer>((resolve, reject) => {
      NodeChildProcess.execFile(androidSdkTool("platform-tools/adb"), ["-s", serial, "exec-out", "screencap", "-p"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    });
    let freshProcess = (scene as string) === "dpop-relaunch" || (scene as string) === "cold-start";
    if ((scene as string).endsWith("-large") !== androidLarge) {
      androidLarge = !androidLarge;
      await runAdb(serial, ["shell", "settings", "put", "system", "font_scale", androidLarge ? "1.6" : "1.0"]);
      freshProcess = true;
      await delay(6_000);
    }
    if (freshProcess) {
      // The old process must be gone before the scene name is published.
      const appPid = async () => (await adbOutput(serial, ["shell", `pidof ${ANDROID_PACKAGE} || true`])).trim();
      const before = await appPid();
      await runAdb(serial, ["shell", "am", "force-stop", ANDROID_PACKAGE]);
      for (let i = 0; (await appPid()) !== ""; i += 1) {
        if (i > 30) throw new Error(`the app (pid ${before}) did not end`);
        await delay(1_000);
      }
      NodeProcess.stdout.write(`RELAUNCH android old pid ${before} is gone\n`);
    }
    if (sceneIndex > 0) await writeAndroidShowcaseScene(serial, scene);
    if (freshProcess) {
      // Capture-only: end the process and start the app again with a fresh pairing credential.
      const fresh = relaunchPairingUrls === null ? pairingUrls : await relaunchPairingUrls();
      await runAdb(serial, ["shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d",
        `'${APP_SCHEME}://expo-development-client/?url=${metroUrl}&${DEV_CLIENT_LAUNCH_FLAGS}'`,
        "--es", "showcasePairingUrl", encodeAndroidPairingUrls(fresh), "--es", "showcaseScene", scene,
        "--es", "showcaseTheme", capture.theme, ANDROID_PACKAGE]);
      if ((scene as string) === "cold-start") {
        coldStart = await captureColdStart(`${capture.device.id} ${capture.appearance}`, androidFrame);
      }
    }
    await waitForAndroidShowcaseScene(serial, scene);
    if ((scene as string) === "feed-time") coldStart = await captureColdStart(`feed-time ${capture.device.id}`, androidFrame, 24_000);
    if (scene === "agent-activity") {
      await snoozeAndroidSystemNotifications(serial);
      await runAdb(serial, ["shell", "cmd", "statusbar", "expand-notifications"]);
    }
    await delay(
      Math.max(
        config.settleDelayMs,
        // Capture-only (batch-a6f2ac): code scenes wait for the lexer like review does.
        scene === "review" || /^(?:code|md|feed|image|svg|terminal|pdf|files|tool|stave|question|compact)/.test(scene as string) ? 8_000 : (scene as string) === "composer-long" ? 10_000 : 5_000,
      ),
    );
    if (scene === "threads" && sceneIndex > 0) {
      // Capture-only: the threads scene keeps the last tab, so tap Chats/Threads like a user.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const match =
        /content-desc="(?:Chats|Threads)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml) ??
        /text="Chats"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
      const b = match ? match.slice(1).map(Number) : null;
      NodeProcess.stdout.write(`${shot} chats-tap node=${JSON.stringify(match?.[0]?.slice(0, 40) ?? null)} bounds=${JSON.stringify(b)}\n`);
      if (b) {
        await runAdb(serial, ["shell", "input", "tap", String(Math.round((b[0]! + b[2]!) / 2)), String(Math.round((b[1]! + b[3]!) / 2))]);
        await delay(4_000);
      }
    }
    if ((scene as string) === "settings-back") {
      // Capture-only: Android Back from the Settings page.
      await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
      await delay(3_000);
    }
    if ((scene as string) === "settings-select") {
      // Capture-only: tap a Settings list row; a phone shows the page, so go Back to the list first.
      const dump = () =>
        Promise.race([
          adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
          delay(30_000).then(() => ""),
        ]);
      const find = (xml: string) =>
        /text="Appearance"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml) ??
        /text="Notifications"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
      let match = find(await dump());
      let pressedBack = false;
      if (!match) {
        await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
        pressedBack = true;
        await delay(3_000);
        match = find(await dump());
      }
      const bounds = match ? match.slice(1).map(Number) : null;
      NodeProcess.stdout.write(
        `settings-select back=${pressedBack} row=${match?.[0]?.slice(0, 24) ?? "none"} bounds=${JSON.stringify(bounds)}\n`,
      );
      if (bounds) {
        const x = Math.round((bounds[0]! + bounds[2]!) / 2);
        const y = Math.round((bounds[1]! + bounds[3]!) / 2);
        await runAdb(serial, ["shell", "input", "tap", String(x), String(y)]);
      }
      await delay(4_000);
    }
    if (["thread-open", "thread-back", "decisions-back", "pr-watch-back"].includes(scene as string)) {
      // Capture-only: open a fixture thread from the list on screen, then Back for *-back.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const match =
        /text="((?:Make remote coding feel local|Put the command center in your pocket|Make Suspense transitions buttery|Ship the offline launch)[^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(
          xml,
        );
      const bounds = match ? match.slice(2).map(Number) : null;
      NodeProcess.stdout.write(
        `${scene} row=${JSON.stringify(match?.[1] ?? null)} bounds=${JSON.stringify(bounds)}\n`,
      );
      if (bounds) {
        const x = Math.round((bounds[0]! + bounds[2]!) / 2);
        const y = Math.round((bounds[1]! + bounds[3]!) / 2);
        await runAdb(serial, ["shell", "input", "tap", String(x), String(y)]);
        await delay(6_000);
        if ((scene as string).endsWith("-back")) {
          await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
          await delay(3_000);
        }
      }
    }
    if ((scene as string).endsWith("-end")) {
      // Capture-only: scroll the page to its end.
      const wmSize = await adbOutput(serial, ["shell", "wm", "size"]).catch(() => "");
      const size = /Override size: (\d+)x(\d+)/.exec(wmSize) ?? /(\d+)x(\d+)/.exec(wmSize);
      const w = size ? Number(size[1]) : 1080;
      const h = size ? Number(size[2]) : 1920;
      NodeProcess.stdout.write(`${scene} swipe in ${w}x${h}\n`);
      for (let i = 0; i < 8; i += 1) {
        await runAdb(serial, ["shell", "input", "swipe", String(Math.round(w * 0.6)), String(Math.round(h * 0.75)), String(Math.round(w * 0.6)), String(Math.round(h * 0.25)), "300"]);
        await delay(800);
      }
      await delay(2_000);
    }
    if ((scene as string) === "draft-long") {
      // Capture-only (batch-98882808): type a long draft into the new-task composer.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const nodes = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]);
      const field =
        nodes.find((n) => /(?:hint|text)="Ask anything"/.test(n)) ??
        [...nodes].reverse().find((n) => n.includes('class="android.widget.EditText"'));
      const b = field ? /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(field)?.slice(1).map(Number) ?? null : null;
      NodeProcess.stdout.write(`draft-long field=${JSON.stringify(b)}\n`);
      if (b) {
        await runAdb(serial, ["shell", "input", "tap", String(Math.round((b[0]! + b[2]!) / 2)), String(Math.round((b[1]! + b[3]!) / 2))]);
        await delay(2_000);
        const words = "Plan the offline launch checklist for the remote handoff, keep the composer above the keyboard while the draft grows, open review on Changes, then summarize anything that still looks off before the beta goes out this week".split(" ");
        for (let i = 0; i < words.length; i += 8) {
          const chunk = (i > 0 ? " " : "") + words.slice(i, i + 8).join(" ");
          await runAdb(serial, ["shell", "input", "text", chunk.replace(/ /g, "%s")]);
          await delay(800);
        }
        await delay(4_000);
      }
    }
    if ((scene as string) === "settings-labs-on") {
      // Capture-only (batch-001704): turn on each "Beta: Linked environments" switch that is off.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const nodes = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]);
      const switches = nodes.filter(
        (n) => /content-desc="(?:Moonbase Terminal|Kernel Cabin|Suspense Station)"/.test(n) && /checkable="true"/.test(n),
      );
      NodeProcess.stdout.write(`settings-labs-on switches=${switches.length} off=${switches.filter((n) => /checked="false"/.test(n)).length}\n`);
      for (const n of switches.filter((x) => /checked="false"/.test(x))) {
        const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n)?.slice(1).map(Number);
        if (!b) continue;
        await runAdb(serial, ["shell", "input", "tap", String(Math.round((b[0]! + b[2]!) / 2)), String(Math.round((b[1]! + b[3]!) / 2))]);
        await delay(2_500);
      }
      await delay(3_000);
    }
    if (shot === "thread~5" || shot === "thread~15") {
      // Capture-only: open the thread's files inspector so the next scene starts with it open.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const match = /content-desc="Open files"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
      const b = match ? match.slice(1).map(Number) : null;
      NodeProcess.stdout.write(`${shot} open-files bounds=${JSON.stringify(b)}\n`);
      if (b) {
        await runAdb(serial, ["shell", "input", "tap", String(Math.round((b[0]! + b[2]!) / 2)), String(Math.round((b[1]! + b[3]!) / 2))]);
        await delay(4_000);
      }
    }
    if (shot === "thread~1" || shot === "thread~3") {
      // Capture-only (batch-bf69f7): clear the thread composer, then type "/si" (~1) or "/" (~3) to open the slash menu.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const nodes = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]);
      const field = [...nodes].reverse().find((n) => n.includes('class="android.widget.EditText"'));
      const b = field ? /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(field)?.slice(1).map(Number) ?? null : null;
      NodeProcess.stdout.write(`${shot} slash field=${JSON.stringify(b)}\n`);
      if (b) {
        await runAdb(serial, ["shell", "input", "tap", String(Math.round((b[0]! + b[2]!) / 2)), String(Math.round((b[1]! + b[3]!) / 2))]);
        await delay(2_000);
        await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_MOVE_END", ...Array.from({ length: 40 }, () => "KEYCODE_DEL")]);
        await delay(1_000);
        await runAdb(serial, ["shell", "input", "text", shot === "thread~1" ? "/si" : "/"]);
        await delay(4_000);
      }
    }
    // Capture-only (batch-d02607): ~6 hides the split sidebar, ~8 widens the tablet window, ~9 widens and opens files.
    const wideShot = /~[89]$/.test(shot) && (capture.device.viewport?.width ?? 0) >= 1440;
    const tapDesc = async (pattern: RegExp, what: string) => {
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const node = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => pattern.test(n));
      const b = node ? /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number) ?? null : null;
      const descs = [...xml.matchAll(/content-desc="([^"]+)"/g)].map((m) => m[1]).slice(0, 40);
      NodeProcess.stdout.write(`${shot} ${what} bounds=${JSON.stringify(b)} descs=${JSON.stringify(descs)}\n`);
      if (b) await runAdb(serial, ["shell", "input", "tap", String(Math.round((b[0]! + b[2]!) / 2)), String(Math.round((b[1]! + b[3]!) / 2))]);
      await delay(4_000);
      return b !== null;
    };
    if (wideShot && capture.device.viewport) {
      await runAdb(serial, ["shell", "wm", "size", `${capture.device.viewport.height}x${capture.device.viewport.width}`]);
      await delay(6_000);
    }
    if (shot.endsWith("~4")) await tapDesc(/content-desc="Decisions for [^"]*"/, "decisions");
    if (shot.endsWith("~7")) {
      // Capture-only (batch-d02607): open the first Contextual page from the Settings list.
      const contextual = /(?:text|content-desc)="Sources and membership[^"]*"/;
      if (!(await tapDesc(contextual, "contextual"))) {
        await runAdb(serial, ["shell", "input", "swipe", "500", "1500", "500", "700", "400"]);
        await delay(2_000);
        await tapDesc(contextual, "contextual");
      }
      await delay(3_000);
    }
    if (shot.endsWith("~9")) await tapDesc(/content-desc="(?:Open files|Show inspector|Files)"/, "open-files");
    const sidebarHidden = shot.endsWith("~6")
      ? await tapDesc(/content-desc="(?:Maximize content|Hide sidebar|Hide thread sidebar|Collapse sidebar|Close sidebar)"/, "hide-sidebar")
      : false;
    if (["pr-actions", "thread-menu", "composer-mic"].includes(scene as string)) {
      // Capture-only (batch-4a7fdc): open the PR actions menu, long-press the fixture row, or tap the mic.
      let xml = "";
      for (let attempt = 0; attempt < 4 && !xml.includes("<node"); attempt += 1) {
        if (attempt > 0) await delay(3_000);
        xml = await Promise.race([
          adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
          delay(30_000).then(() => ""),
        ]);
      }
      const nodes = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]);
      const pattern =
        (scene as string) === "pr-actions"
          ? /content-desc="(?:More actions|[^"]* actions)"/
          : (scene as string) === "composer-mic"
            ? /content-desc="(?:Start dictation|Open microphone settings)"/
            : /(?:text|content-desc)="Make remote coding feel local[^"]*"/;
      const node = nodes.find((n) => pattern.test(n));
      const b = node ? /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number) ?? null : null;
      const descs = nodes.map((n) => /content-desc="([^"]+)"/.exec(n)?.[1]).filter(Boolean).slice(0, 60);
      NodeProcess.stdout.write(`${shot} target=${JSON.stringify(node?.slice(0, 80) ?? null)} bounds=${JSON.stringify(b)} descs=${JSON.stringify(descs)}\n`);
      if (b) {
        const x = String(Math.round((b[0]! + b[2]! ) / 2));
        const y = String(Math.round((b[1]! + b[3]!) / 2));
        if ((scene as string) === "thread-menu") await runAdb(serial, ["shell", "input", "swipe", x, y, x, y, "1200"]);
        else await runAdb(serial, ["shell", "input", "tap", x, y]);
        await delay(4_000);
      }
    }
    // Capture-only (batch-93ac95): open a thread bar menu or the Home filter menu by its button label.
    const barMenu = ({
      "home-filter": /content-desc="Filter threads"/,
      "thread-git": /content-desc="(?:Git controls|Open git controls)"/,
      "thread-terminal": /content-desc="(?:Terminal|Open terminal)"/,
      "thread-actions": /content-desc="(?:Thread actions|Squire tracking)"/,
      "review-files": /content-desc="Show changed files"/,
    } as Record<string, RegExp>)[scene as string];
    if ((scene as string) === "review-files") await delay(8_000);
    // main a9708af6 keeps terminal/git/fork in the thread bar overflow, so fall back to "More actions".
    if (barMenu !== undefined && !(await tapDesc(barMenu, "bar-menu")) && scene !== "home-filter" && (scene as string) !== "review-files") {
      await tapDesc(/content-desc="More actions"/, "bar-menu-overflow");
    }
    if ((scene as string) === "review-files") {
      // Capture-only (batch-93ac95 R2): scroll the Changed files pane once, then let it settle.
      const wm = await adbOutput(serial, ["shell", "wm", "size"]).catch(() => "");
      const m = /Override size: (\d+)x(\d+)/.exec(wm) ?? /(\d+)x(\d+)/.exec(wm);
      const [w, h] = m ? [Number(m[1]), Number(m[2])] : [1080, 1920];
      await delay(3_000);
      await runAdb(serial, ["shell", "input", "swipe", String(Math.round(w * 0.8)), String(Math.round(h * 0.6)), String(Math.round(w * 0.8)), String(Math.round(h * 0.45)), "400"]).catch(() => undefined);
      await delay(3_000);
    }
    // Capture-only (batch-89fa7d): long-press the Markdown image, switch the review section and back,
    // or open (and for *-closed close) a filter pill; Back after the shot closes what stays open.
    const nativeScene = scene as string;
    let closeAfterShot = nativeScene === "pr-actions";
    if (nativeScene === "md-image") {
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const node = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => /content-desc="Handoff map"/.test(n));
      const b = node ? /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number) ?? null : null;
      NodeProcess.stdout.write(`${shot} image bounds=${JSON.stringify(b)}\n`);
      if (b) {
        const x = String(Math.round((b[0]! + b[2]!) / 2));
        const y = String(Math.round((b[1]! + b[3]!) / 2));
        await runAdb(serial, ["shell", "input", "swipe", x, y, x, y, "1200"]);
        await delay(4_000);
        closeAfterShot = true;
      }
    }
    if (nativeScene === "review-switch") {
      await delay(6_000);
      for (const section of [/(?:text|content-desc)="Uncommitted"/, /(?:text|content-desc)="Changes"/]) {
        if (!(await tapDesc(/content-desc="Select diff"/, "review-menu"))) {
          await tapDesc(/content-desc="More actions"/, "review-menu-overflow");
          await tapDesc(/(?:text|content-desc)="Select diff"/, "review-menu-item");
        }
        await tapDesc(section, "review-section");
        await delay(4_000);
      }
    }
    const pill = ({
      // Android Home has no environment pill; its app bar "Filter threads" menu stands in.
      "home-pill": /content-desc="(?:Filter threads by environment|Filter threads)"/,
      "home-pill-closed": /content-desc="(?:Filter threads by environment|Filter threads)"/,
      "pulls-pill": /content-desc="Filter by state"/,
      "pulls-pill-closed": /content-desc="Filter by state"/,
    } as Record<string, RegExp>)[nativeScene];
    if (pill !== undefined) {
      await delay(2_000);
      // Back only when the pill opened something: on the root screen it would leave the app.
      const opened = await tapDesc(pill, "pill");
      if (opened && nativeScene.endsWith("-closed")) {
        await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
        await delay(3_000);
      } else closeAfterShot = opened;
    }
    if (shot === "environment-detail~2") {
      // Capture-only (batch-4a7fdc): scroll the environment page down to its Providers rows.
      const wmSize = await adbOutput(serial, ["shell", "wm", "size"]).catch(() => "");
      const size = /Override size: (\d+)x(\d+)/.exec(wmSize) ?? /(\d+)x(\d+)/.exec(wmSize);
      const w = size ? Number(size[1]) : 1080;
      const h = size ? Number(size[2]) : 1920;
      for (let i = 0; i < 2; i += 1) {
        await runAdb(serial, ["shell", "input", "swipe", String(Math.round(w * 0.7)), String(Math.round(h * 0.7)), String(Math.round(w * 0.7)), String(Math.round(h * 0.35)), "400"]);
        await delay(1_000);
      }
      await delay(2_000);
    }
    if ((scene as string) === "drafts-swipe") {
      // Capture-only: open the swipe action on the first unsent row.
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      const match =
        /(?:text|content-desc)="[^"]*Ship the offline[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
      const bounds = match ? match.slice(1).map(Number) : null;
      const y = bounds ? Math.round((bounds[1]! + bounds[3]!) / 2) : 910;
      const right = bounds ? bounds[2]! - 10 : 900;
      const left = bounds ? bounds[0]! : 250;
      NodeProcess.stdout.write(`drafts-swipe bounds=${JSON.stringify(bounds)} y=${y} ${right}->${left}\n`);
      await runAdb(serial, ["shell", "input", "swipe", String(right), String(y), String(left), String(y), "450"]);
      await delay(1_500);
    }
    if (shot === "threads~11") {
      // Capture-only (batch-bf69f7 R2): real taps: thread row, then Open files, then the Usage rail/tab button.
      await tapDesc(/(?:text|content-desc)="Make remote coding feel local[^"]*"/, "r2-thread-row");
      await delay(3_000);
      await tapDesc(/content-desc="(?:Open files|Show inspector|Files)"/, "r2-open-files");
      await delay(3_000);
      await tapDesc(/(?:content-desc|text)="Usage"/, "r2-usage-tab");
      await delay(5_000);
    }
    if (["usage", "usage~2", "settings~2", "threads~11"].includes(shot)) {
      // Capture-only (batch-bf69f7 R2): print the view hierarchy, window/IME state and RN logcat tail.
      const tag = `R2DIAG ${capture.device.id} ${shot}`;
      const xml = await Promise.race([
        adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
        delay(30_000).then(() => ""),
      ]);
      for (const n of xml.match(/<node [^>]*>/g) ?? []) {
        const attr = (k: string) => new RegExp(`${k}="([^"]*)"`).exec(n)?.[1] ?? "";
        NodeProcess.stdout.write(`${tag} NODE ${attr("bounds")} ${attr("class")} id=${attr("resource-id")} desc=${attr("content-desc").slice(0, 60)} text=${attr("text").slice(0, 60)}\n`);
      }
      const win = await adbOutput(serial, ["shell", "dumpsys", "window"]).catch(() => "");
      for (const line of win.split("\n").filter((l) => /mCurrentFocus|ime|inset/i.test(l)).slice(0, 80)) NodeProcess.stdout.write(`${tag} WIN ${line.trim()}\n`);
      const log = await adbOutput(serial, ["logcat", "-d", "-t", "6000", "-v", "time"]).catch(() => "");
      for (const line of log.split("\n").filter((l) => /ReactNative|ReactNativeJS|RNScreens/.test(l)).slice(-300)) NodeProcess.stdout.write(`${tag} LOG ${line.trim()}\n`);
    }
    // Capture-only (batch-112b85): run the scene's steps by text, description or screen fraction.
    const captureSteps = CAPTURE_STEPS[scene as string];
    type AndroidHit = { readonly x: number; readonly y: number; readonly label: string; readonly left?: number; readonly right?: number };
    const androidHits = async (pattern: RegExp, fieldsOnly: boolean): Promise<AndroidHit[]> => {
      let xml = "";
      for (let attempt = 0; attempt < 4 && !xml.includes("<node"); attempt += 1) {
        if (attempt > 0) await delay(2_000);
        xml = await Promise.race([
          adbOutput(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]).catch(() => ""),
          delay(30_000).then(() => ""),
        ]);
      }
      const nodes = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]);
      const hits = nodes.flatMap((n) => {
        if (fieldsOnly && !n.includes('class="android.widget.EditText"')) return [];
        const labels = ["text", "content-desc", "hint"].map((k) => new RegExp(` ${k}="([^"]*)"`).exec(n)?.[1] ?? "");
        const label = labels.find((l) => (fieldsOnly || l !== "") && pattern.test(l));
        const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n)?.slice(1).map(Number);
        if (label === undefined || !b || b[2]! <= b[0]! || b[3]! <= b[1]!) return [];
        return [{ x: Math.round((b[0]! + b[2]!) / 2), y: Math.round((b[1]! + b[3]!) / 2), label, left: b[0]!, right: b[2]! }];
      });
      if (hits.length === 0) {
        const seen = nodes.map((n) => / text="([^"]+)"/.exec(n)?.[1] ?? / content-desc="([^"]+)"/.exec(n)?.[1]).filter(Boolean);
        NodeProcess.stdout.write(`${shot} no match ${String(pattern)} labels=${JSON.stringify(seen.slice(0, 80))}\n`);
      }
      return hits;
    };
    const androidPick = (hits: AndroidHit[], last?: boolean) => (last ? [...hits].sort((a, b) => a.y - b.y).at(-1) : hits[0]);
    const viewport = capture.device.viewport ?? { width: 1080, height: 1920 };
    let acted = (captureSteps?.steps.length ?? 0) === 0;
    for (const step of captureSteps?.steps ?? []) {
      if (step.only === "ios") continue;
      const pattern = step.tap ?? step.press ?? step.field ?? step.drag ?? step.reorder;
      let at: AndroidHit | undefined;
      if (step.tapAt) at = { x: Math.round(viewport.width * step.tapAt[0]), y: Math.round(viewport.height * step.tapAt[1]), label: "point" };
      else if (step.pressAt) at = { x: Math.round(viewport.width * step.pressAt[0]), y: Math.round(viewport.height * step.pressAt[1]), label: "point" };
      else if (pattern) {
        const found = await androidHits(pattern, step.field !== undefined);
        const beside = step.detail ? found.filter((h) => h.x > viewport.width * 0.45) : [];
        at = androidPick(beside.length > 0 ? beside : found, step.last);
        if (!at && step.field) {
          const opener = androidPick(await androidHits(step.field, false));
          if (opener) {
            await runAdb(serial, ["shell", "input", "tap", String(opener.x), String(opener.y)]);
            await delay(2_500);
            at = androidPick(await androidHits(/.*/, true));
          }
        }
      }
      NodeProcess.stdout.write(`STEP ${shot} ${capture.device.id} ${JSON.stringify({ ...step, pattern: pattern ? String(pattern) : undefined })} at=${JSON.stringify(at ?? null)}\n`);
      if (step.wait && (scene as string) === "home-search-late") coldStart = await captureColdStart(`home-search-late ${capture.device.id}`, androidFrame, 24_000);
      else if (step.wait) await delay(step.wait);
      if (step.hostEdit) await editCaptureWorkspace();
      else if (step.link) await runAdb(serial, ["shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", `'${APP_SCHEME}://${step.link}'`, ANDROID_PACKAGE]);
      else if (step.back) await runAdb(serial, ["shell", "input", "keyevent", "4"]);
      else if (step.doubleTap) {
        const point = `${Math.round(viewport.width * step.doubleTap[0])} ${Math.round(viewport.height * step.doubleTap[1])}`;
        await runAdb(serial, ["shell", `(input tap ${point} &); sleep 0.12; input tap ${point}`]);
      }
      else if (step.type !== undefined) await runAdb(serial, ["shell", "input", "text", step.type.replace(/ /g, "%s")]);
      else if (step.swipe) {
        const [x1, y1, x2, y2] = step.swipe;
        await runAdb(serial, ["shell", "input", "swipe", String(Math.round(viewport.width * x1)), String(Math.round(viewport.height * y1)), String(Math.round(viewport.width * x2)), String(Math.round(viewport.height * y2)), "500"]);
      } else if (at && step.reorder) {
        const heading = androidPick(await androidHits(/^Pinned/, false), false);
        const end = (heading?.y ?? at.y) + 24;
        const path = Array.from({ length: 15 }, (_, i) => Math.round(at.y + ((end - at.y) * (i + 1)) / 15));
        await runAdb(serial, ["shell", [`input motionevent DOWN ${at.x} ${at.y}`, "sleep 0.5", ...path.map((y) => `input motionevent MOVE ${at.x} ${y}`), "sleep 0.8", `input motionevent UP ${at.x} ${end}`].join("; ")]);
        await delay(2_500);
        const order = (await androidHits(/^(?:Reorder |Pinned)/, false)).map((h) => `${h.label}@${h.y}`);
        NodeProcess.stdout.write(`REORDER heading=${heading?.y} end=${end} order=${JSON.stringify(order)}\n`);
      } else if (at && step.drag) {
        const right = (at.right ?? at.x) - 16;
        const to = Math.round(right - (right - (at.left ?? 0)) * 0.45);
        await runAdb(serial, ["shell", "input", "swipe", String(right), String(at.y), String(to), String(at.y), "450"]);
      } else if (at && (step.press || step.pressAt)) {
        await runAdb(serial, ["shell", "input", "swipe", String(at.x), String(at.y), String(at.x), String(at.y), "1200"]);
      } else if (at) await runAdb(serial, ["shell", "input", "tap", String(at.x), String(at.y)]);
      else if (step.optional || step.wait) continue;
      else break;
      acted = true;
      await delay(2_500);
    }
    if (captureSteps) await delay(2_500);
    const destination = NodePath.join(
      showcaseCaptureDirectory(outputDirectory, capture),
      showcaseShotFile(shot),
    );
    const png = await new Promise<Buffer>((resolve, reject) => {
      NodeChildProcess.execFile(
        androidSdkTool("platform-tools/adb"),
        ["-s", serial, "exec-out", "screencap", "-p"],
        { cwd: REPO_ROOT, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        },
      );
    });
    let shotPng = coldStart ?? png;
    const wide = wideShot ? PNG.sync.read(png) : null;
    if (wide && wide.width > wide.height) {
      // Store validation wants portrait: keep wide frames rotated 90 degrees clockwise.
      const out = new PNG({ width: wide.height, height: wide.width });
      for (let y = 0; y < wide.height; y += 1) {
        for (let x = 0; x < wide.width; x += 1) {
          const from = (y * wide.width + x) * 4;
          const to = (x * wide.height + (wide.height - 1 - y)) * 4;
          for (let c = 0; c < 4; c += 1) out.data[to + c] = wide.data[from + c]!;
        }
      }
      shotPng = PNG.sync.write(out);
    }
    await NodeFSP.writeFile(destination, shotPng);
    if (scene === "agent-activity") {
      await runAdb(serial, ["shell", "cmd", "statusbar", "collapse"]);
    }
    if (sidebarHidden) await tapDesc(/content-desc="(?:Show sidebar|Show thread sidebar|Open sidebar|Expand sidebar)"/, "show-sidebar");
    // Back only when a step acted: on the root screen it would leave the app.
    if (captureSteps?.close && acted) {
      // The dialogs' own Cancel first; Back closes menus, sheets and previews.
      const button = captureSteps.close === "dismiss" ? undefined : androidPick(await androidHits(captureSteps.close, false), true);
      if (button) await runAdb(serial, ["shell", "input", "tap", String(button.x), String(button.y)]);
      else await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
      await delay(2_000);
    }
    if (barMenu !== undefined || closeAfterShot) {
      // Capture-only (batch-93ac95): Back closes the menu (or main's pushed page) so later scenes stay clear.
      await runAdb(serial, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
      await delay(2_000);
    }
    if (wideShot && capture.device.viewport) {
      await runAdb(serial, ["shell", "wm", "size", `${capture.device.viewport.width}x${capture.device.viewport.height}`]);
      await delay(4_000);
    }
    await finalizeCapture(destination, capture.device);
  }
  if (androidLarge) await runAdb(serial, ["shell", "settings", "put", "system", "font_scale", "1.0"]);
  // Capture-only: print the crash buffer so native crashes show in the run log.
  const crash = await adbOutput(serial, ["logcat", "-d", "-b", "crash"]).catch(() => "");
  NodeProcess.stdout.write(`ANDROID-CRASH-BUFFER ${capture.device.id} lines=${crash.trim() ? crash.trim().split("\n").length : 0}\n${crash}\n`);
  // Capture-only (batch-a6f2ac): lexer link health (Nitro highlights) and React errors in logcat.
  const lexerLog = (await commandOutput(androidSdkTool("platform-tools/adb"), ["-s", serial, "logcat", "-d", "-v", "time"], { maxBuffer: 256 * 1024 * 1024 }).catch(() => "")).split("\n")
    .filter((line) => LEXER_LOG_PATTERN.test(line));
  NodeProcess.stdout.write(`LEXER-LOG ${capture.device.id} ${capture.appearance} lines=${lexerLog.length}\n${lexerLog.slice(-200).map((l) => `LEXER-LOG ${l}`).join("\n")}\n`);
}

// Capture-only (batch-112b85): what the harness does after a scene lands, on both platforms.
// Points are fractions of the screen; `last` takes the lowest match (menus, the newest fold).
type CaptureStep = {
  readonly tap?: RegExp;
  readonly field?: RegExp;
  readonly press?: RegExp;
  readonly pressAt?: readonly [number, number];
  readonly swipe?: readonly [number, number, number, number];
  readonly type?: string;
  /** Prefers matches in the page beside the settings list, which repeats the environment names. */
  readonly detail?: true;
  readonly doubleTap?: readonly [number, number];
  /** iOS: a short tap at a point, such as the feed's margin to close the keyboard. */
  readonly tapAt?: readonly [number, number];
  readonly last?: boolean;
  readonly only?: "ios" | "android";
  /** Points added to the tap on iOS, for an image above its caption. */
  readonly dy?: number;
  /** Android back key; with the keyboard up it only hides the keyboard. */
  readonly back?: boolean;
  /** Milliseconds to wait before the step's action. */
  readonly wait?: number;
  /** Android: drags the matched row left by 45% of its width. */
  readonly drag?: RegExp;
  /** iOS: a video of the steps between start and stop. */
  readonly film?: "start" | "stop";
  /** iOS: a real tap on the match, timed like the other steps (F9). */
  readonly timedTap?: RegExp;
  /** iOS: keeps a picture under this name in the part's folder. */
  readonly keep?: string;
  /** iOS: taps a tab at the bottom and keeps a picture of the page 10 s later. */
  readonly tab?: RegExp;
  /** Goes on with the next step when nothing matches. */
  readonly optional?: true;
  /** Changes a file of the first server's workspace, as an agent would; the next scene restores it. */
  readonly hostEdit?: true;
  /** Opens an app link while the app runs. */
  readonly link?: string;
  /** Drags the matched handle up onto the Pinned heading. */
  readonly reorder?: RegExp;
};
let captureWorkspace: string | null = null;
let captureHostEdit: { readonly path: string; readonly before: string } | null = null;
async function editCaptureWorkspace(): Promise<void> {
  if (captureWorkspace === null || captureHostEdit !== null) return;
  const path = NodePath.join(captureWorkspace, "apps/mobile/src/features/home/environmentPresence.ts");
  const before = await NodeFSP.readFile(path, "utf8");
  captureHostEdit = { path, before };
  await NodeFSP.writeFile(path, `${before}\nexport const CHANGED_BY_THE_AGENT = true;\n`);
}
async function restoreCaptureWorkspace(): Promise<void> {
  if (captureHostEdit === null) return;
  await NodeFSP.writeFile(captureHostEdit.path, captureHostEdit.before);
  captureHostEdit = null;
}
// Capture-only (batch-b2da7f): the distinct frames of a cold start as one 4 by 4 grid with the device's aspect ratio.
async function captureColdStart(what: string, take: () => Promise<Buffer>, forMs = 75_000): Promise<Buffer | null> {
  const kept: Array<{ readonly at: number; readonly png: PNG }> = [];
  const start = Date.now();
  let last: Buffer | null = null;
  while (Date.now() - start < forMs) {
    const at = Date.now() - start;
    const bytes = await take().catch(() => null);
    if (bytes !== null && (last === null || !screenshotsMatch(last, bytes))) {
      last = bytes;
      kept.push({ at, png: PNG.sync.read(bytes) });
    }
    await delay(150);
  }
  const step = Math.max(1, (kept.length - 1) / 15);
  const cells = kept.length <= 16 ? kept : Array.from({ length: 16 }, (_, i) => kept[Math.round(i * step)]!);
  NodeProcess.stdout.write(`COLD-START ${what} distinct=${kept.length} at=${JSON.stringify(kept.map((k) => k.at))} cells=${JSON.stringify(cells.map((k) => k.at))}\n`);
  const first = cells[0]?.png;
  if (first === undefined) return null;
  const out = new PNG({ width: first.width, height: first.height });
  out.data.fill(255);
  for (const [index, { png }] of cells.entries()) {
    const left = (index % 4) * Math.floor(out.width / 4);
    const top = Math.floor(index / 4) * Math.floor(out.height / 4);
    for (let y = 0; y < Math.floor(out.height / 4) - 4; y += 1) {
      for (let x = 0; x < Math.floor(out.width / 4) - 4; x += 1) {
        for (let c = 0; c < 4; c += 1) {
          let sum = 0;
          for (let dy = 0; dy < 4; dy += 1) for (let dx = 0; dx < 4; dx += 1) sum += png.data[((y * 4 + dy) * png.width + x * 4 + dx) * 4 + c] ?? 0;
          out.data[((top + y) * out.width + left + x) * 4 + c] = c === 3 ? 255 : Math.round(sum / 16);
        }
      }
    }
  }
  return PNG.sync.write(out);
}
const CAPTURE_THREAD_ROW = /^Make remote coding feel local/;
const CAPTURE_STEPS: Partial<
  Record<string, { readonly steps: ReadonlyArray<CaptureStep>; readonly close?: "dismiss" | RegExp }>
> = {
  "catalog-forms": { steps: [{ tap: /^Forms$/ }, { field: /^Search examples$/ }, { type: "hand" }] },
  "catalog-feedback": { steps: [{ tap: /^Feedback$/ }] },
  "catalog-dialog": { steps: [{ tap: /^Feedback$/ }, { tap: /^Dialog$/ }], close: /^Cancel$/ },
  "catalog-prompt": { steps: [{ tap: /^Feedback$/ }, { tap: /^Prompt$/ }], close: /^Cancel$/ },
  "catalog-sheet": { steps: [{ tap: /^Projects(?:, ?4)?$/, last: true }], close: /^(?:Close|Done|Close Example sheet)$/ },
  "scheduled-thread": {
    steps: [
      { swipe: [0.7, 0.7, 0.7, 0.3] },
      { tap: /^Runs go to/ },
      { tap: /^One thread, same conversation$/, last: true },
      { tap: /^Thread(?:,.*)?$/, last: true },
    ],
  },
  "code-file-select": { steps: [{ pressAt: [0.6, 0.35] }], close: "dismiss" },
  "image-open": { steps: [{ tap: /^Handoff map$/, dy: -60 }], close: /^(?:Close|Done|Close preview|Close image)$/ },
  "feed-up": { steps: [{ swipe: [0.7, 0.35, 0.7, 0.75] }, { swipe: [0.7, 0.35, 0.7, 0.75] }] },
  "feed-expand": { steps: [{ tap: /^Worked for/, last: true }] },
  "feed-collapse": { steps: [{ tap: /^Worked for/, last: true }, { tap: /^Worked for/, last: true }] },
  "composer-at": { steps: [{ field: /.*/, last: true }, { type: "@re" }] },
  "thread-kb": { steps: [{ field: /.*/, last: true }] },
  "thread-kb-closed": { steps: [{ field: /.*/, last: true }, { back: true, only: "android" }, { tapAt: [0.02, 0.3], only: "ios" }] },
  "terminal-menu": { steps: [{ pressAt: [0.6, 0.3] }], close: "dismiss" },
  "terminal-select": { steps: [{ pressAt: [0.6, 0.3] }, { tap: /^Select Text$/ }], close: /^Done$/ },
  "home-search": { steps: [{ field: /^(?:Search(?: threads)?|Suchen|Threads durchsuchen|検索|スレッドを検索)$/ }, { type: "hand" }] },
  "home-search-late": { steps: [{ field: /^(?:Search(?: threads)?|Suchen|Threads durchsuchen|検索|スレッドを検索)$/ }, { type: "hand" }, { wait: 15_000 }] },
  "thread-menu": { steps: [], close: "dismiss" },
  "thread-snooze": { steps: [{ press: CAPTURE_THREAD_ROW }, { tap: /^Snooze$/, last: true }], close: "dismiss" },
  "thread-autosettle": {
    steps: [
      { press: CAPTURE_THREAD_ROW },
      { tap: /^More$/, last: true, only: "ios" },
      { tap: /^Auto-settle behavior$/, last: true },
    ],
    close: "dismiss",
  },
  "snooze-custom": {
    steps: [{ press: CAPTURE_THREAD_ROW }, { tap: /^Snooze$/, last: true }, { tap: /^Custom…$/, last: true }],
    close: /^(?:Cancel|Cancel custom snooze)$/,
  },
};

Object.assign(CAPTURE_STEPS, {
  // Capture-only (batch-7c1d58).
  "voice-env": { steps: [{ tap: /^Moonbase Terminal/, detail: true }], close: /^Cancel$/ },
  "voice-method": { steps: [{ tap: /^Moonbase Terminal/, detail: true }, { tap: /^Use environment$/ }], close: /^This device/ },
  "snooze-duration": {
    steps: [{ press: CAPTURE_THREAD_ROW }, { tap: /^Snooze$/, last: true }, { tap: /^Custom…$/, last: true }, { tap: /^Duration$/, last: true }],
    close: /^(?:Cancel|Cancel custom snooze)$/,
  },
  "split-menu": { steps: [{ tap: /^Merge options$/ }], close: "dismiss" },
  "pdf-zoom": { steps: [{ doubleTap: [0.7, 0.45], only: "android" }] },
  "pdf-open": { steps: [{ tap: /^(?:More|More actions|File actions|File options)$/ }, { tap: /^Open PDF$/, last: true }], close: /^(?:Close|Done|Close preview)$/ },
  "files-sheet": { steps: [{ tap: /^(?:Open files|Files)$/ }], close: /^(?:Close files|Close inspector)$/ },
  "files-scroll": { steps: [{ tap: /^(?:Open files|Files)$/ }, { swipe: [0.4, 0.8, 0.4, 0.55] }, { swipe: [0.4, 0.85, 0.4, 0.5] }], close: /^(?:Close files|Close inspector)$/ },
  "tool-commands": { steps: [{ tap: /^Worked for|gearbeitet$|作業しました$/ }, { tap: /^Ran \d+ command|^\d+ Befehle? ausgeführt|^\d+ 個のコマンド/, last: true }] },
  "tool-command-open": { steps: [{ tap: /^Worked for/ }, { tap: /^Ran \d+ command/, last: true }, { tap: /for f in boot-log|git log --oneline/ }] },
  "usage-large": { steps: [{ tap: /^Cost$/ }] },
  "rail-sidebar": { steps: [{ tap: /^(?:Show sidebar|Show thread sidebar)$/ }], close: /^Hide sidebar$/ },
  // Capture-only (batch-e41a7c).
  "lang-es-page": { steps: [{ tap: /^Español$/ }] },
  "lang-en": { steps: [{ tap: /^English$/ }] },
  "lang-en-wait": { steps: [{ tap: /^English$/ }, { wait: 45_000 }] },
  "shelf-snoozed": { steps: [{ tap: /^Snoozed\b/ }] },
  "accounts-working": { steps: [{ tap: /^Working\b/ }] },
  "compact-kept": { steps: [{ tap: /^(?:Keep the full history$|Next send (?:compacts|keeps))/ }] },
  "settings-search": { steps: [], close: /^(?:Close search|Cancel|Close)$/ },
  "question-preview-end": { steps: [{ swipe: [0.3, 0.6, 0.3, 0.3], only: "ios" }, { swipe: [0.3, 0.6, 0.3, 0.3], only: "ios" }, { swipe: [0.6, 0.55, 0.6, 0.32], only: "android" }, { swipe: [0.6, 0.55, 0.6, 0.32], only: "android" }, { swipe: [0.6, 0.55, 0.6, 0.32], only: "android" }, { swipe: [0.6, 0.55, 0.6, 0.32], only: "android" }, { swipe: [0.6, 0.55, 0.6, 0.32], only: "android" }, { swipe: [0.6, 0.55, 0.6, 0.32], only: "android" }, { swipe: [0.6, 0.72, 0.6, 0.42] }, { swipe: [0.6, 0.72, 0.6, 0.42] }] },
  "terminal-long-up": { steps: Array.from({ length: 10 }, () => ({ swipe: [0.6, 0.3, 0.6, 0.75] as const })) },
  "search-empty": { steps: [{ field: /^(?:Search(?: threads)?|Suchen|Threads durchsuchen|検索|スレッドを検索)$/ }, { type: "zzqqxx" }], close: /^(?:Close search|Cancel|Close)$/ },
  "thread-swipe": { steps: [{ drag: CAPTURE_THREAD_ROW, only: "android" }] },
  // A user's way to the changes: the pull request rests, then a real tap on a file. Nothing but the page is built (F9).
  "pull-request~33": { steps: [{ wait: 20_000 }, { keep: "before" }, { timedTap: /^View diff for .*handoff\.ts/ }, { keep: "after" }] },
  "pull-request~34": { steps: [{ wait: 20_000 }, { keep: "before" }, { timedTap: /^View diff for .*handoff\.ts/ }, { keep: "after" }] },
  "threads~31": { steps: [{ drag: CAPTURE_THREAD_ROW }] },
  "threads~32": { steps: [{ drag: /^Put the command center/ }] },
  "threads~33": { steps: [{ tap: /^Settled\b|^\d+ settled threads?$/, optional: true }, { drag: /^Tune the handoff haptics/ }] },
  "swipe-large~31": { steps: [{ drag: CAPTURE_THREAD_ROW }] },
  // The same row after scrolling the list; after a thread was opened and left again.
  "threads~34": { steps: [{ swipe: [0.5, 0.7, 0.5, 0.3] }, { swipe: [0.5, 0.3, 0.5, 0.75] }, { drag: CAPTURE_THREAD_ROW }] },
  "threads~35": { steps: [{ tap: /^Put the command center/ }, { wait: 4_000, optional: true }, { back: true }, { drag: CAPTURE_THREAD_ROW }] },
  "threads~36": { steps: [{ film: "start" }, { tab: /^(?:PRs?|Issues?)$/ }, { tab: /^Settings$/ }, { tab: /^Chats$/ }, { field: /^Search/ }, { wait: 3_000 }, { keep: "search" }, { film: "stop" }] },
  "swipe-large": { steps: [{ swipe: [0.5, 0.6, 0.5, 0.42], only: "android" }, { drag: CAPTURE_THREAD_ROW, only: "android" }] },
  "command-palette-end": { steps: [{ swipe: [0.5, 0.42, 0.5, 0.26] }, { swipe: [0.5, 0.42, 0.5, 0.26] }, { swipe: [0.5, 0.42, 0.5, 0.26] }] },
  "command-palette-type": { steps: [{ type: "boot" }] },
  "arrange-drag": { steps: [{ reorder: /^Reorder / }] },
  "pr-review-end": { steps: [{ swipe: [0.6, 0.75, 0.6, 0.3] }, { swipe: [0.6, 0.75, 0.6, 0.3] }] },
  "add-project-stave": { steps: [{ swipe: [0.7, 0.75, 0.7, 0.25] }, { swipe: [0.7, 0.75, 0.7, 0.25] }, { swipe: [0.7, 0.75, 0.7, 0.25] }] },
} satisfies typeof CAPTURE_STEPS);

// Capture-only (batch-b2da7f).
const FILTER_PROJECT: ReadonlyArray<CaptureStep> = [
  { tap: /^Filter threads(?: by project)?$/ },
  { tap: /^Project$/, last: true, optional: true },
];
const FOLD_FILE: CaptureStep = { tapAt: [0.25, 0.17] };
Object.assign(CAPTURE_STEPS, {
  "git-commit-kb": { steps: [{ field: /^(?:Commit message|Describe your changes)/ }, { type: "Keep the fallback" }] },
  "git-branches-kb": { steps: [{ field: /^New branch name/ }, { type: "feat/handoff" }] },
  "thread-prs-link": { steps: [{ tap: /^Link (?!.*notes)/ }], close: /^Cancel$/ },
  "comment-kb": { steps: [{ field: /^Leave a comment/ }, { type: "Name the constant" }] },
  "pr-edit-kb": { steps: [{ field: /.*/, last: true }] },
  "pr-inline-kb": { steps: [{ field: /^Inline review comment/ }, { type: "Name the constant" }] },
  "pr-review-kb": { steps: [{ field: /^(?:Review summary|Comment)/ }, { type: "Looks good" }] },
  "pr-reviewers-kb": { steps: [{ field: /^Search/ }, { type: "al" }] },
  "pr-labels-kb": { steps: [{ field: /^Search labels/ }, { type: "ar" }] },
  "pr-filter-kb": { steps: [{ field: /^Search labels/ }, { type: "area" }] },
  "thread-settings-kb": { steps: [{ field: /^Find a model/ }, { type: "gpt" }] },
  "add-environment-kb": { steps: [{ field: /^(?:Pairing code|192\.168)/ }] },
  "code-tall-mid": { steps: Array.from({ length: 6 }, () => ({ swipe: [0.7, 0.3, 0.7, 0.75] as const })) },
  "quote-press": { steps: [{ press: /Keep the terminal/ }], close: "dismiss" },
  "steer-open": { steps: [{ tap: /^Worked for/ }] },
  "secret-typed": { steps: [{ field: /^Registry token/ }, { type: "demo-value-4821" }] },
  "secret-shown": { steps: [{ field: /^Registry token/ }, { type: "demo-value-4821" }, { tap: /^Show secret$/, optional: true }] },
  "question-tall-end": { steps: [...Array.from({ length: 9 }, () => ({ swipe: [0.6, 0.55, 0.6, 0.32] as const })), ...Array.from({ length: 2 }, () => ({ swipe: [0.6, 0.72, 0.6, 0.5] as const }))] },
  "filter-project": { steps: [...FILTER_PROJECT, { tap: /^Lecturn$/, last: true }] },
  "filter-new": { steps: [{ tap: /^New (?:thread|chat)$/, last: true }] },
  "filter-clear": { steps: [...FILTER_PROJECT, { tap: /^All projects$/, last: true }] },
  "review-refresh": { steps: [{ wait: 8_000 }, FOLD_FILE, { hostEdit: true }, { swipe: [0.6, 0.3, 0.6, 0.8] }, { wait: 6_000 }] },
  "pr-back": { steps: [{ back: true, only: "android" }] },
  "back-pulls": { steps: [{ back: true, only: "android" }] },
  "back-usage": { steps: [{ back: true, only: "android" }] },
  // Android keeps the search text for the next scene; the iPhone clears it once a thread covers the list.
  "apps-search": { steps: [{ field: /^Search(?: apps)?$/ }, { type: "boot" }] },
  "apps-open": { steps: [{ field: /^Search(?: apps)?$/, only: "ios" }, { type: "boot", only: "ios" }, { tap: /^Make boot logs/ }, { wait: 3_000 }] },
  "apps-back": { steps: [{ field: /^Search(?: apps)?$/, only: "ios" }, { type: "boot", only: "ios" }, { tap: /^Make boot logs/ }, { wait: 3_000 }, { back: true, only: "android" }, { swipe: [0.01, 0.5, 0.85, 0.5], only: "ios" }] },
  "link-settings": { steps: [{ link: "settings/appearance" }, { wait: 3_000 }] },
} satisfies typeof CAPTURE_STEPS);

// Capture-only (batch-d4000a).
Object.assign(CAPTURE_STEPS, {
  issues: { steps: [{ wait: 3_000 }] },
  // uiautomator reads no labels while the list's footer never rests, so Android taps by position.
  "issues-menu": { steps: [{ tap: /, switch list$/, only: "ios" }, { tapAt: [0.13, 0.085], only: "android" }], close: "dismiss" },
  "issues-leave": { steps: [{ wait: 6_000 }, { tap: /^Usage$/, last: true }, { wait: 10_000 }] },
  "issues-views": { steps: [{ tap: /^Saved issue views$/, only: "ios" }, { tapAt: [0.12, 0.169], only: "android" }], close: "dismiss" },
  "pulls-views": { steps: [{ tap: /^Saved pull request views$/ }], close: "dismiss" },
  "pr-diff": { steps: [{ wait: 64_000 }] }, // F9: long enough to read what the resting page costs
  "pr-large": { steps: [{ wait: 4_000 }] },
  "pr-large-open": { steps: [{ wait: 4_000 }, { tap: /too large to display/i, optional: true }, { tapAt: [0.45, 0.17] }, { wait: 2_000 }, { tapAt: [0.45, 0.315], only: "android" }, { tapAt: [0.45, 0.262], only: "ios" }, { wait: 4_000 }] },
  "squire-slash": { steps: [{ field: /.*/, last: true }, { type: "/mo" }] },
  "composer-slash": { steps: [{ field: /.*/, last: true }, { type: "/mo" }] },
} satisfies typeof CAPTURE_STEPS);

const LEXER_LOG_PATTERN =
  /NoSuchMethodError|LecturnNativeControls|\[dpop-upgrade\]|UnsatisfiedLinkError|lecturnhighlights|LecturnHighlights|NitroModules|HybridObject|highlights|LecturnWebSocket|Invalid hook call|Maximum update depth|Too many re-renders|FATAL EXCEPTION|SIGSEGV|SIGABRT/i;

async function cleanupAndroidViewport(
  device: ShowcaseAndroidDevice,
  serial: string,
): Promise<void> {
  await runAdb(serial, [
    "shell",
    "am",
    "broadcast",
    "-a",
    "com.android.systemui.demo",
    "-e",
    "command",
    "exit",
  ]);
  if (!device.viewport) return;
  await runAdb(serial, ["shell", "wm", "size", "reset"]);
  if (device.viewport.density) {
    await runAdb(serial, ["shell", "wm", "density", "reset"]);
  }
}

async function main(): Promise<void> {
  const options = parseShowcaseCliArgs(NodeProcess.argv.slice(2));
  if (options.list) {
    printUsage(showcaseConfig);
    return;
  }
  const captures = planShowcaseCaptures(showcaseConfig, options);
  const outputDirectory = NodePath.resolve(REPO_ROOT, showcaseConfig.outputDirectory);
  if (options.validateOnly) {
    for (const capture of captures) {
      await validateCaptureSet(
        capture,
        outputDirectory,
        capture.scenes.length === capture.device.scenes.length,
      );
    }
    return;
  }
  const hasIos = captures.some((capture) => capture.device.platform === "ios");
  const hasAndroid = captures.some((capture) => capture.device.platform === "android");
  // Capture-only: the app is built and kept before the first picture.
  if (hasIos && NodeProcess.env.LECTURN_SHOWCASE_BUILD_ONLY) {
    await buildIos();
    return;
  }
  const metroHost = hasIos ? lanIpv4Address() : "127.0.0.1";
  await NodeFSP.mkdir(outputDirectory, { recursive: true });
  for (const capture of captures) {
    const directory = showcaseCaptureDirectory(outputDirectory, capture);
    // Capture-only: the parts of one job add to the same set.
    if (!NodeProcess.env.LECTURN_SHOWCASE_KEEP_OUTPUT) await NodeFSP.rm(directory, { recursive: true, force: true });
    await NodeFSP.mkdir(directory, { recursive: true });
  }

  const showcaseRootDir = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "lecturn-mobile-showcase-"),
  );
  const showcaseServers: NodeChildProcess.ChildProcess[] = [];
  const showcaseEnvironments: ShowcaseEnvironment[] = [];
  let metro: NodeChildProcess.ChildProcess | null = null;
  const iosCleanups: IosCaptureCleanup[] = [];
  const androidCleanups: AndroidCaptureCleanup[] = [];

  try {
    // Build before the servers and Metro start so they do not hold memory
    // through the native build on a small CI host.
    const iosAppPath = hasIos
      ? options.skipBuild
        ? await existingArtifact(IOS_APP_PATH)
        : await buildIos()
      : null;
    const androidAbis = captures.flatMap((capture) =>
      capture.device.platform === "android" && capture.device.abi ? [capture.device.abi] : [],
    );
    const androidApkPath = hasAndroid
      ? options.skipBuild
        ? await existingArtifact(ANDROID_APK_PATH)
        : await buildAndroid([...new Set(androidAbis)])
      : null;

    showcaseEnvironments.push(
      ...(await startShowcaseEnvironments(showcaseRootDir, (server) =>
        showcaseServers.push(server),
      )),
    );

    if (!options.skipMetro && !IOS_RELEASE) {
      metro = startMetro(showcaseConfig);
      await waitForPort(showcaseConfig.metroPort, "Metro");
      await Promise.all([
        hasIos ? warmMetroBundle("ios", metroHost, showcaseConfig) : Promise.resolve(),
        hasAndroid ? warmMetroBundle("android", "127.0.0.1", showcaseConfig) : Promise.resolve(),
      ]);
    }

    for (const [captureIndex, capture] of captures.entries()) {
      // A showcase server that served earlier devices can stop answering late in
      // a long hosted run (iPad /api/auth/session timeouts in runs 42420789069
      // and 42425290074). Each device starts against freshly started servers.
      if (captureIndex > 0) {
        await Promise.all(showcaseServers.splice(0).map((server) => stopProcess(server)));
        for (const environment of showcaseEnvironments) {
          showcaseServers.push(environment.start());
          await waitForPort(environment.port, `${environment.label} server`);
        }
      }
      const pairingHost = capture.device.platform === "ios" ? "127.0.0.1" : "10.0.2.2";
      const issuePairingUrls = () =>
        Promise.all(
          showcaseEnvironments.map(async (environment) => {
            const credential = await issuePairingCredential(environment.baseDir);
            return buildShowcasePairingUrl(pairingHost, environment.port, credential);
          }),
        );
      relaunchPairingUrls = issuePairingUrls;
      if (capture.device.platform === "ios") {
        await captureIos(
          capture as ShowcaseCapture & { readonly device: ShowcaseIosDevice },
          iosAppPath,
          outputDirectory,
          showcaseConfig,
          metroHost,
          issuePairingUrls,
          (cleanup) => iosCleanups.push(cleanup),
        ).catch(async (error: unknown) => {
          const simulator = iosCleanups.at(-1);
          if (simulator) await collectIosDiagnostics(simulator.udid, capture.device.id);
          throw error;
        });
      } else {
        await captureAndroid(
          capture as ShowcaseCapture & { readonly device: ShowcaseAndroidDevice },
          androidApkPath,
          outputDirectory,
          showcaseConfig,
          await issuePairingUrls(),
          (cleanup) => androidCleanups.push(cleanup),
        );
      }
      // Capture-only (batch-89fa7d v3): a missed scene must not stop the next appearance; the
      // --validate-only step still fails the run on missing frames.
      await validateCaptureSet(
        capture,
        outputDirectory,
        capture.scenes.length === capture.device.scenes.length,
      ).catch((error: unknown) => NodeProcess.stdout.write(`SHOWCASE-VALIDATE-MISSING ${String(error)}\n`));
      // A hosted macOS runner cannot hold several booted simulators in memory.
      const simulator = capture.device.platform === "ios" ? iosCleanups.at(-1) : undefined;
      if (simulator && !options.keepRunning) {
        await runCommand("xcrun", ["simctl", "shutdown", simulator.udid]).catch(() => undefined);
      }
    }

    NodeProcess.stdout.write(
      `\nDone. Upload-ready screenshots are in ${NodePath.relative(REPO_ROOT, outputDirectory)}/apple/ and ${NodePath.relative(REPO_ROOT, outputDirectory)}/google-play/.\n`,
    );
    if (options.keepRunning) {
      const serverSummary = showcaseEnvironments
        .map((environment) => `${environment.label}:${environment.port}`)
        .join(", ");
      NodeProcess.stdout.write(
        `Showcase environments kept at ${showcaseRootDir} (${serverSummary}).\n`,
      );
    }
  } finally {
    if (options.keepRunning) {
      metro?.unref();
      for (const server of showcaseServers) server.unref();
    } else {
      for (const cleanup of androidCleanups) {
        await cleanupAndroidViewport(cleanup.device, cleanup.serial).catch(() => undefined);
        if (cleanup.startedByRunner) {
          await runAdb(cleanup.serial, ["emu", "kill"]).catch(() => undefined);
        }
      }
      for (const cleanup of iosCleanups) {
        if (cleanup.startedByRunner || cleanup.createdByRunner) {
          await runCommand("xcrun", ["simctl", "shutdown", cleanup.udid]).catch(() => undefined);
        }
        if (cleanup.createdByRunner) {
          await runCommand("xcrun", ["simctl", "delete", cleanup.udid]).catch(() => undefined);
        }
      }
      await Promise.all([
        ...(metro ? [stopProcess(metro)] : []),
        ...showcaseServers.map((server) => stopProcess(server)),
      ]);
      await NodeFSP.rm(showcaseRootDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  }
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    NodeProcess.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    NodeProcess.exit(1);
  });
}
