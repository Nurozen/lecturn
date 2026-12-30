import { EnvironmentId, type StaveProjectInfo } from "@lecturn/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ operate: true }));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => state.operate,
}));
vi.mock(import("../../state/server"), async (original) => ({
  ...(await original()),
  serverEnvironment: { configValueAtom: () => "config" } as never,
}));
vi.mock(import("../../rpc/atomRegistry"), async (original) => ({
  ...(await original()),
  appAtomRegistry: {
    get: (atom: unknown) =>
      atom === "config"
        ? { environment: { capabilities: { stave: true } }, settings: { stave: { enabled: true } } }
        : AsyncResult.initial(),
  } as never,
}));

import { readStaveSpaceLifecycleMenuEntry } from "./staveSpaceLifecycle";

it("lets a viewer see but not use the archive entry of a space", () => {
  const stave = {
    kind: "space",
    spaceId: "alpha",
    state: "live",
    createdAt: "2026-12-01T00:00:00.000Z",
  } as unknown as StaveProjectInfo;
  const read = () =>
    readStaveSpaceLifecycleMenuEntry({
      environmentId: EnvironmentId.make("local"),
      workspaceRoot: "/alpha",
      stave,
    })?.disabled;
  expect(read()).toBe(false);
  state.operate = false;
  expect(read()).toBe(true);
});
