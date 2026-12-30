import { msg, useMessages } from "gt-react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "./ui/tooltip";
import type { DecisionAttribution } from "@lecturn/contracts";
const labels = {
  "user-directed": msg("User directed", { $context: "who made a saved decision" }),
  "user-accepted": msg("User accepted", { $context: "who made a saved decision" }),
  "agent-chosen": msg("Agent chosen", { $context: "who made a saved decision" }),
} as const;
const descriptions = {
  "user-directed": msg("The user explicitly chose this course of action."),
  "user-accepted": msg("The user explicitly accepted an agent proposal."),
  "agent-chosen": msg("The agent chose this course of action; user acceptance is not established."),
} as const;
export function DecisionAttributionChip({
  attribution,
}: {
  readonly attribution: DecisionAttribution;
}) {
  const m = useMessages();
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span tabIndex={0} />}
        className="inline-flex items-center rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-3xs font-medium text-foreground"
      >
        {m(labels[attribution])}
      </TooltipTrigger>
      <TooltipPopup>{m(descriptions[attribution])}</TooltipPopup>
    </Tooltip>
  );
}
