import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { htmlRenderTheme, HTML_RENDER_DEFAULT_FONTS } from "@lecturn/shared/htmlRender";
import { STANDARD_DARK_THEME_COLORS } from "@lecturn/shared/themePalettes";
import { EnvironmentId, ThreadId } from "@lecturn/contracts";

import "~/index.css";

import { act, render as renderUi } from "../../../test/render";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

const { cachedUrl, inlineUrl, refresh, showError, openLink, openChangeRequestLink } = vi.hoisted(
  () => ({
    cachedUrl: { lifeMs: 60 * 60_000 },
    inlineUrl: vi.fn<(environmentId: unknown) => void>(),
    refresh: vi.fn(),
    showError: vi.fn(),
    openLink: vi.fn(),
    openChangeRequestLink: vi.fn(),
  }),
);
vi.mock(import("~/browser/useOpenLink"), async (original) => ({
  ...(await original()),
  useOpenLink: () => openLink,
}));
vi.mock(import("~/lib/openPullRequestLink"), async (original) => ({
  ...(await original()),
  useOpenChangeRequestLink: () => openChangeRequestLink,
}));
// The long-lived URL hook mints near-expiry URLs itself (longLivedAssetUrls.test.ts); here it
// hands the frame a URL with `cachedUrl.lifeMs` left, as one that aged after loading would have.
vi.mock(import("~/assets/longLivedAssetUrls"), async (original) => ({
  ...(await original()),
  useLongLivedAssetUrl: (environmentId) => {
    inlineUrl(environmentId);
    return {
      _tag: "Success",
      url: "https://environment.test/original.html",
      expiresAt: Date.now() + cachedUrl.lifeMs,
    };
  },
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => refresh,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: showError } };
});
vi.mock(import("~/hooks/useHtmlRenderTheme"), async (original) => ({
  ...(await original()),
  useHtmlRenderTheme: () =>
    htmlRenderTheme(STANDARD_DARK_THEME_COLORS, "dark", HTML_RENDER_DEFAULT_FONTS),
}));

const onClose = vi.fn();

function setup() {
  refresh.mockReset();
  inlineUrl.mockReset();
  cachedUrl.lifeMs = 60 * 60_000;
  openLink.mockReset().mockResolvedValue(undefined);
  openChangeRequestLink.mockReset().mockReturnValue(false);
  showError.mockClear();
  onClose.mockClear();
}

function renderDialog() {
  return renderUi(
    <HtmlRenderDialog
      src="https://environment.test/page.html"
      htmlRender={{ attachmentId: "html", title: "Diagram", height: 400 }}
      onClose={onClose}
    />,
  );
}

function frameAndCard() {
  const frame = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe')!;
  let card = frame.parentElement!;
  while (getComputedStyle(card).overflowY !== "auto") card = card.parentElement!;
  return { frame, card };
}

async function reportHeight(frame: HTMLIFrameElement, height: number) {
  await act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } },
      }),
    );
  });
}

function button(label: string) {
  return page.getByRole("button", { name: label, exact: true });
}

// A trusted click, so the page also gets the user activation the link handler requires.
async function click(label: string) {
  await button(label).click();
}

it("zooms the loaded page within bounds and resets without reloading it", async () => {
  setup();
  await using _screen = await renderDialog();
  const frame = document.querySelector("iframe")!;
  const src = frame.src;
  for (let step = 0; step < 4; step += 1) await click("Zoom in");
  await expect.element(button("Zoom in")).toBeDisabled();
  expect(frame.parentElement!.style.getPropertyValue("zoom")).toBe("2");
  for (let step = 0; step < 6; step += 1) await click("Zoom out");
  await expect.element(button("Zoom out")).toBeDisabled();
  expect(frame.parentElement!.style.getPropertyValue("zoom")).toBe("0.5");
  await click("Reset zoom");
  expect(frame.parentElement!.style.getPropertyValue("zoom")).toBe("1");
  expect(document.querySelector("iframe")).toBe(frame);
  expect(frame.src).toBe(src);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
});

it("closes with the close button or Escape", async () => {
  setup();
  await using _screen = await renderDialog();
  await click("Close");
  expect(onClose).toHaveBeenCalledOnce();
  onClose.mockClear();
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps a gap between the full-screen page and the dialog edge", async () => {
  setup();
  await using _screen = await renderDialog();
  expect(getComputedStyle(frameAndCard().card).padding).toBe("16px");
});

it("fits the frame to the page's height and scrolls only the card", async () => {
  setup();
  await page.viewport(1280, 800);
  await using _screen = await renderDialog();
  const { frame, card } = frameAndCard();
  await reportHeight(frame, 300);
  expect(frame.getBoundingClientRect().height).toBe(300);
  expect(card.scrollHeight).toBe(card.clientHeight);
  await reportHeight(frame, 5000);
  expect(frame.getBoundingClientRect().height).toBe(5000);
  expect(card.clientHeight).toBeLessThan(800);
  expect(card.scrollHeight).toBeGreaterThan(card.clientHeight);
});

it("zooms by reflowing the page to the card's width instead of overflowing it", async () => {
  setup();
  await page.viewport(1280, 800);
  await using _screen = await renderDialog();
  const { frame, card } = frameAndCard();
  await reportHeight(frame, 300);
  const contentWidth = frame.getBoundingClientRect().width;
  for (let step = 0; step < 4; step += 1) await click("Zoom in");
  expect(frame.getBoundingClientRect().width).toBeCloseTo(contentWidth, 0);
  expect(frame.getBoundingClientRect().height).toBe(600);
  expect(card.scrollWidth).toBe(card.clientWidth);
  await click("Reset zoom");
  for (let step = 0; step < 2; step += 1) await click("Zoom out");
  expect(frame.getBoundingClientRect().width).toBeCloseTo(contentWidth, 0);
  expect(frame.getBoundingClientRect().height).toBe(150);
});

async function renderInline() {
  return renderUi(
    <HtmlRenderFrame
      environmentId={EnvironmentId.make("environment")}
      htmlRender={{ attachmentId: "html", title: "Diagram", height: 400 }}
      threadRef={{
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
      }}
    />,
  );
}

it("offers only full screen and opens with the inline URL while keeping the inline page loaded", async () => {
  setup();
  await using _screen = await renderInline();
  expect(document.querySelector('[aria-label="Open in panel"]')).toBeNull();
  const inlineFrame = document.querySelector("iframe")!;
  const originalSrc = inlineFrame.src;
  const expandButton = document.querySelector<HTMLButtonElement>(
    '[aria-label="Open full screen"]',
  )!;
  expandButton.focus();
  await click("Open full screen");
  expect(refresh).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"] iframe')?.getAttribute("src")).toContain(
    "https://environment.test/original.html#",
  );
  expect(inlineFrame.src).toBe(originalSrc);
  await click("Close");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector("iframe")).toBe(inlineFrame);
  expect(document.activeElement).toBe(expandButton);
});

async function renderInlineNearExpiry() {
  cachedUrl.lifeMs = 60_000;
  await using stack = new AsyncDisposableStack();
  stack.use(await renderInline());
  // The frame adopts the first URL and stops asking, so later mints do not reload it.
  expect(inlineUrl).toHaveBeenCalledWith(EnvironmentId.make("environment"));
  expect(inlineUrl).toHaveBeenLastCalledWith(null);
  expect(refresh).not.toHaveBeenCalled();
  return stack.move();
}

it("opens full screen with a fresh URL when the inline one is near expiry", async () => {
  setup();
  await using _screen = await renderInlineNearExpiry();
  refresh.mockResolvedValue("https://environment.test/renewed.html");
  await click("Open full screen");
  expect(refresh).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"] iframe')?.getAttribute("src")).toContain(
    "https://environment.test/renewed.html#",
  );
});

it("routes links from the expanded page through its thread", async () => {
  setup();
  await using _screen = await renderInline();
  openChangeRequestLink.mockReturnValue(true);
  await click("Open full screen");
  const frame = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe')!;
  frame.focus();
  const url = "https://github.com/Nurozen/lecturn/pull/17561";
  await act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { jsonrpc: "2.0", id: "link", method: "ui/open-link", params: { url } },
      }),
    );
  });
  expect(openChangeRequestLink).toHaveBeenCalledWith(
    expect.objectContaining({ metaKey: false, ctrlKey: false }),
    url,
    undefined,
    EnvironmentId.make("environment"),
  );
  expect(openLink).not.toHaveBeenCalled();
});

it.each([null, new Error("Disconnected")])(
  "reports an unavailable URL instead of opening a blank page: %s",
  async (failure) => {
    setup();
    await using _screen = await renderInlineNearExpiry();
    if (failure === null) refresh.mockResolvedValue(null);
    else refresh.mockRejectedValue(failure);
    await click("Open full screen");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(showError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Page unavailable" }),
    );
  },
);
