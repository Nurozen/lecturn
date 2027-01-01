import {
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@lecturn/contracts";
import { CONNECTED_APP_TOOL_OPTIONS } from "@lecturn/client-runtime/state/thread-requests";
import { msg, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";
import { EllipsisIcon, TriangleAlertIcon } from "lucide-react";
import { useEmbedPresentation } from "../../embed/EmbedPresentationContext";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";

interface ComposerPendingApprovalActionsProps {
  presentation?: "composer" | "inline";
  requestId: RuntimeRequestId;
  isResponding: boolean;
  canRespond: boolean;
  disabled?: boolean;
  options?: ReadonlyArray<ProviderApprovalOption> | undefined;
  moreTestId?: string | undefined;
  /** The embed's composer keeps its send arrow while the card asks, so the menu offers the stop. */
  onStopTurn?: (() => void) | undefined;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

const DEFAULT_APPROVAL_OPTIONS = [
  {
    decision: "cancel",
    label: msg("Cancel", { $context: "verb, response to an approval request" }),
  },
  {
    decision: "decline",
    label: msg("Decline", { $context: "verb, response to an approval request" }),
  },
  { decision: "acceptForSession", label: msg("Always allow this session") },
  {
    decision: "accept",
    label: msg("Approve", { $context: "verb, response to an approval request" }),
  },
] satisfies ReadonlyArray<ProviderApprovalOption>;

/** A second click meant for the last request must not answer the one that took its place. */
const NEW_REQUEST_GUARD_MS = 500;

export const ComposerPendingApprovalActions = memo(function ComposerPendingApprovalActions({
  presentation = "composer",
  requestId,
  isResponding,
  canRespond,
  disabled = false,
  options = DEFAULT_APPROVAL_OPTIONS,
  moreTestId,
  onStopTurn,
  onRespondToApproval,
}: ComposerPendingApprovalActionsProps) {
  const gt = useGT();
  const m = useMessages();
  const [shown, setShown] = useState(() => ({ requestId, at: performance.now() }));
  if (shown.requestId !== requestId) setShown(() => ({ requestId, at: performance.now() }));
  const respond = (decision: ProviderApprovalDecision) => {
    if (disabled || isResponding || !canRespond) return;
    if (presentation === "composer" && performance.now() - shown.at < NEW_REQUEST_GUARD_MS) return;
    void onRespondToApproval(requestId, decision);
  };
  // Provider options carry server-authored labels; only the built-in lists are translated.
  const builtInOptions =
    options === DEFAULT_APPROVAL_OPTIONS || options === CONNECTED_APP_TOOL_OPTIONS;
  const optionLabel = (label: string) => (builtInOptions ? m(label) : label);
  const embedded = useEmbedPresentation() !== null;
  const stopTurn = embedded ? onStopTurn : undefined;
  // A host theme's --input can sit within a few levels of its warning-tinted card, so an outline
  // drawn from it vanishes there at any width; the warning outline is Lecturn's own color.
  const outlineVariant = embedded ? "warning-outline" : "outline";
  const primaryOptions = options.filter(
    (option) => option.decision === "decline" || option.decision === "accept",
  );
  const moreOptions = options.filter(
    (option) => option.decision !== "decline" && option.decision !== "accept",
  );

  return (
    <>
      {primaryOptions.map((option) => {
        const buttonProps = {
          disabled: disabled || isResponding || !canRespond,
          "aria-description": option.warning,
          onClick: () => respond(option.decision),
        };
        const content = (
          <>
            {option.warning ? <TriangleAlertIcon className="size-3 shrink-0" /> : null}
            <span className={presentation === "inline" ? "whitespace-normal" : "max-w-40 truncate"}>
              {optionLabel(option.label)}
            </span>
          </>
        );
        const button =
          presentation === "inline" ? (
            <InlineButton
              key={option.decision}
              {...buttonProps}
              tone={option.decision === "accept" ? "default" : "muted"}
            >
              {content}
            </InlineButton>
          ) : (
            <Button
              key={option.decision}
              {...buttonProps}
              // The embed pane is narrow: compact buttons leave the tool's name room to show whole.
              size={embedded ? "micro" : "xs"}
              variant={option.decision === "accept" ? "default" : outlineVariant}
            >
              {content}
            </Button>
          );
        return option.warning ? (
          <Tooltip key={option.decision}>
            <TooltipTrigger render={button} />
            <TooltipPopup side="top">{option.warning}</TooltipPopup>
          </Tooltip>
        ) : (
          button
        );
      })}
      {moreOptions.length > 0 || stopTurn !== undefined ? (
        <Menu>
          <MenuTrigger
            // Stop turn stays reachable when the provider process is gone.
            disabled={disabled || isResponding || (!canRespond && stopTurn === undefined)}
            render={
              presentation === "inline" ? (
                <InlineButton
                  tone="muted"
                  aria-label={gt("More approval options")}
                  data-testid={moreTestId}
                />
              ) : (
                <Button
                  size={embedded ? "icon-micro" : "icon-xs"}
                  variant={outlineVariant}
                  aria-label={gt("More approval options")}
                  data-testid={moreTestId}
                />
              )
            }
          >
            {presentation === "inline" ? (
              gt("More", { $context: "button that opens more approval options" })
            ) : (
              <EllipsisIcon />
            )}
          </MenuTrigger>
          <MenuPopup {...composerFloatingLayerProps} side="top" align="end" width="content">
            {moreOptions.map((option) => {
              const item = (
                <MenuItem
                  key={option.decision}
                  disabled={disabled || isResponding || !canRespond}
                  aria-description={option.warning}
                  onClick={() => respond(option.decision)}
                >
                  {option.warning ? <TriangleAlertIcon className="size-3 text-warning" /> : null}
                  <span className="min-w-0 whitespace-normal wrap-break-word">
                    {optionLabel(option.label)}
                  </span>
                </MenuItem>
              );
              return option.warning ? (
                <Tooltip key={option.decision}>
                  <TooltipTrigger render={item} />
                  <TooltipPopup side="top">{option.warning}</TooltipPopup>
                </Tooltip>
              ) : (
                item
              );
            })}
            {stopTurn !== undefined ? (
              <MenuItem
                disabled={disabled}
                onClick={() => {
                  if (!disabled) stopTurn();
                }}
                variant="ghost"
                className="mb-1 last:mb-0"
              >
                {gt("Stop turn")}
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
});
