import { RuntimeRequestId } from "@lecturn/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingApproval } from "../../lib/threadActivity";

type Children = { children?: ReactNode };
type Press = { onPress?: () => void };

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children, onPress }: Children & Press) => (
    <button type="button" onClick={onPress}>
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
  const onNext = vi.fn();
  const onFold = vi.fn();
  screen.show(
    <PendingApprovalCard
      canOperateThread
      approval={approval("docs")}
      respondingApprovalId={null}
      onRespond={async () => undefined}
      position={2}
      count={3}
      onNext={onNext}
      onFold={onFold}
    />,
  );
  expect(screen.container.textContent).toContain('Asked by background agent "Update the docs"');
  expect(screen.container.textContent).toContain("Messages you send leave this open");
  expect(screen.container.textContent).toContain("2/3");
  screen.press("Next request");
  screen.press("Hide request");
  expect(onNext).toHaveBeenCalledOnce();
  expect(onFold).toHaveBeenCalledOnce();

  const onUnfold = vi.fn();
  screen.show(<FoldedApprovalCard approval={approval("docs")} count={3} onUnfold={onUnfold} />);
  expect(screen.container.textContent).toBe("Update the docsecho docs3");
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
  act(() => screen.container.querySelector("button")!.click());
  expect(onUnfold).toHaveBeenCalledOnce();
});

it("folds each time the keyboard opens, and stays folded until a tap", () => {
  using screen = setup();
  function Fold({ keyboard }: { readonly keyboard: boolean }) {
    const [folded, setFolded] = useApprovalFold(keyboard);
    return (
      <button type="button" aria-label="unfold" onClick={() => setFolded(false)}>
        {folded ? "folded" : "open"}
      </button>
    );
  }
  const shown = (keyboard: boolean) => {
    screen.show(<Fold keyboard={keyboard} />);
    return screen.container.textContent;
  };
  expect(shown(false)).toBe("open");
  expect(shown(true)).toBe("folded");
  expect(shown(false)).toBe("folded");
  screen.press("unfold");
  expect(shown(false)).toBe("open");
  expect(shown(true)).toBe("folded");
});
