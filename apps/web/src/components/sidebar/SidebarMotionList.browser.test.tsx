import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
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
