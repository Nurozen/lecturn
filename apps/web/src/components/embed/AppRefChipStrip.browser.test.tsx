import { scopeProjectRef } from "@lecturn/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@lecturn/contracts";
import { appReferenceLabelsFromRecords } from "@lecturn/shared/appReferences";
import { describe, expect, it } from "vite-plus/test";
import { act, render as renderUi, type Screen } from "../../../test/render";

import { EmbedPresentationContext } from "../../embed/EmbedPresentationContext";
import { buildMessageContext } from "../../lib/composerContextRecords";
import { AppRefChip } from "./AppRefChip";
import { AppRefChipStrip } from "./AppRefChipStrip";
import {
  appRefLabelsForSend,
  clearSentAppRefChips,
  promptWithAppRefSend,
  readAppRefSend,
  remainingAppRefSend,
  useAppRefChipStore,
} from "./appRefChipStore";
import { __resetAppRefLabelsForTests } from "./appRefLabels";
import { AppReferencesContext } from "./AppReferencesContext";

const TARGET = "env-1:thread-1";
const presentation = {
  projectRef: scopeProjectRef(EnvironmentId.make("env-1"), ProjectId.make("project-1")),
};

let container: HTMLDivElement;

let testScreen: Screen;

async function setup(): Promise<AsyncDisposable> {
  container = document.createElement("div");
  document.body.append(container);
  testScreen = await renderUi(null, { container, router: false });
  return {
    async [Symbol.asyncDispose]() {
      await testScreen[Symbol.asyncDispose]();
      useAppRefChipStore.setState({ chipsByTarget: {} });
      __resetAppRefLabelsForTests();
    },
  };
}

const renderStrip = (embedded = true) =>
  testScreen.rerender(
    embedded ? (
      <EmbedPresentationContext value={presentation}>
        <AppRefChipStrip targetKey={TARGET} />
      </EmbedPresentationContext>
    ) : (
      <AppRefChipStrip targetKey={TARGET} />
    ),
  );
const insert = (ref: string, label = ref) =>
  act(async () => useAppRefChipStore.getState().add(TARGET, { ref, label }));
const chipLabels = () =>
  [...container.querySelectorAll("[data-app-ref]")].map((chip) => chip.textContent);

describe("AppRefChipStrip", () => {
  it("shows inserted mentions once each, and × removes one", async () => {
    await using _setup = await setup();
    await renderStrip();
    expect(container.querySelector('[data-testid="app-ref-chip-strip"]')).toBeNull();

    await insert("rw:c/fins");
    await insert("rw:c/nose");
    await insert("rw:c/fins");
    expect(chipLabels()).toEqual(["rw:c/nose", "rw:c/fins"]);

    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove rw:c/nose"]');
    await act(async () => remove?.click());
    expect(chipLabels()).toEqual(["rw:c/fins"]);
  });

  it("is not part of full Lecturn's composer", async () => {
    await using _setup = await setup();
    await renderStrip(false);
    await insert("rw:c/fins");
    expect(container.querySelector("[data-app-ref]")).toBeNull();
  });

  it("sends the chips with the prompt and takes them off the strip once sent", async () => {
    await using _setup = await setup();
    await renderStrip();
    await insert("rw:c/fins");
    const send = readAppRefSend(TARGET);
    expect(promptWithAppRefSend(send, "Check the fins.")).toBe("rw:c/fins\n\nCheck the fins.");
    // Until the send goes out they stay.
    expect(chipLabels()).toEqual(["rw:c/fins"]);

    await act(async () => clearSentAppRefChips(send));
    expect(chipLabels()).toEqual([]);
    expect(readAppRefSend(TARGET)).toBeNull();
  });

  it("drops a chip taken off while the send waits, and keeps one added meanwhile", async () => {
    await using _setup = await setup();
    await renderStrip();
    await insert("rw:c/fins");
    await insert("rw:c/nose");
    const pressed = readAppRefSend(TARGET);
    await act(async () => useAppRefChipStore.getState().remove(TARGET, "rw:c/nose"));
    await insert("rw:c/tail");

    const send = remainingAppRefSend(pressed);
    expect(promptWithAppRefSend(send, "Hi")).toBe("rw:c/fins\n\nHi");
    await act(async () => clearSentAppRefChips(send));
    expect(chipLabels()).toEqual(["rw:c/tail"]);
  });

  it("stores the labels of the chips a sent message names, and its bubble shows them", async () => {
    await using _setup = await setup();
    await renderStrip();
    await insert("rw:c/fins", "Fins");
    await insert("rw:c/nose", "rw:c/nose");
    await insert("rw:c/tail", "Tail");
    const context = await act(async () => {
      const send = readAppRefSend(TARGET);
      // A chip whose reference the sent text does not name stores nothing.
      const sent = promptWithAppRefSend(send, "Check these.").replace(" rw:c/tail", "");
      const built = buildMessageContext({
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations: [],
        appRefs: appRefLabelsForSend(send, sent),
      });
      clearSentAppRefChips(send);
      return built;
    });
    expect(appReferenceLabelsFromRecords(context?.records ?? [])).toEqual([
      { ref: "rw:c/fins", label: "Fins" },
    ]);

    // Full Lecturn has no host to ask, so the label comes only from what the message stored.
    await testScreen.rerender(
      <AppReferencesContext
        value={{ refPrefixes: ["rw:"], iconUrl: null, activate: null, labelScope: TARGET }}
      >
        <AppRefChip reference="rw:c/fins" />
        <AppRefChip reference="rw:c/nose" />
      </AppReferencesContext>,
    );
    expect(chipLabels()).toEqual(["Fins", "rw:c/nose"]);
  });
});
