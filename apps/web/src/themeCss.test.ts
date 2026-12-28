import { afterEach, expect, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Loads themeCss as the desktop app does at `hash`, before a router exists, and applies CSS. */
async function firstWrites(hash: string): Promise<ReadonlyArray<string>> {
  const writes: string[] = [];
  vi.resetModules();
  vi.stubGlobal("window", { desktopBridge: {}, location: { pathname: "/", hash } });
  vi.stubGlobal("document", { adoptedStyleSheets: [] });
  vi.stubGlobal(
    "CSSStyleSheet",
    class {
      cssRules = [];
      replaceSync(css: string) {
        writes.push(css);
      }
    },
  );
  const { applyThemeCss } = await import("./themeCss");
  applyThemeCss("a { color: red; }");
  return writes;
}

it.each(["#/approve-agent", "#/account/billing?plan=pro", "#/connect/cli", "#/welcome#step"])(
  "never writes theme CSS when the desktop app opens on %s",
  async (hash) => {
    expect(await firstWrites(hash)).toEqual([]);
  },
);

it.each(["", "#/", "#/settings/appearance"])(
  "writes theme CSS when the desktop app opens on '%s'",
  async (hash) => {
    expect(await firstWrites(hash)).toEqual(["a { color: red; }"]);
  },
);
