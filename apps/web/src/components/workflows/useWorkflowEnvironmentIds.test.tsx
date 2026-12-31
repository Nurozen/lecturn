import { EnvironmentId } from "@lecturn/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const flags = vi.hoisted(() => ({ available: false }));
const HOST_ID = EnvironmentId.make("host");

vi.mock(import("@lecturn/contracts"), async (original) => {
  const actual = await original();
  return Object.defineProperty({ ...actual }, "WORKFLOWS_AVAILABLE", {
    get: () => flags.available,
  });
});
vi.mock(import("../../state/environments"), () => ({
  useConnectedEnvironmentIds: (() => [HOST_ID]) as never,
}));
vi.mock(import("../../state/entities"), () => ({
  useServerConfigs: (() => new Map([[HOST_ID, { settings: { workflowsEnabled: true } }]])) as never,
}));

import { useWorkflowEnvironmentIds } from "./useWorkflowEnvironmentIds";

it.each([
  [true, "host"],
  [false, ""],
])("lists a host that reports workflows on while this build has them: %s", (available, listed) => {
  flags.available = available;
  const Ids = () => useWorkflowEnvironmentIds().join();
  expect(renderToStaticMarkup(<Ids />)).toBe(listed);
});
