import { EnvironmentId, RuntimeRequestId, ThreadId } from "@lecturn/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render as renderUi, type Screen } from "../../../test/render";

import type { PendingUserInput } from "../../session-logic";

vi.mock(import("../ChatMarkdown"), async (importOriginal) => ({
  ...(await importOriginal()),
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { Select, SelectTrigger } from "../ui/select";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-dismiss"),
  createdAt: "2026-10-09T00:00:00.000Z",
  dismissible: true,
  responseCapability: "live",
  questions: [
    {
      id: "approach",
      header: "Approach",
      question: "Which approach should the migration take?",
      options: [
        { label: "Incremental", description: "One module at a time" },
        { label: "Big bang", description: "Everything at once" },
      ],
      multiSelect: false,
    },
  ],
};

const onDismiss = vi.fn();
let container: HTMLDivElement;

let testScreen: Screen;

async function setup(): Promise<AsyncDisposable> {
  onDismiss.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  testScreen = await renderUi(null, { container, router: false });
  await testScreen.rerender(panel());
  return {
    async [Symbol.asyncDispose]() {
      await testScreen[Symbol.asyncDispose]();
    },
  };
}

function panel(responding = false, pendingUserInputs: PendingUserInput[] = [prompt]) {
  return (
    <ComposerPendingUserInputPanel
      pendingUserInputs={pendingUserInputs}
      cwd="/repo"
      threadRef={threadRef}
      disabled={false}
      respondingRequestIds={responding ? [prompt.requestId] : []}
      answers={{}}
      questionIndex={0}
      onToggleOption={() => {}}
      onAdvance={() => {}}
      onDismiss={onDismiss}
    />
  );
}

function dismissControl() {
  return container.querySelector<HTMLElement>("[data-pending-user-input-dismiss]");
}

function toggleControl() {
  return container.querySelector<HTMLButtonElement>("button[data-pending-user-input-toggle]");
}

describe("ComposerPendingUserInputPanel", () => {
  it("offers dismiss only for async questions", async () => {
    await using _setup = await setup();
    expect(dismissControl()).not.toBeNull();
    await testScreen.rerender(panel(false, [{ ...prompt, dismissible: false }]));
    expect(dismissControl()).toBeNull();
  });

  it("removes the panel when no question is pending", async () => {
    await using _setup = await setup();
    await testScreen.rerender(panel(false, []));
    expect(container.childElementCount).toBe(0);
  });

  it.each(["click", "Enter", " "])(
    "blocks %j dismissal while responding and restores it after the response settles",
    async (activation) => {
      await using _setup = await setup();
      // Later than the first half second, in which the card takes no click.
      using _clock = vi.spyOn(performance, "now").mockReturnValue(1e12);
      const activate = async () => {
        const event =
          activation === "click"
            ? new MouseEvent("click", { bubbles: true, cancelable: true })
            : new KeyboardEvent("keydown", { key: activation, bubbles: true, cancelable: true });
        const escaped = vi.fn();
        document.addEventListener(event.type, escaped);
        try {
          await act(async () => dismissControl()!.dispatchEvent(event));
        } finally {
          document.removeEventListener(event.type, escaped);
        }
        expect(event.defaultPrevented).toBe(true);
        expect(escaped).not.toHaveBeenCalled();
      };

      await activate();
      expect(onDismiss).toHaveBeenCalledExactlyOnceWith(prompt.requestId);
      onDismiss.mockClear();

      await testScreen.rerender(panel(true));
      expect(dismissControl()!.getAttribute("aria-disabled")).toBe("true");
      expect(dismissControl()!.tabIndex).toBe(-1);
      await activate();
      await activate();
      expect(onDismiss).not.toHaveBeenCalled();
      expect(toggleControl()!.getAttribute("aria-expanded")).toBe("true");

      await testScreen.rerender(panel());
      expect(dismissControl()!.getAttribute("aria-disabled")).toBe("false");
      expect(dismissControl()!.tabIndex).toBe(0);
      await activate();
      expect(onDismiss).toHaveBeenCalledExactlyOnceWith(prompt.requestId);
    },
  );
});

const shortcutPrompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-shortcuts"),
  createdAt: "2026-10-31T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

it("ignores a click in the first half second of each question it shows", async () => {
  await using _setup = await setup();
  const onToggleOption = vi.fn();
  let now = 10_000;
  using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onDismiss.mockClear();
  const show = (id: string) =>
    testScreen.rerender(
      <ComposerPendingUserInputPanel
        pendingUserInputs={[{ ...prompt, requestId: RuntimeRequestId.make(id) }]}
        cwd="/repo"
        threadRef={threadRef}
        respondingRequestIds={[]}
        answers={{}}
        questionIndex={0}
        onToggleOption={onToggleOption}
        onAdvance={() => {}}
        onDismiss={onDismiss}
      />,
    );
  const click = () =>
    act(async () => {
      dismissControl()!.click();
      container.querySelector<HTMLButtonElement>("button[aria-pressed]")!.click();
    });

  for (const id of ["first", "second"]) {
    await show(id);
    now += 499;
    await click();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(onToggleOption).not.toHaveBeenCalled();
    now += 1;
    await click();
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith(id);
    expect(onToggleOption).toHaveBeenCalledOnce();
    onDismiss.mockClear();
    onToggleOption.mockClear();
  }
});

it.each<{ focus: string; control: ReactNode; toggles: boolean }>([
  { focus: "a page button", control: <button type="button" aria-label="Focused" />, toggles: true },
  {
    focus: "a dialog",
    control: (
      <div role="dialog">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a popup",
    control: (
      <div data-slot="menu-popup">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a menu",
    control: (
      <div role="menu">
        <button type="button" role="menuitem" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a select",
    control: (
      <select aria-label="Focused">
        <option>One</option>
      </select>
    ),
    toggles: false,
  },
  {
    focus: "a closed select menu",
    control: (
      <Select>
        <SelectTrigger aria-label="Focused" />
      </Select>
    ),
    toggles: false,
  },
  {
    focus: "a device screen that takes the key",
    control: (
      <div
        role="application"
        aria-label="Focused"
        tabIndex={0}
        onKeyDown={(event) => event.preventDefault()}
      />
    ),
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus toggles an option: $toggles",
  async ({ control, toggles }) => {
    const onToggleOption = vi.fn();
    await using screen = await renderUi(
      <>
        {control}
        <ComposerPendingUserInputPanel
          pendingUserInputs={[shortcutPrompt]}
          cwd={undefined}
          threadRef={threadRef}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={onToggleOption}
          onAdvance={vi.fn()}
          onDismiss={vi.fn()}
        />
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    screen.getByLabelText("Focused").element().focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
  },
);
