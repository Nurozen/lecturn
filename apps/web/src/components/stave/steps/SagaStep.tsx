import { T, useGT } from "gt-react";
import { Checkbox } from "../../ui/checkbox";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import {
  sagaIdOf,
  sagaMemberOptions,
  setSaga,
  type StaveSpaceWizardState,
  type StaveWizardContext,
  toggleAfterMember,
} from "@lecturn/client-runtime/state/stave-space-wizard";

const NONE = "__none__";

/** Optional saga enrolment and the members the new space lands after. */
export function SagaStep(props: {
  readonly state: StaveSpaceWizardState;
  readonly context: StaveWizardContext;
  readonly onChange: (next: StaveSpaceWizardState) => void;
}) {
  const { state, context, onChange } = props;
  const gt = useGT();
  const members = sagaMemberOptions(context.sagas, state.sagaId);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label id="stave-wizard-saga-label">
          {gt("Saga", { $context: "a Stave saga, a group of spaces" })}
        </Label>
        <Select
          value={state.sagaId ?? NONE}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            onChange(setSaga(state, value === NONE ? null : value));
          }}
        >
          <SelectTrigger data-lecturn-hover size="sm" aria-labelledby="stave-wizard-saga-label">
            <SelectValue>
              {state.sagaId ?? gt("None", { $context: "no saga selected" })}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            <SelectItem data-lecturn-hover value={NONE}>
              {gt("None", { $context: "no saga selected" })}
            </SelectItem>
            {context.sagas.map((row) => {
              const id = sagaIdOf(row);
              return (
                <SelectItem data-lecturn-hover key={id} value={id}>
                  {id}
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
        {context.sagas.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No sagas exist yet.</T>
          </p>
        ) : null}
      </div>

      {state.sagaId !== null ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-medium">
            <T>Land after</T>
          </p>
          {members.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>This saga has no members yet.</T>
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {members.map((member) => (
                <Label key={member} variant="checkbox">
                  <Checkbox
                    data-lecturn-hover
                    checked={state.after.includes(member)}
                    onCheckedChange={() => onChange(toggleAfterMember(state, member))}
                  />
                  <span className="font-mono">{member}</span>
                </Label>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            <T>Stave infers stacking bases from --after; the review shows what it will do.</T>
          </p>
        </div>
      ) : null}
    </div>
  );
}
