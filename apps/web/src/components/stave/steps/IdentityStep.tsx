import { msg, T, useGT, useMessages } from "gt-react";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Textarea } from "../../ui/textarea";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import {
  STAVE_SPACE_KIND_CHIPS,
  type StaveSpaceKindChip,
  type StaveSpaceWizardState,
  type StaveWizardContext,
  updateWizardState,
  validateSpaceId,
  validateSpaceKind,
} from "@lecturn/client-runtime/state/stave-space-wizard";

const KIND_CHIP_LABELS: Record<StaveSpaceKindChip, string> = {
  ticket: msg("Ticket", { $context: "kind of Stave space" }),
  spike: msg("Spike", { $context: "kind of Stave space, an exploratory piece of work" }),
  audit: msg("Audit", { $context: "kind of Stave space" }),
  custom: msg("Custom", { $context: "kind of Stave space" }),
};

function isKindChip(value: unknown): value is StaveSpaceKindChip {
  return STAVE_SPACE_KIND_CHIPS.some((chip) => chip === value);
}

/** Id, title, kind and spec of the new space. */
export function IdentityStep(props: {
  readonly state: StaveSpaceWizardState;
  readonly context: StaveWizardContext;
  readonly onChange: (next: StaveSpaceWizardState) => void;
}) {
  const { state, context, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const id = validateSpaceId(state.spaceId, context.spaces, m);
  const kind = validateSpaceKind(state, m);
  const idMessage = state.spaceId.length > 0 && !id.ok ? id.message : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="stave-wizard-space-id">
          <T>Space id</T>
        </Label>
        <Input
          id="stave-wizard-space-id"
          autoFocus
          size="sm"
          value={state.spaceId}
          placeholder="my-ticket-123"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={idMessage === undefined ? undefined : true}
          onChange={(event) => onChange(updateWizardState(state, { spaceId: event.target.value }))}
        />
        {idMessage !== undefined ? (
          <p className="text-xs text-destructive-foreground">{idMessage}</p>
        ) : id.warning !== undefined ? (
          <p className="text-xs text-muted-foreground">{id.warning}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="stave-wizard-space-title">
          {gt("Title", { $context: "field label, the title of the space or saga" })}
        </Label>
        <Input
          id="stave-wizard-space-title"
          size="sm"
          value={state.title}
          placeholder={
            state.spaceId.trim().length > 0 ? state.spaceId.trim() : gt("defaults to id")
          }
          onChange={(event) => onChange(updateWizardState(state, { title: event.target.value }))}
        />
        <p className="text-xs text-muted-foreground">
          <T>Project title in Lecturn; defaults to id.</T>
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label id="stave-wizard-kind-label">
          {gt("Kind", { $context: "field label, the kind of space" })}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-labelledby="stave-wizard-kind-label"
            size="sm-label"
            variant="outline"
            value={[state.kindChip]}
            onValueChange={(value) => {
              const next = value[0];
              if (isKindChip(next)) onChange(updateWizardState(state, { kindChip: next }));
            }}
          >
            {STAVE_SPACE_KIND_CHIPS.map((chip) => (
              <Toggle data-lecturn-hover key={chip} value={chip}>
                <span>{m(KIND_CHIP_LABELS[chip])}</span>
              </Toggle>
            ))}
          </ToggleGroup>
          {state.kindChip === "custom" ? (
            <Input
              size="sm"
              className="w-40"
              value={state.customKind}
              placeholder={gt("custom kind")}
              spellCheck={false}
              aria-label={gt("Custom kind")}
              aria-invalid={kind.ok ? undefined : true}
              onChange={(event) =>
                onChange(updateWizardState(state, { customKind: event.target.value }))
              }
            />
          ) : null}
        </div>
        {!kind.ok && state.customKind.length > 0 ? (
          <p className="text-xs text-destructive-foreground">{kind.message}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="stave-wizard-spec-text">
          {gt("Spec", { $context: "field label, a specification document" })}
        </Label>
        <Textarea
          id="stave-wizard-spec-text"
          size="sm"
          rows={5}
          value={state.specText}
          placeholder={gt("Paste the ticket, brief or design note the space is for.")}
          onChange={(event) => onChange(updateWizardState(state, { specText: event.target.value }))}
        />
        <Label htmlFor="stave-wizard-spec-path" tone="muted" className="mt-1">
          <T>or a spec path on the server</T>
        </Label>
        <Input
          id="stave-wizard-spec-path"
          size="sm"
          value={state.specPath}
          placeholder="/absolute/path/to/spec.md"
          spellCheck={false}
          font="mono"
          onChange={(event) => onChange(updateWizardState(state, { specPath: event.target.value }))}
        />
      </div>
    </div>
  );
}
