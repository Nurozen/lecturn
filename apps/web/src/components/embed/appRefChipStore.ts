import { promptWithAppReferences, type AppReferenceLabel } from "@lecturn/shared/appReferences";
import { create } from "zustand";

import type { EmbedMention } from "../../embed/hostCommands";
import { useAppRefLabelStore } from "./appRefLabels";

export type AppRefChipEntry = EmbedMention;

// A host inserting on every selection change must not grow the strip without bound.
const MAX_CHIPS_PER_TARGET = 16;
const EMPTY_CHIPS: ReadonlyArray<AppRefChipEntry> = [];

interface AppRefChipState {
  /** Keyed by composer draft target, so each thread keeps its own chips. */
  readonly chipsByTarget: Readonly<Record<string, ReadonlyArray<AppRefChipEntry>>>;
  readonly add: (targetKey: string, chip: AppRefChipEntry) => void;
  readonly remove: (targetKey: string, ref: string) => void;
  readonly clear: (targetKey: string) => void;
}

const withChips = (
  state: AppRefChipState,
  targetKey: string,
  chips: ReadonlyArray<AppRefChipEntry>,
): Pick<AppRefChipState, "chipsByTarget"> => {
  const { [targetKey]: _previous, ...rest } = state.chipsByTarget;
  return { chipsByTarget: chips.length === 0 ? rest : { ...rest, [targetKey]: chips } };
};

export const useAppRefChipStore = create<AppRefChipState>()((set) => ({
  chipsByTarget: {},
  add: (targetKey, chip) =>
    set((state) => {
      const others = (state.chipsByTarget[targetKey] ?? EMPTY_CHIPS).filter(
        (existing) => existing.ref !== chip.ref,
      );
      return withChips(state, targetKey, [...others, chip].slice(-MAX_CHIPS_PER_TARGET));
    }),
  remove: (targetKey, ref) =>
    set((state) =>
      withChips(
        state,
        targetKey,
        (state.chipsByTarget[targetKey] ?? EMPTY_CHIPS).filter((chip) => chip.ref !== ref),
      ),
    ),
  clear: (targetKey) => set((state) => withChips(state, targetKey, EMPTY_CHIPS)),
}));

export function useAppRefChips(targetKey: string): ReadonlyArray<AppRefChipEntry> {
  return useAppRefChipStore((state) => state.chipsByTarget[targetKey] ?? EMPTY_CHIPS);
}

/** The chips a send takes with it: the ones attached when the user pressed send. */
export interface AppRefSend {
  readonly targetKey: string;
  readonly chips: ReadonlyArray<AppRefChipEntry>;
}

const attachedChips = (targetKey: string) =>
  useAppRefChipStore.getState().chipsByTarget[targetKey] ?? EMPTY_CHIPS;

/**
 * Reads the target's chips for a send. They stay in the strip until `clearSentAppRefChips`, so a
 * send that waits, is cancelled or is refused leaves them for the next one.
 */
export function readAppRefSend(targetKey: string): AppRefSend | null {
  const chips = attachedChips(targetKey);
  return chips.length === 0 ? null : { targetKey, chips };
}

/** After a wait: without the chips taken off meanwhile. One added since is for the next message. */
export function remainingAppRefSend(send: AppRefSend | null): AppRefSend | null {
  if (send === null) return null;
  const attached = new Set(attachedChips(send.targetKey).map((chip) => chip.ref));
  return { ...send, chips: send.chips.filter((chip) => attached.has(chip.ref)) };
}

/** The draft's text with the chips folded in, as the agent and the timeline read references. */
export function promptWithAppRefSend(send: AppRefSend | null, prompt: string): string {
  return send === null
    ? prompt
    : promptWithAppReferences(
        prompt,
        send.chips.map((chip) => chip.ref),
      );
}

/** Takes the sent chips off the strip. Call it where the send takes the draft. */
export function clearSentAppRefChips(send: AppRefSend | null): void {
  if (send === null) return;
  const { remove } = useAppRefChipStore.getState();
  for (const chip of send.chips) remove(send.targetKey, chip.ref);
}

/**
 * The labels of the chips a sent message names, to store on it so its bubble shows them. This
 * tab's thread shows them at once, ahead of the server's copy of the message.
 */
export function appRefLabelsForSend(
  send: AppRefSend | null,
  text: string,
): ReadonlyArray<AppReferenceLabel> {
  if (send === null) return EMPTY_CHIPS;
  const words = new Set(text.split(/\s+/u));
  const labels = send.chips.flatMap(({ ref, label }) => {
    const name = label.trim();
    return name.length > 0 && name !== ref && words.has(ref) ? [{ ref, label: name }] : [];
  });
  if (labels.length > 0) useAppRefLabelStore.getState().remember(send.targetKey, labels);
  return labels;
}
