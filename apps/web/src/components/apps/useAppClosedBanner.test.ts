import { m } from "~/i18n/messages";
import { AppId, type AppEmbedContext, ThreadId } from "@lecturn/contracts";
import { describe, expect, it } from "vite-plus/test";

import { appClosedBanner, appClosedBannerPlacement } from "./useAppClosedBanner";

const ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const context = (overrides: Partial<AppEmbedContext> = {}): AppEmbedContext => ({
  appId: AppId.make("dev.rocketwright.desktop"),
  name: "RocketWright",
  iconDataUrl: ICON,
  refPrefixes: ["rw:"],
  openUrlTemplate: "rocketwright://open?workspace={workspaceRoot}&thread={threadId}",
  live: null,
  state: "granted",
  embedOrigins: [],
  ...overrides,
});

const binding = { appId: AppId.make("dev.rocketwright.desktop"), workspaceRoot: "/work/hopper 38" };
const threadId = ThreadId.make("thread-1");

describe("appClosedBanner", () => {
  it("names the app and opens it at the thread's workspace when its live lease is gone", () => {
    expect(
      appClosedBanner({ context: context(), binding, threadId, canOpenApp: true }, m),
    ).toStrictEqual({
      appId: "dev.rocketwright.desktop",
      kind: "closed",
      title: "RocketWright closed: live tools unavailable",
      openLabel: "Open in RocketWright",
      openUrl: "rocketwright://open?workspace=%2Fwork%2Fhopper%2038&thread=thread-1",
    });
  });

  it("shows nothing while the app holds a live lease", () => {
    const live = { expiresAt: "2026-10-25T12:00:00.000Z" };
    expect(
      appClosedBanner({ context: context({ live }), binding, threadId, canOpenApp: true }, m),
    ).toBeNull();
  });

  it("does not trust a stale lease expiry over the server's live state", () => {
    const live = { expiresAt: "2000-01-01T00:00:00.000Z" };
    expect(
      appClosedBanner({ context: context({ live }), binding, threadId, canOpenApp: true }, m),
    ).toBeNull();
  });

  it.each(["denied", "pairing-requested"] as const)(
    "shows nothing for a %s app, which waits on the user's own decision",
    (state) => {
      expect(
        appClosedBanner({ context: context({ state }), binding, threadId, canOpenApp: true }, m),
      ).toBeNull();
    },
  );

  it("says a revoked app must pair again and opens it to do so, live lease or not", () => {
    for (const live of [null, { expiresAt: "2026-10-25T12:00:00.000Z" }]) {
      const banner = appClosedBanner(
        {
          context: context({ state: "revoked", live }),
          binding,
          threadId,
          canOpenApp: true,
        },
        m,
      );
      expect(banner).toMatchObject({
        kind: "revoked",
        title: "RocketWright access revoked: open it to pair again",
        openLabel: "Open in RocketWright",
        openUrl: "rocketwright://open?workspace=%2Fwork%2Fhopper%2038&thread=thread-1",
      });
    }
  });

  it("shows nothing for a thread outside an app project", () => {
    expect(
      appClosedBanner({ context: null, binding: null, threadId, canOpenApp: true }, m),
    ).toBeNull();
    expect(
      appClosedBanner({ context: context(), binding: null, threadId, canOpenApp: true }, m),
    ).toBeNull();
  });

  it("keeps the notice but drops Open in <App> off the server's machine", () => {
    const banner = appClosedBanner({ context: context(), binding, threadId, canOpenApp: false }, m);
    expect(banner?.title).toBe("RocketWright closed: live tools unavailable");
    expect(banner?.openUrl).toBeNull();
  });

  it("drops Open in <App> for an app without an open URL, or one that does not parse", () => {
    for (const openUrlTemplate of [null, "not a url {workspaceRoot}"]) {
      const banner = appClosedBanner(
        {
          context: context({ openUrlTemplate }),
          binding,
          threadId,
          canOpenApp: true,
        },
        m,
      );
      expect(banner?.openUrl).toBeNull();
    }
  });

  it("opens a draft at its workspace alone", () => {
    expect(
      appClosedBanner({ context: context(), binding, threadId: null, canOpenApp: true }, m)
        ?.openUrl,
    ).toBe("rocketwright://open?workspace=%2Fwork%2Fhopper%2038&thread=");
  });
});

describe("appClosedBannerPlacement", () => {
  it("heads a saved thread in full Lecturn, above its title as drawn", () => {
    expect(appClosedBannerPlacement({ embedded: false, threadId })).toBe("thread");
  });

  it("keeps the notice in the composer stack in the embed, which has no thread header", () => {
    expect(appClosedBannerPlacement({ embedded: true, threadId })).toBe("composer");
  });

  it("keeps the notice in the composer stack for a draft, which has no thread to head", () => {
    expect(appClosedBannerPlacement({ embedded: false, threadId: null })).toBe("composer");
    expect(appClosedBannerPlacement({ embedded: true, threadId: null })).toBe("composer");
  });
});
