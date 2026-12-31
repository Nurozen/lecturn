import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { COMPOSER_CONTEXT_CLIPBOARD_MIME } from "@lecturn/shared/composerContextClipboard";

import {
  ClipboardWriteError,
  namedClipboardTarget,
  writeTextToClipboard,
} from "./useCopyToClipboard";

describe("writeTextToClipboard", () => {
  it("reserves plain text even when an extra flavor attempts to replace it", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { clipboard: { write, writeText: vi.fn() } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, Blob>) {}
      },
    );
    await expect(
      writeTextToClipboard("original", undefined, {
        "text/plain": "replacement",
        "text/html": "<b>original</b>",
      }),
    ).resolves.toBe(true);
    const items = write.mock.calls[0]![0] as Array<{ data: Record<string, Blob> }>;
    expect(await items[0]!.data["text/plain"]!.text()).toBe("original");
  });
  it("reports a rejected HTML copy without silently copying only plain text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {
      clipboard: { write: vi.fn().mockRejectedValue(new Error("denied")), writeText },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, Blob>) {}
      },
    );
    await expect(
      writeTextToClipboard(
        "<table></table>",
        undefined,
        { "text/html": "<table></table>" },
        { requireHtml: true },
      ),
    ).rejects.toMatchObject({ _tag: "ClipboardWriteError" });
    expect(writeText).not.toHaveBeenCalled();
    await expect(writeTextToClipboard("plain")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("plain");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps caller-built rich HTML when attaching a context fragment", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { clipboard: { write, writeText: vi.fn() } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, Blob>) {}
      },
    );
    const fragment = JSON.stringify({ version: 1, source: {}, records: [] });
    const rich = "<p><strong>Message</strong></p>";

    await expect(
      writeTextToClipboard("Message", undefined, {
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: fragment,
        "text/html": rich,
      }),
    ).resolves.toBe(true);

    const items = write.mock.calls[0]![0] as Array<{ data: Record<string, Blob> }>;
    const html = await items[0]!.data["text/html"]!.text();
    expect(html).toContain(rich);
    expect(html).toContain("data-t3-context-fragment=");
  });

  it("recovers a desktop app clipboard permission denial while restoring focus and selection", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Write permission denied"));
    const range = { saved: true };
    const selection = {
      rangeCount: 1,
      getRangeAt: () => ({ cloneRange: () => range }),
      removeAllRanges: vi.fn(),
      addRange: vi.fn(),
    };
    class Element {
      focus = vi.fn();
    }
    const active = new Element();
    const input = {
      value: "",
      readOnly: false,
      style: { cssText: "" },
      setAttribute: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
    };
    const copy = vi.fn(() => input.value === "Decision **source**");
    vi.stubGlobal("HTMLElement", Element);
    vi.stubGlobal("window", { desktopBridge: {} });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.stubGlobal("document", {
      activeElement: active,
      getSelection: () => selection,
      createElement: () => input,
      body: { appendChild: vi.fn() },
      execCommand: copy,
    });
    await expect(
      writeTextToClipboard("Decision **source**", namedClipboardTarget("decision")),
    ).resolves.toBe(true);
    expect(copy).toHaveBeenCalledExactlyOnceWith("copy");
    expect(input.remove).toHaveBeenCalledOnce();
    expect(active.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(selection.addRange).toHaveBeenCalledWith(range);
  });

  it.each([
    { name: "the clipboard API rejects", clipboard: true },
    { name: "there is no clipboard API", clipboard: false },
  ])("reports a required HTML copy the desktop cannot write when $name", async ({ clipboard }) => {
    const reject = vi.fn().mockRejectedValue(new Error("Write permission denied"));
    const input = {
      value: "",
      style: {},
      setAttribute: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: vi.fn(),
    };
    vi.stubGlobal("window", { desktopBridge: {} });
    vi.stubGlobal(
      "navigator",
      clipboard ? { clipboard: { write: reject, writeText: reject } } : {},
    );
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, Blob>) {}
      },
    );
    // Copies the selected text, but never fires the copy event that would carry the HTML.
    vi.stubGlobal("document", {
      activeElement: null,
      getSelection: () => null,
      createElement: () => input,
      body: { appendChild: vi.fn() },
      execCommand: () => true,
    });
    await expect(
      writeTextToClipboard(
        "<table></table>",
        undefined,
        { "text/html": "<table></table>" },
        { requireHtml: true },
      ),
    ).rejects.toMatchObject({
      _tag: clipboard ? "ClipboardWriteError" : "ClipboardApiUnavailableError",
    });
  });

  it("does not report copied when both desktop clipboard paths reject", async () => {
    const cause = new Error("Write permission denied");
    const input = {
      value: "",
      readOnly: false,
      style: { cssText: "" },
      setAttribute: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
    };
    vi.stubGlobal("window", { desktopBridge: {} });
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(cause) } });
    vi.stubGlobal("document", {
      activeElement: null,
      getSelection: () => null,
      createElement: () => input,
      body: { appendChild: vi.fn() },
      execCommand: () => false,
    });
    await expect(
      writeTextToClipboard("Decision", namedClipboardTarget("decision")),
    ).rejects.toBeInstanceOf(ClipboardWriteError);
    expect(input.remove).toHaveBeenCalledOnce();
  });
});
