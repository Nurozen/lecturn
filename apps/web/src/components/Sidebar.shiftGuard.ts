// How long a row the list just moved ignores presses. A click that was already
// on its way when the row slid under the pointer lands within this window.
const MOVED_ROW_PRESS_DELAY_MS = 500;
// Moves this soon after the user's own press or key are theirs, such as the next
// row sliding up after Settle. Same window as Cumulative Layout Shift's
// hadRecentInput.
const OWN_INPUT_WINDOW_MS = 500;

const PRESS_FOLLOW_UPS = ["click", "auxclick", "dblclick", "contextmenu"] as const;

// Editing text cannot move rows. Enter and modified keys in a field can, such as
// sending a message or a shortcut.
function editsText(event: KeyboardEvent) {
  const target = event.target;
  const editable =
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement);
  return editable && event.key !== "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey;
}

// A project card is a row too, so "half a row" stays the height of a thread row.
const MAX_ROW_HEIGHT_PX = 40;

function readTops(list: HTMLElement, nested: boolean) {
  const tops = new Map<HTMLElement, number>();
  if (list.getClientRects().length === 0) return tops;
  if (!nested) {
    for (const child of list.children) {
      if (child instanceof HTMLElement) tops.set(child, child.offsetTop);
    }
    return tops;
  }
  const origins = new Map<Element, number>([[list, 0]]);
  const topOf = (node: HTMLElement): number => {
    const parent = node.offsetParent;
    if (!(parent instanceof HTMLElement) || !list.contains(parent)) return node.offsetTop;
    let origin = origins.get(parent);
    if (origin === undefined) {
      origin = topOf(parent);
      origins.set(parent, origin);
    }
    return origin + node.offsetTop;
  };
  for (const row of list.querySelectorAll("li")) tops.set(row, topOf(row));
  return tops;
}

/**
 * Drops presses on rows that something other than the user just moved, so a
 * thread settling, waking or arriving above the pointer cannot hand its click
 * to the neighbouring row. Call `update` after each commit that can move rows.
 * With `nested`, every `li` below is a row; else the list must be the children's offsetParent.
 */
export function createSidebarShiftGuard(list: HTMLElement, nested = false) {
  const view = list.ownerDocument.defaultView;
  let tops = readTops(list, nested);
  const movedAt = new WeakMap<Element, number>();
  let lastInputAt = Number.NEGATIVE_INFINITY;
  // Pointers still down on a dropped press. Only their own release or cancel ends the drop, so
  // a key or another pointer meanwhile cannot hand that press's click to the row.
  const heldDrops = new Set<number>();
  let pressDropped = false;
  let releasedDrop: number | null = null;

  const rowOf = (target: EventTarget | null) => {
    if (nested) {
      const row = target instanceof Element ? target.closest("li") : null;
      return row !== null && list.contains(row) ? row : null;
    }
    let node = target instanceof Node ? target : null;
    while (node !== null && node.parentNode !== list) node = node.parentNode;
    return node instanceof Element ? node : null;
  };
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const onPointerDown = (event: PointerEvent) => {
    // A new press from the same pointer means its earlier release was missed.
    heldDrops.delete(event.pointerId);
    if (releasedDrop === event.pointerId) releasedDrop = null;
    const now = performance.now();
    const row = rowOf(event.target);
    const moved = row === null ? undefined : movedAt.get(row);
    if (moved !== undefined && now - moved < MOVED_ROW_PRESS_DELAY_MS) {
      heldDrops.add(event.pointerId);
      pressDropped = true;
      swallow(event);
      return;
    }
    pressDropped = false;
    lastInputAt = now;
  };
  const onPointerUp = (event: PointerEvent) => {
    const dropped = heldDrops.delete(event.pointerId);
    releasedDrop = dropped ? event.pointerId : null;
    pressDropped = dropped;
    if (dropped) {
      if (rowOf(event.target) !== null) swallow(event);
      return;
    }
    lastInputAt = performance.now();
  };
  const onPointerCancel = (event: PointerEvent) => {
    heldDrops.delete(event.pointerId);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    pressDropped = false;
    if (!editsText(event)) lastInputAt = performance.now();
  };
  const onPressFollowUp = (event: MouseEvent) => {
    // Keyboard activation clicks carry no click count; only pointer presses are dropped.
    if (event.type === "click" && event.detail === 0) return;
    const dropped =
      event instanceof PointerEvent && event.pointerId >= 0
        ? heldDrops.has(event.pointerId) || releasedDrop === event.pointerId
        : pressDropped;
    if (dropped && rowOf(event.target) !== null) swallow(event);
  };

  // Window capture runs before React and dnd-kit see the press.
  view?.addEventListener("pointerdown", onPointerDown, { capture: true });
  view?.addEventListener("pointerup", onPointerUp, { capture: true });
  view?.addEventListener("pointercancel", onPointerCancel, { capture: true });
  view?.addEventListener("keydown", onKeyDown, { capture: true });
  for (const type of PRESS_FOLLOW_UPS) {
    view?.addEventListener(type, onPressFollowUp, { capture: true });
  }

  return {
    update() {
      const next = readTops(list, nested);
      const now = performance.now();
      // A list filling from empty slid nothing under the pointer.
      const ownMove = tops.size === 0 || now - lastInputAt < OWN_INPUT_WINDOW_MS;
      for (const [row, top] of next) {
        const previous = tops.get(row);
        if (previous === top) continue;
        // A nudge of under half a row, such as a header settling, still leaves the row the pointer
        // aimed at under it.
        const height = Math.min(row.offsetHeight, MAX_ROW_HEIGHT_PX);
        if (previous !== undefined && Math.abs(top - previous) * 2 < height) continue;
        // The latest move decides: one the user caused clears an earlier mark.
        if (ownMove) movedAt.delete(row);
        else movedAt.set(row, now);
      }
      tops = next;
    },
    dispose() {
      view?.removeEventListener("pointerdown", onPointerDown, { capture: true });
      view?.removeEventListener("pointerup", onPointerUp, { capture: true });
      view?.removeEventListener("pointercancel", onPointerCancel, { capture: true });
      view?.removeEventListener("keydown", onKeyDown, { capture: true });
      for (const type of PRESS_FOLLOW_UPS) {
        view?.removeEventListener(type, onPressFollowUp, { capture: true });
      }
    },
  };
}

/**
 * One guard for everything that scrolls together, so a thread arriving in one project card
 * also guards the cards below it. Pass it as the ref of a positioned element around the lists.
 */
export function attachSidebarShiftGuard(container: HTMLElement | null) {
  if (container === null) return;
  const guard = createSidebarShiftGuard(container, true);
  const observer = new MutationObserver(() => guard.update());
  observer.observe(container, { childList: true, subtree: true });
  // A fold moves rows until its transition ends. Measured then, the move still counts as the
  // press that started it, not as news from the next commit.
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.propertyName === "height") guard.update();
  };
  container.addEventListener("transitionend", onTransitionEnd);
  return () => {
    observer.disconnect();
    container.removeEventListener("transitionend", onTransitionEnd);
    guard.dispose();
  };
}
