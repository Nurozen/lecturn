import { EnvironmentId, ThreadId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { RightPanelAllowedContext } from "../lib/rightPanelAllowed";
import { useLinkedThreadOpener } from "./linkedThreadView";

const mocks = vi.hoisted(() => ({ openRead: vi.fn() }));
vi.mock(import("../lib/sideChatPane"), async (original) => ({
  ...(await original()),
  openLinkedThreadRead: mocks.openRead as never,
}));
vi.mock(import("./environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => null) as never,
}));
vi.mock(import("./peerLinks"), async (original) => ({
  ...(await original()),
  useLinkedEnvironments: (() => new Map([["remote", {}]])) as never,
}));

const panelRef = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("parent") };
const thread = {
  environmentId: EnvironmentId.make("remote"),
  threadId: ThreadId.make("child"),
  label: "Remote",
};

function Opener() {
  const opener = useLinkedThreadOpener(panelRef, thread, "Child");
  return (
    <button type="button" onClick={() => opener?.open("panel")}>
      Open
    </button>
  );
}

it("reads a linked thread on the main screen where no right panel is drawn", async () => {
  for (const allowed of [true, false]) {
    mocks.openRead.mockClear();
    await using screen = await render(
      <RightPanelAllowedContext value={allowed}>
        <Opener />
      </RightPanelAllowedContext>,
    );
    await screen.getByRole("button", { name: "Open" }).click();
    await vi.waitFor(() => expect(mocks.openRead).toHaveBeenCalledOnce());
    expect(mocks.openRead.mock.calls[0]![0]).toMatchObject({
      panelRef: allowed ? panelRef : null,
    });
  }
});
