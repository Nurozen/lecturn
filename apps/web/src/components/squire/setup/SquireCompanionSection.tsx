import {
  squireFigureState,
  squireStateLine,
  type SquireSnapshotEntry,
} from "@lecturn/client-runtime/state/squire";
import type { EnvironmentId, SquireCompanion as SquireCompanionChoice } from "@lecturn/contracts";
import { msg, T, useGT, useMessages } from "gt-react";

import { SquireCompanion } from "../SquireCompanion";
import { useSquireIndicator } from "../SquireHeader";
import { EMBLEM_CHOICES, RIG_CHOICES } from "../companion/types";
import { SQUIRE_PALETTE_CHOICES, squireCompanionForRole } from "./squireSetup.logic";
import type { SetupFieldsProps } from "./SquireSetupBasics";
import {
  SetupRow,
  SetupSection,
  SetupSegmented,
  SetupSelect,
  setupOptions,
} from "./SquireSetupLayout";

const PRESENCE = [
  { value: "figure", label: msg("Figure", { $context: "how a Squire is shown, a person" }) },
  { value: "emblem", label: msg("Emblem", { $context: "how a Squire is shown, a badge" }) },
] as const;
const APPEARANCE = setupOptions(RIG_CHOICES.appearance, {
  female: msg("Female", { $context: "a Squire's figure" }),
  male: msg("Male", { $context: "a Squire's figure" }),
});
const HOOD = setupOptions(RIG_CHOICES.hood, {
  down: msg("Down", { $context: "the figure's hood is down" }),
  up: msg("Up", { $context: "the figure's hood is up" }),
});
const EQUIPMENT = setupOptions(RIG_CHOICES.equipment, {
  helmet: msg("Helmet"),
  lance: msg("Lance", { $context: "a knight's weapon" }),
  astrolabe: msg("Astrolabe"),
  grimoire: msg("Grimoire"),
  armillary: msg("Armillary", { $context: "an armillary sphere" }),
  none: msg("None", { $context: "the figure holds nothing" }),
});
const FRAME = setupOptions(EMBLEM_CHOICES.frame, {
  bare: msg("Bare", { $context: "frame of an emblem" }),
  orbit: msg("Orbit", { $context: "frame of an emblem" }),
  seal: msg("Seal", { $context: "frame of an emblem" }),
});
const WEIGHT = setupOptions(EMBLEM_CHOICES.weight, {
  regular: msg("Regular", { $context: "line weight of an emblem" }),
  fine: msg("Fine", { $context: "line weight of an emblem" }),
  bold: msg("Bold", { $context: "line weight of an emblem" }),
});
const GLOW = setupOptions(EMBLEM_CHOICES.glow, {
  soft: msg("Soft", { $context: "glow of an emblem" }),
  bright: msg("Bright", { $context: "glow of an emblem" }),
  none: msg("None", { $context: "glow of an emblem" }),
});
const MOTION = setupOptions(RIG_CHOICES.motion, {
  subtle: msg("Subtle", { $context: "how much a Squire's figure moves" }),
  lively: msg("Lively", { $context: "how much a Squire's figure moves" }),
  still: msg("Still", { $context: "how much a Squire's figure moves" }),
});
const PALETTE = setupOptions(SQUIRE_PALETTE_CHOICES, {
  brass: msg("Brass", { $context: "colour name" }),
  moonstone: msg("Moonstone", { $context: "colour name" }),
  sage: msg("Sage", { $context: "colour name" }),
  rose: msg("Rose", { $context: "colour name" }),
});

/** The companion choice, with a live preview that outranks the view's panel for the one live rig. */
export function SquireCompanionSection(
  props: SetupFieldsProps & {
    readonly isLead: boolean;
    readonly environmentId: EnvironmentId;
    /** Null while creating: a new Squire has no state yet. */
    readonly entry: SquireSnapshotEntry | null;
  },
) {
  const gt = useGT();
  const { draft, update, disabled, isLead, environmentId, entry } = props;
  const companion = draft.companion;
  const set = (patch: Partial<SquireCompanionChoice>) =>
    update({
      companion: squireCompanionForRole({ ...companion, ...patch }, isLead ? "lead" : "squire"),
    });
  const figure = companion.presence === "figure";
  const name = draft.name.trim() || gt("New Squire");
  return (
    <SetupSection title={gt("Companion", { $context: "a Squire's figure or emblem" })}>
      <div className="flex flex-col gap-3">
        {entry === null ? (
          <SquirePreviewFigure
            companion={companion}
            isLead={isLead}
            name={name}
            figureState="idle"
            stateLine={gt("Idle · new Squire")}
          />
        ) : (
          <SquireLivePreview
            environmentId={environmentId}
            entry={entry}
            companion={companion}
            isLead={isLead}
            name={name}
          />
        )}
        <div className="flex flex-col gap-2">
          <SetupRow label={gt("Presence", { $context: "how a Squire is shown, figure or emblem" })}>
            <SetupSegmented
              label={gt("Presence", { $context: "how a Squire is shown, figure or emblem" })}
              value={companion.presence}
              options={PRESENCE}
              disabled={disabled}
              onChange={(presence) => set({ presence })}
            />
          </SetupRow>
          {figure ? (
            <>
              <SetupRow label={gt("Appearance")}>
                <SetupSegmented
                  label={gt("Appearance")}
                  value={companion.appearance}
                  options={APPEARANCE}
                  disabled={disabled}
                  onChange={(appearance) => set({ appearance })}
                />
              </SetupRow>
              <SetupRow label={gt("Hood", { $context: "part of a Squire's look" })}>
                <SetupSegmented
                  label={gt("Hood", { $context: "part of a Squire's look" })}
                  value={companion.hood}
                  options={HOOD}
                  disabled={disabled}
                  onChange={(hood) => set({ hood })}
                />
              </SetupRow>
              <SetupRow label={gt("Equipment")}>
                <SetupSelect
                  label={gt("Equipment")}
                  value={companion.equipment}
                  options={EQUIPMENT}
                  disabled={disabled}
                  onChange={(equipment) => set({ equipment })}
                />
              </SetupRow>
            </>
          ) : (
            <>
              <SetupRow label={gt("Frame", { $context: "part of an emblem's look" })}>
                <SetupSelect
                  label={gt("Frame", { $context: "part of an emblem's look" })}
                  value={companion.frame}
                  options={FRAME}
                  disabled={disabled}
                  onChange={(frame) => set({ frame })}
                />
              </SetupRow>
              <SetupRow label={gt("Weight", { $context: "line weight of an emblem" })}>
                <SetupSelect
                  label={gt("Weight", { $context: "line weight of an emblem" })}
                  value={companion.weight}
                  options={WEIGHT}
                  disabled={disabled}
                  onChange={(weight) => set({ weight })}
                />
              </SetupRow>
              <SetupRow label={gt("Glow", { $context: "part of an emblem's look" })}>
                <SetupSelect
                  label={gt("Glow", { $context: "part of an emblem's look" })}
                  value={companion.glow}
                  options={GLOW}
                  disabled={disabled}
                  onChange={(glow) => set({ glow })}
                />
              </SetupRow>
            </>
          )}
          <SetupRow label={gt("Palette", { $context: "colour palette of a Squire" })}>
            {isLead ? (
              <span className="text-sm text-muted-foreground">
                <T>Gold, the Lead's</T>
              </span>
            ) : (
              <SetupSelect
                label={gt("Palette", { $context: "colour palette of a Squire" })}
                value={companion.palette === "gold" ? "brass" : companion.palette}
                options={PALETTE}
                disabled={disabled}
                onChange={(palette) => set({ palette })}
              />
            )}
          </SetupRow>
          <SetupRow label={gt("Motion")}>
            <SetupSelect
              label={gt("Motion")}
              value={companion.motion}
              options={MOTION}
              disabled={disabled}
              onChange={(motion) => set({ motion })}
            />
          </SetupRow>
        </div>
      </div>
    </SetupSection>
  );
}

/** The draft's look in the Squire's real current state, as its panel would show it now. */
function SquireLivePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: SquireSnapshotEntry;
  readonly companion: SquireCompanionChoice;
  readonly isLead: boolean;
  readonly name: string;
}) {
  const m = useMessages();
  const { entry } = props;
  const indicator = useSquireIndicator(props.environmentId, entry);
  return (
    <SquirePreviewFigure
      companion={props.companion}
      isLead={props.isLead}
      name={props.name}
      figureState={squireFigureState(indicator.state)}
      stateLine={squireStateLine(
        {
          squire: entry.squire,
          indicator,
          openDecisionCount: entry.openDecisionCount,
          heldCount: entry.held.length,
        },
        m,
      )}
    />
  );
}

function SquirePreviewFigure(props: {
  readonly companion: SquireCompanionChoice;
  readonly isLead: boolean;
  readonly name: string;
  readonly figureState: ReturnType<typeof squireFigureState>;
  readonly stateLine: string;
}) {
  const gt = useGT();
  return (
    // On the sheet's own surface, as the view's panel shows it (facing the same way): a figure
    // 240 x 300 on the 1122 x 1402 stage, an emblem 240 square.
    <figure className="flex flex-col items-center gap-1 py-2">
      <SquireCompanion
        companion={props.companion}
        state={props.figureState}
        placement="overlay"
        crest={props.isLead}
        label={gt("{name} preview: {state}", { name: props.name, state: props.stateLine })}
        className="w-60"
        facesContent
      />
      <figcaption className="flex flex-col items-center text-center">
        <span className="text-sm font-medium">{props.name}</span>
        <span className="text-xs text-muted-foreground">{props.stateLine}</span>
      </figcaption>
    </figure>
  );
}
