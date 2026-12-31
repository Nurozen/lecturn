import { EnvironmentId, SquireId, ThreadId } from "@lecturn/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { buildThreadActionMenuItems, type ThreadActionMenuState } from "./threadActionMenu.logic";

const state = vi.hoisted(() => ({ items: [] as unknown }));
vi.mock("../hooks/useThreadActionMenu", () => ({
  useThreadActionMenu: () => ({ readMenu: () => ({ items: state.items, run: async () => {} }) }),
}));

import { useCommandPaletteThreadActions } from "./CommandPaletteThreadActions";

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };

const menuState: ThreadActionMenuState = {
  canOperate: true,
  canTriage: true,
  canFind: false,
  canRename: false,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  canForkNow: true,
  hasCompletedRun: false,
  supports: {
    settlement: true,
    autoSettleOptOut: false,
    snooze: false,
    pinning: true,
    titleRegeneration: false,
    fork: true,
  },
  snoozePresets: [],
  squireTrack: null,
  canShareWithGuest: false,
  canTurnIntoProject: false,
};

const squire = (name: string, tracked: boolean) => ({
  id: SquireId.make(name.toLowerCase()),
  name,
  tracked,
});

// The palette lists Fork and the Squire tracking rows itself, with their search words and shortcut.
it.each([
  { name: "one Squire each way", squires: [squire("Research", false), squire("Release", true)] },
  {
    name: "several Squires each way",
    squires: [
      squire("Research", false),
      squire("Design", false),
      squire("Release", true),
      squire("Docs", true),
    ],
  },
])("leaves out the menu rows the palette has of its own, with $name", ({ squires }) => {
  state.items = buildThreadActionMenuItems({
    ...menuState,
    squireTrack: { isSquireThread: false, menu: { squires, canTrack: true, canUntrack: true } },
  });
  let values: ReadonlyArray<string> = [];
  function Probe() {
    values = useCommandPaletteThreadActions({ threadRef, projectCwd: null }).map(
      (item) => item.value,
    );
    return null;
  }
  renderToStaticMarkup(<Probe />);
  expect(values).toEqual([
    "thread-action:pin",
    "thread-action:settle",
    "thread-action:copy",
    "thread-action:archive",
    "thread-action:delete",
  ]);
});
