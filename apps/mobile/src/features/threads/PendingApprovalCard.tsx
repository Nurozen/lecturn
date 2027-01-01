import { Button } from "../../components/ui/Button";
import type {
  ProviderApprovalDecision,
  ProviderApprovalOption,
  RuntimeRequestId,
} from "@lecturn/contracts";
import {
  askingAgentText,
  CONNECTED_APP_TOOL_OPTIONS,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  NEW_REQUEST_GUARD_MS,
  PINNED_APPROVAL_NOTE,
} from "@lecturn/client-runtime/state/thread-requests";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { GlassCard } from "../../components/GlassCard";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import type { PendingApproval } from "../../lib/threadActivity";
import { pendingApprovalCardText } from "./pendingApprovalCardText";

export interface PendingApprovalCardProps {
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  readonly respondingApprovalId: RuntimeRequestId | null;
  readonly onRespond: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
  readonly position?: number;
  readonly count?: number;
  readonly onNext?: (() => void) | undefined;
  /** Folds a pinned approval to one line; absent for one that holds the turn. */
  readonly onFold?: (() => void) | undefined;
}

/** Folds as the keyboard opens, since both would leave no chat in view; only a tap unfolds. */
export function useApprovalFold(keyboardVisible: boolean) {
  const [folded, setFolded] = useState(false);
  const [keyboardWasVisible, setKeyboardWasVisible] = useState(keyboardVisible);
  if (keyboardWasVisible !== keyboardVisible) {
    setKeyboardWasVisible(keyboardVisible);
    if (keyboardVisible) setFolded(true);
  }
  return [folded, setFolded] as const;
}

/** A pinned approval on one line, which leaves the chat readable. It cannot be answered here. */
export function FoldedApprovalCard(props: {
  readonly approval: PendingApproval;
  readonly count: number;
  readonly onUnfold: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { title, detail } = pendingApprovalCardText(props.approval, m);
  const asker = props.approval.background?.agentName ?? title;
  return (
    <GlassCard tone="accent" radius={24} opaque>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={gt("Show request")}
        onPress={props.onUnfold}
        className="min-h-11 flex-row items-center gap-2 px-4 active:opacity-70"
      >
        <SymbolView name="exclamationmark.shield" size={15} tintColorClassName="accent-primary" />
        <Text className="max-w-[45%] font-lecturn-bold text-xs text-foreground" numberOfLines={1}>
          {asker}
        </Text>
        <Text className="flex-1 font-sans text-xs text-foreground-muted" numberOfLines={1}>
          {detail}
        </Text>
        {props.count > 1 ? (
          <Text className="font-sans text-xs text-foreground-muted">{props.count}</Text>
        ) : null}
        <SymbolView name="chevron.up" size={12} tintColorClassName="accent-icon-subtle" />
      </Pressable>
    </GlassCard>
  );
}

export function PendingApprovalCard(props: PendingApprovalCardProps) {
  const gt = useGT();
  const m = useMessages();
  const { requestId, background } = props.approval;
  const [shown, setShown] = useState(() => ({ requestId, at: performance.now() }));
  if (shown.requestId !== requestId) setShown(() => ({ requestId, at: performance.now() }));
  const canRespond = props.approval.responseCapability === "live";
  const disabled = !canRespond || props.respondingApprovalId === props.approval.requestId;
  const { eyebrow, title, detail, detailMaxLines } = pendingApprovalCardText(props.approval, m);
  const [explanationOpen, setExplanationOpen] = useState(false);
  return (
    <GlassCard tone="accent" radius={24} className="gap-2.5 p-4" opaque>
      <View className="flex-row items-center gap-3">
        <Text className="flex-1 font-lecturn-medium text-xs text-primary">{eyebrow}</Text>
        {props.count !== undefined && props.count > 1 ? (
          <Text className="font-sans text-xs text-foreground-muted">
            {`${props.position ?? 1}/${props.count}`}
          </Text>
        ) : null}
        {props.onNext ? (
          <ControlPill
            accessibilityLabel={gt("Next request")}
            icon="chevron.right"
            className="h-9 w-9"
            onPress={props.onNext}
          />
        ) : null}
        {props.onFold ? (
          <ControlPill
            accessibilityLabel={gt("Hide request")}
            icon="chevron.down"
            className="h-9 w-9"
            onPress={props.onFold}
          />
        ) : null}
      </View>
      <Text className="font-lecturn-bold text-lg text-foreground">{title}</Text>
      {background ? (
        <Text className="font-sans text-xs leading-normal text-foreground-muted">
          {askingAgentText(background, m)}
        </Text>
      ) : null}
      {detail ? (
        <Text
          className="font-sans text-sm leading-normal text-foreground-secondary"
          numberOfLines={detailMaxLines}
        >
          {detail}
        </Text>
      ) : null}
      {props.approval.reason ? (
        <Text className="font-sans text-xs leading-normal text-warning-foreground">
          {props.approval.reason}
        </Text>
      ) : null}
      {props.approval.fullAccessOverride ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: explanationOpen }}
          onPress={() => setExplanationOpen((open) => !open)}
        >
          <Text className="font-lecturn-bold text-xs text-foreground-secondary underline">
            {m(FULL_ACCESS_OVERRIDE_QUESTION)}
          </Text>
          {explanationOpen ? (
            <Text className="mt-1 font-sans text-xs leading-normal text-foreground-muted">
              {fullAccessOverrideExplanation(props.approval.fullAccessOverride, m)}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
      {!canRespond ? (
        <Text className="font-sans text-sm leading-5 text-foreground-muted">
          <T>
            The provider process for this request is no longer available. Interrupt or restart the
            run to continue.
          </T>
        </Text>
      ) : null}
      <PendingApprovalOptions
        options={props.approval.options}
        disabled={disabled || !props.canOperateThread}
        onRespond={(decision) => {
          if (performance.now() - shown.at < NEW_REQUEST_GUARD_MS) return;
          void props.onRespond(requestId, decision);
        }}
      />
      {props.onFold ? (
        <Text className="font-sans text-xs text-foreground-muted">{m(PINNED_APPROVAL_NOTE)}</Text>
      ) : null}
      {!props.canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>This connection cannot respond to approvals.</T>
        </Text>
      ) : null}
    </GlassCard>
  );
}

// Lecturn: prop-driven so a Squire question card answers with exactly the thread's options.
export function PendingApprovalOptions(props: {
  readonly options: ReadonlyArray<ProviderApprovalOption> | undefined;
  readonly disabled: boolean;
  readonly onRespond: (decision: ProviderApprovalDecision) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  // Only our own table holds marked text; a provider's labels show as it sent them.
  const marked = props.options === CONNECTED_APP_TOOL_OPTIONS;
  const options: ReadonlyArray<ProviderApprovalOption> = props.options ?? [
    { decision: "accept", label: gt("Allow once") },
    { decision: "acceptForSession", label: gt("Allow session") },
    {
      decision: "decline",
      label: gt("Decline", { $context: "verb, rejects the approval request" }),
    },
  ];
  const warning = options.find((option) => option.warning)?.warning;
  return (
    <>
      {warning ? (
        <Text className="font-sans text-xs leading-normal text-warning-foreground">{warning}</Text>
      ) : null}
      <View className="gap-2">
        {options.map((option) => (
          <Button
            key={option.decision}
            label={marked ? m(option.label) : option.label}
            tone={
              option.decision === "accept"
                ? "primary"
                : option.decision === "decline"
                  ? "danger"
                  : "secondary"
            }
            disabled={props.disabled}
            onPress={() => props.onRespond(option.decision)}
            fullWidth
          />
        ))}
      </View>
    </>
  );
}
