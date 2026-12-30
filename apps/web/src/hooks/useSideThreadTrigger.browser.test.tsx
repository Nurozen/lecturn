import type { SideThreadOpenIntent } from "@lecturn/client-runtime/side-thread";
import { I18nProvider } from "../i18n/I18nProvider";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { RightPanelAllowedContext } from "../lib/rightPanelAllowed";
import { useSideThreadTrigger } from "./useSideThreadTrigger";

const mocks = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ contextMenu: { show: mocks.show } })) as never,
}));

const open = vi.fn<(intent: SideThreadOpenIntent) => void>();

function Row({ panel }: { readonly panel?: boolean }) {
  const trigger = useSideThreadTrigger();
  return (
    <button type="button" {...trigger(open, panel === undefined ? undefined : { panel })}>
      Side chat
    </button>
  );
}

async function menuItems(allowed: boolean, panel?: boolean) {
  mocks.show.mockReset().mockResolvedValue(null);
  await using screen = await render(
    <I18nProvider>
      <RightPanelAllowedContext value={allowed}>
        <Row {...(panel === undefined ? {} : { panel })} />
      </RightPanelAllowedContext>
    </I18nProvider>,
  );
  await screen.getByRole("button", { name: "Side chat" }).click({ button: "right" });
  await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledOnce());
  return (mocks.show.mock.calls[0]![0] as ReadonlyArray<{ readonly id: string }>).map(
    (item) => item.id,
  );
}

it("offers the side panel only where one is drawn", async () => {
  expect(await menuItems(true)).toEqual(["panel", "main"]);
  expect(await menuItems(true, false)).toEqual(["main"]);
  expect(await menuItems(false)).toEqual(["main"]);
});
