import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { AppBarProps } from "../../components/ui/AppBar.types";

const native = vi.hoisted(() => ({
  appBarProps: null as AppBarProps | null,
  workspaceBack: vi.fn(),
  draftBack: vi.fn(),
}));

vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: AppBarProps) => {
    native.appBarProps = props;
    return null;
  },
}));
vi.mock("../../components/ui/ScreenHeaderButton", () => ({ ScreenHeaderButton: () => null }));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    composerKeyboardActive: false,
    panes: { auxiliaryPaneVisible: false },
    startNewTask: vi.fn(),
    toggleAuxiliaryPane: vi.fn(),
  }),
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useDraftBackNavigation: () => native.draftBack,
  useWorkspaceBackNavigation: () => native.workspaceBack,
}));
vi.mock("./ThreadGitControls", () => ({
  threadTerminalMenu: (props: { readonly canOpenTerminal: boolean }) =>
    props.canOpenTerminal ? { title: "Terminal", icon: "terminal", items: [] } : null,
  useThreadGitMenuDefinition: () => ({ title: "Git controls", icon: "git", items: [] }),
}));

import { ThreadHeader } from "./ThreadHeader";
import { SQUIRE_THREAD_CONTROLS } from "./threadRouteControls";

const threadActionsMenu = { title: "Thread actions", icon: "ellipsis.circle", items: [] } as const;

function renderHeader(fields: Partial<Parameters<typeof ThreadHeader>[0]> = {}) {
  renderToStaticMarkup(
    <ThreadHeader
      title="Thread"
      subtitle=""
      hasThreadCwd
      fileInspectorSupported
      inspectorMode={null}
      onToggleInspector={vi.fn()}
      onOpenFilesInspector={vi.fn()}
      threadActionsMenu={threadActionsMenu}
      gitControls={
        {
          canOpenTerminal: true,
          canOpenFiles: true,
        } as unknown as Parameters<typeof ThreadHeader>[0]["gitControls"]
      }
      {...fields}
    />,
  );
  return native.appBarProps!;
}

beforeEach(() => {
  native.appBarProps = null;
});

describe("ThreadHeader", () => {
  it("draws files, git, terminal and the thread actions menu on an ordinary thread", () => {
    const bar = renderHeader();
    expect(bar.actions?.map((action) => action.accessibilityLabel)).toEqual(["Open files"]);
    expect(bar.menus?.map((menu) => menu.title)).toEqual([
      "Git controls",
      "Terminal",
      "Thread actions",
    ]);
    expect(bar.trailing).not.toBeNull();
    expect(bar.onBackToList).toBe(native.workspaceBack);
  });

  it("keeps git, terminal and files off a Squire home thread", () => {
    const bar = renderHeader({ controls: SQUIRE_THREAD_CONTROLS, threadActionsMenu: null });
    expect(bar.actions).toEqual([]);
    expect(bar.menus).toEqual([]);
    expect(bar.trailing).toBeNull();
  });

  it("returns a draft to where it opened and offers no compose", () => {
    const bar = renderHeader({ draft: true });
    expect(bar.onBackToList).toBe(native.draftBack);
    expect(bar.onCompose).toBeUndefined();
  });
});
