import "~/index.css";
import "../../embed/embed.css";
import "../../embed/embedComposer.css";

import { scopeProjectRef } from "@lecturn/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@lecturn/contracts";
import { type ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { render as renderUi, type Screen } from "../../../test/render";

import { EmbedPresentationContext } from "../../embed/EmbedPresentationContext";
import { measureRestingComposerControls } from "../chat/restingComposerControlsMeasurement";
import { EmbedComposerFooter } from "./EmbedComposerFooter";

const presentation = {
  projectRef: scopeProjectRef(EnvironmentId.make("env-1"), ProjectId.make("project-1")),
};

let container: HTMLDivElement;

let testScreen: Screen;

async function setup(): Promise<AsyncDisposable> {
  container = document.createElement("div");
  container.style.width = "360px";
  document.body.append(container);
  testScreen = await renderUi(null, { container, router: false });
  return {
    async [Symbol.asyncDispose]() {
      await testScreen[Symbol.asyncDispose]();
      delete document.documentElement.dataset.lecturnEmbed;
    },
  };
}

// The footer's two children as ChatComposer passes them: the controls, then the actions.
const controlsChild = (
  <div
    data-chat-composer-controls="left"
    data-chat-composer-footer-controls="true"
    className="relative -m-1 -ms-3.5 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1 ps-3.5"
  >
    <button type="button" data-chat-provider-model-picker className="w-28 shrink-0">
      Opus 5
    </button>
    <div data-resting-block="traits" className="flex w-max min-w-max shrink-0 items-center">
      <button type="button" className="w-24">
        High
      </button>
    </div>
    <div data-resting-block="mode" className="flex w-max min-w-max shrink-0 items-center">
      <button type="button" className="w-32">
        Supervised
      </button>
    </div>
  </div>
);
const actionsChild = (
  <div data-chat-composer-actions="right" className="flex shrink-0 items-center justify-end">
    <button type="button">Send</button>
  </div>
);

const footer = (stacked: boolean) => (
  <EmbedComposerFooter
    stacked={stacked}
    contextual={<button type="button">Contextual · Off</button>}
    data-chat-composer-footer="true"
    className="flex min-w-0 flex-nowrap items-center justify-between gap-2 px-3 pb-3"
  >
    {controlsChild}
    {actionsChild}
  </EmbedComposerFooter>
);

const render = (node: ReactNode, embedded: boolean) => {
  if (embedded) document.documentElement.dataset.lecturnEmbed = "";
  return testScreen.rerender(
    embedded ? (
      <EmbedPresentationContext value={presentation}>{node}</EmbedPresentationContext>
    ) : (
      node
    ),
  );
};

const buttonTexts = (element: Element) =>
  Array.from(element.querySelectorAll("button"), (button) => button.textContent);

// The editor ChatComposer renders above the footer, with the same classes the input line has.
const composer = (stacked: boolean) => (
  <div data-slot="composer-shell" className="relative">
    <div data-chat-composer-body="true" className="relative px-3 pt-3.5 pb-2">
      <div className="relative" style={{ paddingRight: "calc(5rem + 1rem)" }}>
        <div className="relative flow-root text-sm">
          <div
            data-testid="composer-editor"
            className="composer-tiptap -m-1 block min-h-19.5 p-1 leading-relaxed"
          >
            <p>
              <br />
            </p>
          </div>
          <div
            data-composer-placeholder
            className="pointer-events-none absolute inset-0 leading-relaxed"
          >
            Ask anything, @tag files/folders, $use skills, or / for commands
          </div>
        </div>
      </div>
    </div>
    {footer(stacked)}
  </div>
);

describe("EmbedComposerFooter", () => {
  it("puts model, effort and access on the first row and Contextual on the second", async () => {
    await using _setup = await setup();
    await render(footer(true), true);

    const rows = container.querySelectorAll(
      '[data-testid="embed-composer-footer"] [data-testid="embed-composer-footer-row"]',
    );
    expect(rows).toHaveLength(2);
    const [first, second] = rows as unknown as [HTMLElement, HTMLElement];
    expect(buttonTexts(first)).toEqual(["Opus 5", "High", "Supervised"]);
    expect(buttonTexts(second)).toEqual(["Contextual · Off"]);
    expect(second.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      first.getBoundingClientRect().bottom,
    );

    // The controls row has no overflow menu, so the measurement keeps every block in place.
    const controls = first.querySelector<HTMLElement>("[data-chat-composer-footer-controls]")!;
    expect(measureRestingComposerControls(controls)?.keepsBlocks).toBe(true);
  });

  it("puts attach and send at the end of the one-line input", async () => {
    await using _setup = await setup();
    await render(composer(true), true);

    const editor = container.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
    const placeholder = container.querySelector<HTMLElement>("[data-composer-placeholder]")!;
    const actions = container.querySelector<HTMLElement>(
      '[data-testid="embed-composer-inline-actions"]',
    )!;
    const footerBox = container
      .querySelector<HTMLElement>('[data-testid="embed-composer-footer"]')!
      .getBoundingClientRect();
    const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight);
    const line = editor.getBoundingClientRect();
    const actionsBox = actions.getBoundingClientRect();

    expect(line.height).toBeLessThanOrEqual(lineHeight + 8);
    expect(placeholder.getBoundingClientRect().height).toBeLessThanOrEqual(lineHeight + 1);
    expect(placeholder.scrollWidth).toBeGreaterThan(placeholder.clientWidth);
    const lineCenter = line.top + line.height / 2;
    const actionsCenter = actionsBox.top + actionsBox.height / 2;
    expect(Math.abs(actionsCenter - lineCenter)).toBeLessThanOrEqual(2);
    expect(actionsBox.bottom).toBeLessThanOrEqual(footerBox.top);
    expect(footerBox.right - actionsBox.right).toBe(12);
    expect(buttonTexts(actions)).toEqual(["Send"]);
  });

  it("keeps the editor's own height while the footer rests in one row", async () => {
    await using _setup = await setup();
    await render(composer(false), true);

    const editor = container.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
    expect(editor.getBoundingClientRect().height).toBeGreaterThan(60);
    expect(
      getComputedStyle(container.querySelector("[data-composer-placeholder]")!).whiteSpace,
    ).toBe("normal");
  });

  it("keeps the controls and actions mounted when the embed footer stops stacking", async () => {
    await using _setup = await setup();
    await render(footer(true), true);
    const controls = container.querySelector("[data-chat-composer-footer-controls]");
    const actions = container.querySelector("[data-chat-composer-actions]");

    await render(footer(false), true);

    expect(container.querySelector("[data-chat-composer-footer-controls]")).toBe(controls);
    expect(container.querySelector("[data-chat-composer-actions]")).toBe(actions);
    expect(container.textContent).not.toContain("Contextual");
    const [first] = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid="embed-composer-footer-row"]'),
    );
    expect(getComputedStyle(first!).display).toBe("contents");
    expect(
      getComputedStyle(container.querySelector('[data-testid="embed-composer-inline-actions"]')!)
        .display,
    ).toBe("contents");
  });

  it("draws Contextual as text only, without its icon", async () => {
    await using _setup = await setup();
    const contextual = (
      <button type="button">
        <svg data-testid="contextual-icon" className="size-3.5" />
        <span data-composer-control-label>Contextual · Off</span>
      </button>
    );
    await render(
      <EmbedComposerFooter stacked contextual={contextual} className="flex">
        {controlsChild}
        {actionsChild}
      </EmbedComposerFooter>,
      true,
    );
    const icon = container.querySelector('[data-testid="contextual-icon"]')!;
    expect(getComputedStyle(icon).display).toBe("none");

    // The resting row keeps the icon only while it is all the control shows.
    await render(
      <div data-chat-composer-footer-controls="true">
        <div data-resting-block="contextual" data-composer-block-icon-only="false">
          {contextual}
        </div>
        <div data-resting-block="contextual" data-composer-block-icon-only="true">
          {contextual}
        </div>
      </div>,
      true,
    );
    const [labelled, iconOnly] = Array.from(
      container.querySelectorAll('[data-testid="contextual-icon"]'),
    ) as [Element, Element];
    expect(getComputedStyle(labelled).display).toBe("none");
    expect(getComputedStyle(iconOnly).display).not.toBe("none");
  });

  it("renders the plain footer div outside the embed", async () => {
    await using _setup = await setup();
    await render(
      <div
        data-chat-composer-footer="true"
        className="flex min-w-0 flex-nowrap items-center justify-between gap-2 px-3 pb-3"
      >
        {controlsChild}
        {actionsChild}
      </div>,
      false,
    );
    const plain = container.innerHTML;

    await render(footer(true), false);

    expect(container.innerHTML).toBe(plain);
  });
});
