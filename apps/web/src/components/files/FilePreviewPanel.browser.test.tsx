import "~/index.css";
import { EnvironmentId, ThreadId, type ProjectReadFileResult } from "@lecturn/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  file: null as ProjectReadFileResult | null,
  optimistic: null as ProjectReadFileResult | null,
  writeFile: vi.fn(),
}));

vi.mock(import("@lecturn/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: unknown) =>
    state.writeFile(request)) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.writeFile) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "dark" }) as never,
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("./FileBreadcrumbs"), () => ({ FileBreadcrumbs: () => <></> }));
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: () => ({
    data: state.file,
    error: null,
    isPending: false,
    readError: null,
    isNotFile: false,
    isFile: true,
    refresh: vi.fn(),
  }),
  getOptimisticProjectFileQueryData: () => state.optimistic,
  getUnsavedProjectFileQueryData: () => null,
  setProjectFileQueryData: (
    _environmentId: EnvironmentId,
    _cwd: string,
    relativePath: string,
    contents: string,
  ) => {
    state.optimistic = { relativePath, contents, truncated: false, byteLength: contents.length };
  },
  confirmProjectFileQueryData: () => true,
}));

import FilePreviewPanel from "./FilePreviewPanel";

const environmentId = EnvironmentId.make("markdown-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
function setup() {
  const keys = ["lecturn.fileExplorerOpen", "lecturn.renderMarkdown"];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  state.optimistic = null;
  state.writeFile.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  return {
    [Symbol.dispose]() {
      for (const [index, key] of keys.entries()) {
        const value = previous[index];
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
}

function markdownPreview(truncated: boolean) {
  return filePreview({
    relativePath: "tasks.md",
    contents: "- [ ] Keep the rest of this file\n",
    byteLength: truncated ? 1_200_000 : 32,
    truncated,
  });
}

function filePreview(file: ProjectReadFileResult) {
  state.file = file;
  return (
    <FilePreviewPanel
      environmentId={environmentId}
      cwd="/workspace"
      projectName="Project"
      relativePath={file.relativePath}
      threadRef={threadRef}
      composerDraftTarget={threadRef}
      keybindings={[]}
      availableEditors={[]}
      openInShortcutEnabled={false}
      revealLine={null}
      revealRequestId={0}
      onOpenFile={vi.fn()}
      onNavigateFolder={vi.fn()}
      folderTrail={undefined}
      onPendingChange={vi.fn()}
      selectedFilePending={false}
      workspaceMutationId={null}
    />
  );
}

describe("rendered Markdown task saves", () => {
  it("keeps a truncated read read-only without queuing a replacement", async () => {
    using _settings = setup();
    await using screen = await render(markdownPreview(true));
    using _timers = fakeTimers();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.readOnly).toBe(true);
    await act(async () => checkbox.click());
    await vi.advanceTimersByTimeAsync(500);
    expect(checkbox.checked).toBe(false);
    expect(state.optimistic).toBeNull();
    expect(state.writeFile).not.toHaveBeenCalled();
  });

  it("still toggles and saves tasks from a complete read", async () => {
    using _settings = setup();
    await using screen = await render(markdownPreview(false));
    using _timers = fakeTimers();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(false);
    await act(async () => checkbox.click());
    await vi.advanceTimersByTimeAsync(500);
    expect(state.writeFile).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        cwd: "/workspace",
        relativePath: "tasks.md",
        contents: "- [x] Keep the rest of this file\n",
      },
    });
  });
});

describe("word wrap after the pane gets narrower", () => {
  it("keeps the rows joined and puts typing on the clicked line", async () => {
    using _settings = setup();
    const lines = Array.from(
      { length: 600 },
      (_, index) => `const line${index + 1} = "${"word ".repeat((index % 7) * 6)}end";`,
    );
    const contents = lines.join("\n");
    const container = document.createElement("div");
    container.style.cssText = "display:flex;width:900px;height:500px";
    await using screen = await render(
      filePreview({
        relativePath: "wide.ts",
        contents,
        truncated: false,
        byteLength: contents.length,
      }),
      { container },
    );
    const scroller = () => {
      const element = container.querySelector<HTMLElement>(".file-preview-virtualizer");
      if (!element) throw new Error("The editor has not rendered yet.");
      return element;
    };
    const rows = () => [
      ...(scroller()
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]") ?? []),
    ];
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0), { timeout: 10_000 });
    const wrap = screen.getByRole("button", { name: "Enable word wrap" });
    if (wrap.query()) await wrap.click();
    const visible = () => {
      const box = scroller().getBoundingClientRect();
      return rows().filter((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return bottom > box.top && top < box.bottom;
      });
    };
    // Wrapped rows are taller than one line, joined, and fill the pane.
    const expectJoined = () =>
      vi.waitFor(() => {
        const box = scroller().getBoundingClientRect();
        const rects = visible().map((row) => row.getBoundingClientRect());
        expect(rects.length).toBeGreaterThan(3);
        expect(Math.max(...rects.map((rect) => rect.height))).toBeGreaterThan(20);
        expect(rects[0]!.top).toBeLessThanOrEqual(box.top + 10);
        expect(rects.at(-1)!.bottom).toBeGreaterThanOrEqual(box.bottom - 10);
        for (const [index, rect] of rects.slice(1).entries()) {
          expect(Math.abs(rect.top - rects[index]!.bottom)).toBeLessThan(1);
        }
      });

    scroller().scrollTop = 2_000;
    await expectJoined();
    container.style.width = "360px";
    await expectJoined();
    for (const top of [6_000, 3_000, 9_000]) {
      scroller().scrollTop = top;
      await expectJoined();
    }

    let restingTop: number | null = null;
    const { line, position } = await vi.waitFor(
      () => {
        const previousTop = restingTop;
        restingTop = scroller().scrollTop;
        expect(restingTop).toBe(previousTop);
        const box = scroller().getBoundingClientRect();
        const row = visible().find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.top > box.top + 60 && rect.bottom < box.bottom;
        });
        if (!row?.isContentEditable) throw new Error("No editable row is fully visible yet.");
        const rect = row.getBoundingClientRect();
        return {
          line: Number(row.dataset.line),
          // A wrapped row has no single text a locator could match, so click where it is drawn.
          position: { x: rect.left - box.left + 60, y: rect.top - box.top + rect.height / 2 },
        };
      },
      { interval: 100 },
    );
    await userEvent.click(scroller(), { position });
    await userEvent.keyboard("Q");
    await vi.waitFor(() => expect(state.optimistic).not.toBeNull());
    const edited = state.optimistic!.contents.split("\n");
    const changed = edited.flatMap((text, index) => (text === lines[index] ? [] : [index + 1]));
    expect(changed).toEqual([line]);
    expect(edited[line - 1]!.replace("Q", "")).toBe(lines[line - 1]);
  });
});
