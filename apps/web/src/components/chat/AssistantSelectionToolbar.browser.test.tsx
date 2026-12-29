import { EnvironmentId, MessageId, ThreadId } from "@lecturn/contracts";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import "~/index.css";
import { act, render } from "../../../test/render";

const mocks = vi.hoisted(() => ({ observeSource: vi.fn() }));
vi.mock(import("./AssistantCitationSource"), async (importOriginal) => ({
  ...(await importOriginal()),
  observeAssistantCitationCommentSource: mocks.observeSource,
}));
// The first dictation with no model opens the setup dialog, portaled to the body.
vi.mock("~/speech/useTextFieldSpeech", () => ({
  useTextFieldSpeech: () => {
    const [open, setOpen] = useState(false);
    return {
      setup: { open, setOpen },
      state: { phase: "idle" },
      freezesEditor: false,
      preparing: false,
      blocksSubmission: false,
      submitAfterDictation: () => {},
    };
  },
  TextFieldSpeechControls: ({
    speech,
  }: {
    speech: { setup: { open: boolean; setOpen: (open: boolean) => void } };
  }) => (
    <>
      <button type="button" onClick={() => speech.setup.setOpen(true)}>
        Dictate
      </button>
      {speech.setup.open
        ? createPortal(
            <div role="dialog" aria-label="Set up voice input">
              <button type="button" onClick={() => speech.setup.setOpen(false)}>
                Download
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  ),
}));

import { AssistantCitationSource } from "./AssistantCitationSource";
import { AssistantSelectionToolbar, ThreadNoteSelectionEditor } from "./AssistantSelectionToolbar";

// The mocked source observer is shared, so every test starts by resetting it.
function setup() {
  mocks.observeSource.mockReset().mockReturnValue(() => {});
  const source = document.createElement("p");
  source.textContent = "hello";
  document.body.append(source);
  const range = document.createRange();
  range.selectNodeContents(source);
  const sourceAnchor = { source, range, viewport: document.body } as AssistantCitationSourceAnchor;
  return { sourceAnchor, [Symbol.dispose]: () => source.remove() };
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent === label)!;

const press = async (element: Element) =>
  act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    (element as HTMLElement).click();
  });

it("keeps the save-note editor open through its voice setup dialog", async () => {
  using source = setup();
  const onCancel = vi.fn();
  await using _screen = await render(
    <ThreadNoteSelectionEditor
      selection={{
        citation: {
          version: 1,
          environmentId: EnvironmentId.make("environment"),
          threadId: ThreadId.make("thread"),
          messageId: MessageId.make("source"),
          text: "hello",
          start: 0,
          end: 5,
          prefix: "",
          suffix: "",
        },
        sourceAnchor: source.sourceAnchor,
        role: "assistant",
      }}
      onSave={() => {}}
      onCancel={onCancel}
    />,
  );
  const editor = () => document.querySelector<HTMLElement>('[aria-label="Save thread note"]')!;

  await press(button("Dictate"));
  expect(editor().hidden).toBe(true);
  // Escape belongs to the dialog; it reaches the editor only through the React tree.
  await act(async () => {
    button("Download").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(onCancel).not.toHaveBeenCalled();
  await press(button("Download"));
  expect(onCancel).not.toHaveBeenCalled();
  expect(editor().hidden).toBe(false);

  await press(document.body);
  expect(onCancel).toHaveBeenCalledOnce();
});

function SelectableTimeline() {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const source = { request: null, listRef: { current: null }, viewport };
  return (
    <div ref={setViewport} style={{ padding: 80 }}>
      <AssistantCitationSource {...source} messageId={MessageId.make("stored")} itemKey="stored">
        <p>A stored reply</p>
      </AssistantCitationSource>
      <AssistantCitationSource
        {...source}
        messageId={MessageId.make("sent")}
        itemKey="sent"
        notesSupported={false}
      >
        <p>Text an agent sent</p>
      </AssistantCitationSource>
      <AssistantSelectionToolbar
        viewport={viewport}
        threadRef={THREAD_REF}
        onCite={() => true}
        onSaveNote={() => {}}
      />
    </div>
  );
}

const THREAD_REF = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

it.each([
  ["a note", "A stored reply", 1],
  ["no note", "Text an agent sent", 0],
])("offers Cite and %s for %j", async (_, text, noteButtons) => {
  await using screen = await render(<SelectableTimeline />);
  await userEvent.tripleClick(screen.getByText(text));
  await expect
    .element(page.getByRole("button", { name: "Cite selection in composer" }))
    .toBeVisible();
  expect(page.getByRole("button", { name: "Save selection as a note" }).elements()).toHaveLength(
    noteButtons,
  );
});
