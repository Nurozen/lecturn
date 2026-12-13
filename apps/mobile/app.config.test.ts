import { DEFAULT_HOSTED_APP_URL } from "@lecturn/shared/connectAuth";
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

it("lists only Lecturn's Apple team in the hosted app association", () => {
  for (const appId of appleAppSiteAssociation.applinks.details.flatMap((d) => d.appIDs)) {
    expect(appId).toMatch(/^BA887884R2\.com\.cloudgatherer\.lecturn(\.dev|\.preview)?$/);
  }
});
