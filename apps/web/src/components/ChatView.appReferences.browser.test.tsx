import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@lecturn/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import { appReferenceLabelsFromRecords } from "@lecturn/shared/appReferences";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// Imported here so that their first transform stays out of the test's timeout.
import "~/components/AppShell";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { useAppRefChipStore } from "./embed/appRefChipStore";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Holds an image in preparation until the test resolves it.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const stack = new DisposableStack();
  stack.use(
    answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
      Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
    ),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  stack.defer(() => {
    send.mockRestore();
    status.mockRestore();
  });
  return stack;
}

it("sends the host's references with a message that waited for its image", async () => {
  const thread = threadWithHistory("app-refs-held", 1);
  const target = `${ENVIRONMENT_ID}:${thread.id}`;
  using stack = new DisposableStack();
  stack.use(installFakeEnvironment([thread], { acceptCommands: true }));
  stack.defer(() => useAppRefChipStore.setState({ chipsByTarget: {} }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  stack.use(acceptAttachmentUploads());
  const compressed = Promise.withResolvers<void>();
  compression.gate = compressed.promise;
  stack.defer(() => (compression.gate = null));
  const refs = () =>
    (useAppRefChipStore.getState().chipsByTarget[target] ?? []).map((chip) => chip.ref);
  const add = (ref: string, label: string) =>
    act(async () => useAppRefChipStore.getState().add(target, { ref, label }));
  const messages = () =>
    dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? command : []));

  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await add("rw:c/fins", "Fins");
  await add("rw:c/nose", "Nose");
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await userEvent.keyboard("check these{Enter}");
  const waiting = page.getByText("Sending once image is ready");
  await expect.element(waiting).toBeVisible();
  expect(refs()).toEqual(["rw:c/fins", "rw:c/nose"]);

  // A cancelled wait sent nothing, so the references stay for the next send.
  await userEvent.keyboard("{Escape}");
  await expect.element(waiting).not.toBeInTheDocument();
  expect(refs()).toEqual(["rw:c/fins", "rw:c/nose"]);
  expect(messages()).toEqual([]);

  await userEvent.keyboard("{Enter}");
  await expect.element(waiting).toBeVisible();
  // One taken off while waiting is not sent; one the host adds now waits for the next message.
  await act(async () => useAppRefChipStore.getState().remove(target, "rw:c/nose"));
  await add("rw:c/tail", "Tail");
  compressed.resolve();
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  const [message] = messages();
  expect(message).toMatchObject({
    text: "rw:c/fins\n\ncheck these",
    attachments: [{ type: "image", id: "upload-1" }],
  });
  expect(appReferenceLabelsFromRecords(message!.context?.records ?? [])).toEqual([
    { ref: "rw:c/fins", label: "Fins" },
  ]);
  expect(refs()).toEqual(["rw:c/tail"]);
  await expect.element(editor).toHaveTextContent("");
});
