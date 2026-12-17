import { EnvironmentId, MessageId, ThreadId } from "@lecturn/contracts";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";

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

import { ThreadNoteSelectionEditor } from "./AssistantSelectionToolbar";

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
