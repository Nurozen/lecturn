import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import "~/index.css";
import { SidebarMotionList } from "./SidebarDragScope";

it("drops a click on a row that another row just pushed down", async () => {
  const onClick = vi.fn();
  const list = (names: ReadonlyArray<string>) => (
    <SidebarMotionList>
      {names.map((name) => (
        <li key={name}>
          <button type="button" style={{ height: 40 }} onClick={() => onClick(name)}>
            {name}
          </button>
        </li>
      ))}
    </SidebarMotionList>
  );
  await using screen = await render(list(["first", "second"]));
  // A scripted click is no pointer press, so the move below does not count as the user's own.
  await act(() =>
    screen
      .getByRole("button", { name: "second" })
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(onClick).toHaveBeenCalledExactlyOnceWith("second");

  await screen.rerender(list(["arrived", "first", "second"]));
  const moved = screen.getByRole("button", { name: "second" }).element();
  const press = { bubbles: true, cancelable: true, pointerId: 1, detail: 1 };
  for (const type of ["pointerdown", "pointerup", "click"]) {
    moved.dispatchEvent(new PointerEvent(type, press));
  }
  expect(onClick).toHaveBeenCalledOnce();
});

it("keeps a click on a row that a fold in the card above just moved", async () => {
  const onClick = vi.fn();
  const cards = (open: boolean) => (
    <div>
      {open ? <div style={{ height: 80 }} /> : null}
      <SidebarMotionList>
        <li>
          <button type="button" style={{ height: 40 }} onClick={onClick}>
            thread
          </button>
        </li>
      </SidebarMotionList>
    </div>
  );
  await using screen = await render(cards(false));
  for (const open of [true, false]) {
    onClick.mockClear();
    await screen.rerender(cards(open));
    const row = screen.getByRole("button", { name: "thread" }).element();
    for (const type of ["pointerdown", "pointerup", "click"]) {
      row.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, detail: 1 }),
      );
    }
    expect(onClick).toHaveBeenCalledOnce();
  }
});
