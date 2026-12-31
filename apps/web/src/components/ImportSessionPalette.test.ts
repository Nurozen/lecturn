import { EnvironmentId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ operate: true }));

vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => state.operate) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readEnvironmentSupportsForking: (() => true) as never,
  readEnvironmentProviders: (() => [
    { driver: "codex", enabled: true, externalSessions: "supported" },
  ]) as never,
}));

import { readCanImportSessions } from "./ImportSessionPalette";

it("offers imports only to someone who can start threads there", () => {
  const environmentId = EnvironmentId.make("local");
  expect(readCanImportSessions(environmentId)).toBe(true);
  state.operate = false;
  expect(readCanImportSessions(environmentId)).toBe(false);
});
