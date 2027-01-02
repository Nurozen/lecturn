import { RuntimeRequestId } from "@lecturn/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingApproval } from "../../lib/threadActivity";

type Children = { children?: ReactNode };
type Press = { onPress?: () => void };

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: Children & Press & { accessibilityLabel?: string }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: ({ accessibilityLabel, onPress }: Press & { accessibilityLabel?: string }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: Press & { label: string }) => (
    <button type="button" aria-label={label} onClick={onPress} />
  ),
}));

import { FoldedApprovalCard, PendingApprovalCard, useApprovalFold } from "./PendingApprovalCard";

const approval = (id: string): PendingApproval => ({
  requestId: RuntimeRequestId.make(id),
  requestKind: "command",
  createdAt: "2026-10-25T00:00:00.000Z",
  detail: `echo ${id}`,
  responseCapability: "live",
  background: { agentName: "Update the docs" },
});

function setup() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    container,
    show: (node: ReactNode) => act(() => root.render(node)),
    press: (label: string) =>
      act(() => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("ignores a tap in the first half second of each request it shows", () => {
  using screen = setup();
  let now = 10_000;
  using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const onRespond = vi.fn(async () => undefined);
  const show = (id: string) =>
    screen.show(
      <PendingApprovalCard
        key={id}
        canOperateThread
        approval={approval(id)}
        respondingApprovalId={null}
        onRespond={onRespond}
      />,
    );

  show("first");
  now += 499;
  screen.press("Allow once");
  expect(onRespond).not.toHaveBeenCalled();
  now += 1;
  screen.press("Allow once");
  expect(onRespond.mock.calls).toEqual([["first", "accept"]]);

  show("second");
  screen.press("Allow once");
  expect(onRespond).toHaveBeenCalledTimes(1);
  now += 500;
  screen.press("Allow once");
  expect(onRespond).toHaveBeenLastCalledWith("second", "accept");
});

it("says who asks and that messages leave it open, and folds to a line without answers", () => {
  using screen = setup();
  const onPage = vi.fn();
  const next = RuntimeRequestId.make("tests");
  const onFold = vi.fn();
  screen.show(
    <PendingApprovalCard
      canOperateThread
      approval={approval("docs")}
      respondingApprovalId={null}
      onRespond={async () => undefined}
      card={{ position: 2, count: 3, next }}
      onPage={onPage}
      onFold={onFold}
    />,
  );
  expect(screen.container.textContent).toContain('Asked by background agent "Update the docs"');
  expect(screen.container.textContent).toContain("Messages you send leave this open");
  expect(screen.container.textContent).toContain("2/3");
  screen.press("Next request");
  screen.press("Hide request");
  expect(onPage).toHaveBeenCalledExactlyOnceWith(next);
  expect(onFold).toHaveBeenCalledOnce();

  const onUnfold = vi.fn();
  let now = 10_000;
  using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  screen.show(<FoldedApprovalCard approval={approval("docs")} count={3} onUnfold={onUnfold} />);
  expect(screen.container.textContent).toBe('Approval needed "Update the docs"echo docs3');
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
  const line = screen.container.querySelector("button")!;
  expect(line.getAttribute("aria-label")).toBe(
    'Approval needed "Update the docs" echo docs, 3 requests',
  );
  act(() => line.click());
  expect(onUnfold).not.toHaveBeenCalled();
  now += 500;
  act(() => line.click());
  expect(onUnfold).toHaveBeenCalledOnce();
});

it("folds only as the keyboard or a child's request comes or by a tap, and not for the next approval", () => {
  using screen = setup();
  function Fold(props: {
    readonly pinned: boolean;
    readonly keyboard: boolean;
    readonly childRequests: ReadonlyArray<string>;
  }) {
    const [folded, setFolded] = useApprovalFold(props.pinned, props.keyboard, props.childRequests);
    return (
      <>
        <button type="button" aria-label="fold" onClick={() => setFolded(true)} />
        <button type="button" aria-label="unfold" onClick={() => setFolded(false)} />
        {folded ? "folded" : "open"}
      </>
    );
  }
  const shown = (pinned: boolean, keyboard: boolean, childRequests: string[] = []) => {
    screen.show(<Fold {...{ pinned, keyboard, childRequests }} />);
    return screen.container.textContent;
  };
  // A message was typed before an agent asks.
  expect(shown(false, false)).toBe("open");
  expect(shown(false, true)).toBe("open");
  expect(shown(false, false)).toBe("open");
  expect(shown(true, false)).toBe("open");

  expect(shown(true, true)).toBe("folded");
  expect(shown(true, false)).toBe("folded");
  screen.press("unfold");
  expect(shown(true, false)).toBe("open");
  expect(shown(true, true)).toBe("folded");

  // That one is answered elsewhere, and later another agent asks.
  expect(shown(false, false)).toBe("open");
  expect(shown(true, false)).toBe("open");
  screen.press("fold");
  expect(shown(true, false)).toBe("folded");
  expect(shown(false, true)).toBe("open");
  expect(shown(true, true)).toBe("folded");

  // A request that comes while the keyboard still goes down folds it as well.
  screen.press("unfold");
  expect(shown(true, true, ["one"])).toBe("folded");
  screen.press("unfold");
  expect(shown(true, false, ["one"])).toBe("open");
  expect(shown(true, false, ["one", "two"])).toBe("folded");
  screen.press("unfold");
  expect(shown(true, false, ["two"])).toBe("open");
  expect(shown(true, false, ["three"])).toBe("folded");
  expect(shown(true, false)).toBe("folded");
  expect(shown(false, false, ["one"])).toBe("open");
  expect(shown(true, false, ["one"])).toBe("folded");
});
