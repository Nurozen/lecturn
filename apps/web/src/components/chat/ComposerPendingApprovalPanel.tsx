import { msg, useGT, useMessages } from "gt-react";
import type { ConnectedAppToolApprovalInfo } from "@lecturn/contracts";

import {
  askingAgentText,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PINNED_APPROVAL_NOTE,
} from "@lecturn/client-runtime/state/thread-requests";
import { ChevronRightIcon } from "lucide-react";
import { memo } from "react";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { composerFloatingLayerProps } from "./composerEventScope";
import { cn } from "~/lib/utils";
import { useEmbedPresentation } from "../../embed/EmbedPresentationContext";
import { appApprovalReasonLine } from "./composerApprovalState";

const NOT_RESUMABLE_DETAIL = msg(
  "Provider process is gone. Interrupt or restart the run to respond.",
);

interface ComposerPendingApprovalPanelProps {
  approval: PendingApproval;
  pendingCount: number;
  /** Which of the pending ones this is, from 1. */
  position?: number | undefined;
  /** Shows the next one; absent where they are answered in order. */
  onNext?: (() => void) | undefined;
  className?: string;
}

function ApprovalPosition({
  position,
  pendingCount,
  onNext,
}: Required<Pick<ComposerPendingApprovalPanelProps, "position" | "pendingCount" | "onNext">>) {
  const gt = useGT();
  if (pendingCount <= 1) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums">
      {position ?? 1}/{pendingCount}
      {onNext === undefined ? null : (
        <InlineButton
          tone="muted"
          touchTarget="padded"
          className="pointer-coarse:-my-3.5"
          aria-label={gt("Next request")}
          onClick={onNext}
        >
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </InlineButton>
      )}
    </span>
  );
}

export const ComposerPendingApprovalPanel = memo(function ComposerPendingApprovalPanel({
  approval,
  pendingCount,
  position,
  onNext,
  className,
}: ComposerPendingApprovalPanelProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  if (approval.connectedAppTool) {
    return (
      <ConnectedAppToolApproval
        approval={approval}
        tool={approval.connectedAppTool}
        pendingCount={pendingCount}
        position={position}
        onNext={onNext}
        className={className}
      />
    );
  }
  const Detail = approval.requestKind === "mcp-elicitation" ? "span" : "code";
  const fallbackLabel =
    approval.requestKind === "mcp-elicitation"
      ? gt("App access approval")
      : approval.requestKind === "command"
        ? gt("Command approval")
        : approval.requestKind === "file-read"
          ? gt("File read approval")
          : approval.requestKind === "permission"
            ? gt("App permission approval")
            : gt("File change approval");
  const detailAriaLabel =
    approval.requestKind === "mcp-elicitation"
      ? gt("App access request")
      : approval.requestKind === "command"
        ? gt("Command", { $context: "noun, shell command awaiting approval" })
        : approval.requestKind === "file-read"
          ? gt("File to read")
          : approval.requestKind === "permission"
            ? gt("Permission request")
            : gt("File change");

  return (
    <span
      aria-label={fallbackLabel}
      className={cn("flex min-w-0 flex-1 flex-col items-start gap-1", className)}
      role="group"
    >
      <span className="flex w-full min-w-0 items-center gap-2 text-2xs text-muted-foreground">
        <span className="shrink-0 font-medium text-warning">{fallbackLabel}</span>
        {approval.appName ? <span className="min-w-0 truncate">{approval.appName}</span> : null}
        {approval.fullAccessOverride ? (
          <Popover>
            <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
              {resolveMessage(FULL_ACCESS_OVERRIDE_QUESTION)}
            </PopoverTrigger>
            <PopoverPopup
              {...composerFloatingLayerProps}
              aria-label={resolveMessage(FULL_ACCESS_OVERRIDE_QUESTION)}
              tooltipStyle
              side="top"
              className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
            >
              {fullAccessOverrideExplanation(approval.fullAccessOverride, resolveMessage)}
            </PopoverPopup>
          </Popover>
        ) : null}
        <ApprovalPosition position={position} pendingCount={pendingCount} onNext={onNext} />
      </span>
      {approval.background ? (
        <span className="w-full min-w-0 text-2xs text-muted-foreground wrap-anywhere">
          {askingAgentText(approval.background, resolveMessage)}
        </span>
      ) : null}
      <Detail
        aria-label={detailAriaLabel}
        className={cn(
          "block w-full min-w-0 overflow-auto text-xs text-foreground [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 [&::-webkit-scrollbar]:h-1.5",
          approval.requestKind === "mcp-elicitation"
            ? "max-h-20 whitespace-pre-wrap font-sans wrap-break-word"
            : "max-h-40 whitespace-pre-wrap font-mono wrap-anywhere",
          // Low, as it can stay open for hours; the cut line shows that there is more.
          approval.background && "max-h-22",
        )}
        data-approval-detail="complete"
        tabIndex={0}
      >
        {approval.responseCapability === "not_resumable"
          ? resolveMessage(NOT_RESUMABLE_DETAIL)
          : approval.detail || fallbackLabel}
      </Detail>
      {approval.reason ? (
        <span className="w-full min-w-0 text-2xs text-muted-foreground wrap-break-word">
          {approval.reason}
        </span>
      ) : null}
      {approval.background ? (
        <span className="w-full min-w-0 text-2xs text-muted-foreground">
          {resolveMessage(PINNED_APPROVAL_NOTE)}
        </span>
      ) : null}
    </span>
  );
});

/**
 * Actions sit beside the tool while its whole name fits, else wrap below the reason. The
 * reason is app-written prose: it wraps before truncating and takes no width, so it never
 * pushes the actions down. The embed keeps actions on the title row (embedComposer.css).
 */
function ConnectedAppToolApproval({
  approval,
  tool,
  pendingCount,
  position,
  onNext,
  className,
}: {
  approval: PendingApproval;
  tool: ConnectedAppToolApprovalInfo;
  pendingCount: number;
  position: number | undefined;
  onNext: (() => void) | undefined;
  className: string | undefined;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const label = gt("Approve {tool}", { tool: tool.toolTitle?.trim() || tool.toolName });
  const reason = appApprovalReasonLine(approval);
  const notResumable = approval.responseCapability === "not_resumable";
  const embedded = useEmbedPresentation() !== null;
  return (
    <span
      aria-label={label}
      className={cn("flex min-w-0 grow flex-col gap-0.5", embedded && "basis-0", className)}
      data-app-tool-approval="true"
      role="group"
    >
      <span className="flex min-w-0 items-center gap-2 text-xs">
        <span
          className={cn(
            "min-w-0 font-medium text-warning",
            embedded ? "truncate" : "wrap-anywhere",
          )}
          data-testid="app-approval-title"
        >
          {label}
        </span>
        <ApprovalPosition position={position} pendingCount={pendingCount} onNext={onNext} />
      </span>
      {notResumable ? (
        <span
          className="block w-0 min-w-full truncate text-2xs text-muted-foreground"
          data-app-approval-detail
        >
          {resolveMessage(NOT_RESUMABLE_DETAIL)}
        </span>
      ) : reason ? (
        <span
          aria-label={gt("Reason")}
          className="w-0 min-w-full font-sans text-xs wrap-break-word text-muted-foreground line-clamp-2"
          data-app-approval-detail
          data-testid="app-approval-reason"
        >
          {reason}
        </span>
      ) : null}
    </span>
  );
}
