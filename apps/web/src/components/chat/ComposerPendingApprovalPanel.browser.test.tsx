import "../../index.css";

import { AppId, RuntimeRequestId } from "@lecturn/contracts";
import { ShieldIcon } from "lucide-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { render as renderUi, type Screen } from "../../../test/render";

import type { PendingApproval } from "../../session-logic";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { ComposerPendingApprovalPanel } from "./ComposerPendingApprovalPanel";

let container: HTMLDivElement;

let testScreen: Screen;

async function setup(): Promise<AsyncDisposable> {
  container = document.createElement("div");
  document.body.append(container);
  testScreen = await renderUi(null, { container, router: false });
  return {
    async [Symbol.asyncDispose]() {
      await testScreen[Symbol.asyncDispose]();
    },
  };
}

const approval: PendingApproval = {
  requestId: RuntimeRequestId.make("approval-1"),
  requestKind: "permission",
  createdAt: "2026-10-25T00:00:00.000Z",
  responseCapability: "live",
  options: [
    { decision: "decline", label: "Decline" },
    { decision: "accept", label: "Approve" },
    { decision: "cancel", label: "Cancel" },
  ],
  connectedAppTool: {
    appId: AppId.make("dev.example"),
    appName: "Example",
    toolName: "ex_window_flash",
    reason: "Flashes the Embed Host window",
    source: "app",
  },
};

// The banner as ChatComposer draws a pending approval.
async function render(
  width: number,
  reason = approval.connectedAppTool!.reason,
  toolTitle?: string,
) {
  container.style.width = `${width}px`;
  const shown = {
    ...approval,
    connectedAppTool: {
      ...approval.connectedAppTool!,
      reason,
      ...(toolTitle === undefined ? {} : { toolTitle }),
    },
  };
  await testScreen.rerender(
    <ComposerBanner.Root variant="warning" density="spacious">
      <ComposerBanner.Row layout="approval">
        <ComposerBanner.Icon>
          <ShieldIcon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <ComposerPendingApprovalPanel approval={shown} pendingCount={1} />
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <ComposerPendingApprovalActions
            requestId={approval.requestId}
            canRespond
            isResponding={false}
            options={approval.options}
            onRespondToApproval={async () => undefined}
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>,
  );
}

function layout() {
  const title = container.querySelector<HTMLElement>('[data-testid="app-approval-title"]')!;
  const reason = container.querySelector<HTMLElement>('[data-testid="app-approval-reason"]')!;
  const actions = container.querySelector<HTMLElement>('[data-slot="composer-banner-actions"]')!;
  return {
    title,
    titleBox: title.getBoundingClientRect(),
    reasonBox: reason.getBoundingClientRect(),
    actionsBox: actions.getBoundingClientRect(),
  };
}

const actionsCenter = (box: DOMRect) => box.top + box.height / 2;

describe("ComposerPendingApprovalPanel for a connected app's tool", () => {
  it("stacks the reason under the tool with the actions beside both while they fit", async () => {
    await using _setup = await setup();
    await render(560);
    const { title, titleBox, reasonBox, actionsBox } = layout();

    expect(title.textContent).toBe("Approve ex_window_flash");
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    expect(reasonBox.top).toBeGreaterThanOrEqual(titleBox.bottom);
    expect(reasonBox.left).toBeCloseTo(titleBox.left, 0);
    expect(actionsBox.left).toBeGreaterThanOrEqual(Math.max(titleBox.right, reasonBox.right));
    expect(actionsCenter(actionsBox)).toBeGreaterThan(titleBox.top);
    expect(actionsCenter(actionsBox)).toBeLessThan(reasonBox.bottom);
  });

  it("wraps a long reason to two sans lines, then truncates, without moving the actions", async () => {
    await using _setup = await setup();
    await render(560, "Flashes the Embed Host window ".repeat(8));
    const { titleBox, reasonBox, actionsBox } = layout();
    const reason = container.querySelector<HTMLElement>('[data-testid="app-approval-reason"]')!;
    const style = getComputedStyle(reason);

    expect(style.fontFamily).toBe(getComputedStyle(layout().title).fontFamily);
    expect(reasonBox.height).toBeCloseTo(2 * Number.parseFloat(style.lineHeight), 0);
    expect(reason.scrollHeight).toBeGreaterThan(reason.clientHeight);
    expect(actionsBox.left).toBeGreaterThanOrEqual(reasonBox.right);
    expect(actionsCenter(actionsBox)).toBeLessThan(reasonBox.bottom);
    expect(actionsCenter(actionsBox)).toBeGreaterThan(titleBox.top);
  });

  it("wraps the actions below the reason instead of cutting the tool name short", async () => {
    await using _setup = await setup();
    await render(300);
    const { title, titleBox, reasonBox, actionsBox } = layout();

    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    expect(titleBox.height).toBeLessThan(20);
    expect(reasonBox.top).toBeGreaterThanOrEqual(titleBox.bottom);
    expect(actionsBox.top).toBeGreaterThanOrEqual(reasonBox.bottom);
  });

  it("names the tool by its declared title when it has one", async () => {
    await using _setup = await setup();
    await render(380, approval.connectedAppTool!.reason, "Flash window");
    const { title } = layout();

    expect(title.textContent).toBe("Approve Flash window");
    expect(
      container.querySelector('[data-app-tool-approval="true"]')?.getAttribute("aria-label"),
    ).toBe("Approve Flash window");
  });
});

describe("a background agent's approval", () => {
  const LONG_COMMAND = `echo one${"\n".repeat(8)}touch two.txt`;
  const showCommand = (id: string, detail: string) =>
    testScreen.rerender(
      <ComposerPendingApprovalPanel
        approval={{
          requestId: RuntimeRequestId.make(id),
          requestKind: "command",
          createdAt: "2026-10-25T00:00:00.000Z",
          responseCapability: "live",
          detail,
          background: {},
        }}
        pendingCount={1}
      />,
    );

  it("shows the next command from its start", async () => {
    await using _setup = await setup();
    const viewport = () =>
      testScreen.getByRole("group", { name: "Command", exact: true }).element();
    await showCommand("first", LONG_COMMAND);
    viewport().scrollTop = 40;
    expect(viewport().scrollTop).toBe(40);
    expect(viewport().getAttribute("tabindex")).toBe("0");
    await showCommand("second", LONG_COMMAND);
    expect(viewport().scrollTop).toBe(0);
  });

  it.each([
    ["echo one", false],
    [LONG_COMMAND, true],
  ])("shows a scrollbar only when more of the command follows: %j", async (detail, more) => {
    await using _setup = await setup();
    await showCommand("first", detail);
    const scrollbar = () =>
      container.querySelector('[data-slot="scroll-area-scrollbar"][data-orientation="vertical"]');
    if (!more) {
      expect(scrollbar()).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(scrollbar()).not.toBeNull());
    await vi.waitFor(() => expect(getComputedStyle(scrollbar()!).opacity).toBe("1"));
  });
});

describe("ComposerPendingApprovalActions", () => {
  it("ignores a click in the first half second of each request it shows", async () => {
    await using _ = await setup();
    let now = 10_000;
    using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const answers: string[] = [];
    const show = (requestId: string) =>
      testScreen.rerender(
        <ComposerPendingApprovalActions
          key={requestId}
          requestId={RuntimeRequestId.make(requestId)}
          canRespond
          isResponding={false}
          onRespondToApproval={async (id, decision) => answers.push(`${id} ${decision}`)}
        />,
      );
    const approve = () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Approve")!
        .click();

    await show("first");
    now += 499;
    approve();
    expect(answers).toEqual([]);
    now += 1;
    approve();
    expect(answers).toEqual(["first accept"]);

    await show("second");
    approve();
    now += 499;
    approve();
    expect(answers).toEqual(["first accept"]);
    now += 1;
    approve();
    expect(answers).toEqual(["first accept", "second accept"]);
  });
});
