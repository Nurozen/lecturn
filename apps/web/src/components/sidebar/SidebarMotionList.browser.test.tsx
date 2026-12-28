import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { attachSidebarShiftGuard } from "../Sidebar.shiftGuard";
import { SidebarMotionList } from "./SidebarDragScope";

/** Project cards that scroll together, each with a list of its own, as the sidebar draws them. */
function Cards(props: {
  cards: ReadonlyArray<ReadonlyArray<string>>;
  onClick: (name: string) => void;
}) {
  return (
    <div ref={attachSidebarShiftGuard} style={{ position: "relative" }}>
      <ul>
        {props.cards.map((names, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- the cards never reorder here
          <li key={index} style={{ position: "relative" }}>
            <SidebarMotionList>
              {names.map((name) => (
                <li key={name}>
                  <button type="button" style={{ height: 40 }} onClick={() => props.onClick(name)}>
                    {name}
                  </button>
                </li>
              ))}
            </SidebarMotionList>
          </li>
        ))}
      </ul>
    </div>
  );
}

const press = { bubbles: true, cancelable: true, pointerId: 1, detail: 1 };
function pressButton(button: Element) {
  for (const type of ["pointerdown", "pointerup", "click"]) {
    button.dispatchEvent(new PointerEvent(type, press));
  }
}

it.each([
  { where: "in its own card", after: [["arrived", "first", "second"], ["other"]] },
  { where: "in the card above", after: [["arrived", "first"], ["second"]] },
])("drops a click on a row that a row arriving $where just pushed down", async ({ after }) => {
  const onClick = vi.fn();
  const before = after.map((names) => names.filter((name) => name !== "arrived"));
  await using screen = await render(<Cards cards={before} onClick={onClick} />);
  // A scripted click is no pointer press, so the move below does not count as the user's own.
  await act(() =>
    screen
      .getByRole("button", { name: "second" })
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(onClick).toHaveBeenCalledExactlyOnceWith("second");

  await screen.rerender(<Cards cards={after} onClick={onClick} />);
  pressButton(screen.getByRole("button", { name: "second" }).element());
  expect(onClick).toHaveBeenCalledOnce();
});

it("keeps the cards above an arriving row clickable", async () => {
  const onClick = vi.fn();
  await using screen = await render(<Cards cards={[["first"], ["second"]]} onClick={onClick} />);
  await screen.rerender(<Cards cards={[["first"], ["arrived", "second"]]} onClick={onClick} />);
  pressButton(screen.getByRole("button", { name: "first" }).element());
  expect(onClick).toHaveBeenCalledExactlyOnceWith("first");
});
