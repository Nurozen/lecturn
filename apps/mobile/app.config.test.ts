import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { HASHED_RECIPIENT_MIN_APP_VERSION } from "@lecturn/contracts/relay";
import { DEFAULT_HOSTED_APP_URL } from "@lecturn/shared/connectAuth";
import { compareSemverVersions } from "@lecturn/shared/semver";
import { THREAD_LINK_PROTOCOL } from "@lecturn/shared/threadLinks";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
  assertProductionMobilePublicConfig: () => {},
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.cloudgatherer.lecturn"],
  ["development", "com.cloudgatherer.lecturn.dev"],
  ["preview", "com.cloudgatherer.lecturn.preview"],
  ["production", "com.cloudgatherer.lecturn"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while the hosted app's /.well-known lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  // Android links stay unverified until assetlinks.json carries Lecturn's signing fingerprints.
  expect(config.android?.intentFilters?.[0]).toMatchObject({
    autoVerify: false,
    data: [{ scheme: "https", host, pathPrefix: "/threads/" }],
  });
  expect(assetLinks).toEqual([]);
});

it("keeps a version the relay sends the hashed account id alone to", async () => {
  const { version } = await loadConfig("production");
  expect(
    compareSemverVersions(version!, HASHED_RECIPIENT_MIN_APP_VERSION),
    `This Android build reads \`user_hash\`, but below ${HASHED_RECIPIENT_MIN_APP_VERSION} the relay also sends it the raw account id. Raise the version, for example after an upstream merge set it back.`,
  ).toBeGreaterThanOrEqual(0);
});

it("lists only Lecturn's Apple team in the hosted app association", () => {
  for (const appId of appleAppSiteAssociation.applinks.details.flatMap((d) => d.appIDs)) {
    expect(appId).toMatch(/^BA887884R2\.com\.cloudgatherer\.lecturn(\.dev|\.preview)?$/);
  }
});

it.each([
  "modules/lecturn-composer-editor/android/src/main/java/expo/modules/lecturncomposereditor/LecturnComposerEditorModule.kt",
  "modules/lecturn-composer-editor/ios/LecturnComposerEditorModule.swift",
])("keeps the hosted thread-link host and scheme in %s", async (file) => {
  const config = await loadConfig("production");
  const data = config.android?.intentFilters?.[0]?.data as ReadonlyArray<{ host?: string }>;
  const host = data?.[0]?.host;
  expect(host).toBeDefined();
  // hasThreadLink hard-codes them; a paste it misses never reaches the JS chip parser.
  const source = NodeFS.readFileSync(NodePath.join(import.meta.dirname, file), "utf8");
  const hosts = Array.from(source.matchAll(/"https:\/\/([^/"]+)\/threads\/"/g), (m) => m[1]);
  expect(hosts).toEqual([host]);
  expect(source).toContain(`"${THREAD_LINK_PROTOCOL}://v2/"`);
});
