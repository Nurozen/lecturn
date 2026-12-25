import { describe, expect, it } from "vite-plus/test";

import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

const base = {
  permissionsInEffortMenu: true,
  matchesDefault: true,
  collapsed: false,
  measuredHiddenBlockCount: 0,
};

describe("resolveComposerControlsOwnership", () => {
  it("hides the chip at the default and lets the model picker answer composer.mode", () => {
    const result = resolveComposerControlsOwnership(base);
    expect(result).toMatchObject({
      accessDisplay: "hidden",
      showModeBlock: false,
      hiddenBlockIds: [],
      pickerOwnsModeShortcut: true,
    });
  });

  it("shows a labelled chip that owns composer.mode when the mode differs", () => {
    const result = resolveComposerControlsOwnership({ ...base, matchesDefault: false });
    expect(result).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      pickerOwnsModeShortcut: false,
    });
  });

  it("gives an overflowed chip's Permissions to the overflow menu", () => {
    const result = resolveComposerControlsOwnership({
      ...base,
      matchesDefault: false,
      measuredHiddenBlockCount: 1,
    });
    expect(result.hiddenBlockIds).toEqual(["mode"]);
    expect(result.overflowShowsPermissions).toBe(true);
    expect(result.pickerOwnsModeShortcut).toBe(false);
  });

  it("shows the non-default chip as an icon in the compacted row", () => {
    const result = resolveComposerControlsOwnership({
      ...base,
      matchesDefault: false,
      collapsed: true,
    });
    expect(result.accessDisplay).toBe("icon");
  });

  it("keeps the labelled chip at the default in the Lecturn look", () => {
    const lecturn = { ...base, permissionsInEffortMenu: false };
    expect(resolveComposerControlsOwnership(lecturn)).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      hiddenBlockIds: [],
      pickerOwnsModeShortcut: false,
    });
    expect(resolveComposerControlsOwnership({ ...lecturn, collapsed: true }).accessDisplay).toBe(
      "label",
    );
    // The overflowed chip takes Permissions into the overflow menu, not the model picker.
    const overflowed = resolveComposerControlsOwnership({
      ...lecturn,
      measuredHiddenBlockCount: 1,
    });
    expect(overflowed.hiddenBlockIds).toEqual(["mode"]);
    expect(overflowed.overflowShowsPermissions).toBe(true);
    expect(overflowed.pickerOwnsModeShortcut).toBe(false);
  });
});
