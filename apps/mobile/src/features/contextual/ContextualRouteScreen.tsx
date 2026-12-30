import { contextualPreparationOutcome } from "@lecturn/client-runtime/state/contextual";
import { T, msg, useGT, useMessages } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { deliveredGroups } from "./contextualDisclosure";
import { DECISION_ATTRIBUTION_LABELS, EVIDENCE_AVAILABILITY_LABELS } from "./contextualLabels";
import { ContextualHostSettings } from "./ContextualHostSettings";
import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  MessageId,
  type ContextualConflict,
  type ContextualConflictResolution,
  type ContextualDeliveryReceipt,
  type ContextualDisclosure,
  type ContextualEvidence,
  type ContextualPreparation,
  type ContextualReason,
} from "@lecturn/contracts";
import { useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { NativeHeaderPage } from "../../components/ui/NativeHeaderPage";
import { contextualEnvironment as contextual } from "../../state/contextual";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomHex } from "../../lib/uuid";
import { ContextualButton as Button, ContextualThreadControl } from "./ContextualControls";
import { useOpenThreadOverPage } from "../layout/workspace/useOpenThreadOverPage";

export type ContextualRouteParams = {
  environmentId: string;
  threadId?: string;
  messageId?: string;
};
export function ContextualRouteScreen({ route }: StaticScreenProps<ContextualRouteParams>) {
  return (
    <ContextualScreen
      key={`${route.params.environmentId}:${route.params.threadId ?? "sources"}:${route.params.messageId ?? "all"}`}
      {...route.params}
    />
  );
}
function ContextualScreen(params: ContextualRouteParams) {
  const gt = useGT();
  const environmentId = EnvironmentId.make(params.environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supported = config?.environment.capabilities.contextual === true;
  return (
    <NativeHeaderPage title={gt("Contextual")}>
      <ScrollView
        className="flex-1 bg-screen"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 16, gap: 16 }}
      >
        <Text accessibilityRole="header" className="text-2xl font-lecturn-bold text-foreground">
          <T>Contextual</T>
        </Text>
        {!supported ? (
          <Text className="text-foreground-muted">
            <T>
              This host does not support Contextual. Update Lecturn on the host to use this feature.
            </T>
          </Text>
        ) : (
          <>
            {params.threadId ? (
              <ContextualThreadPanel
                environmentId={environmentId}
                threadId={ThreadId.make(params.threadId)}
                {...(params.messageId ? { messageId: MessageId.make(params.messageId) } : {})}
              />
            ) : null}
            <ContextualHostSettings environmentId={environmentId} />
          </>
        )}
      </ScrollView>
    </NativeHeaderPage>
  );
}

const ACCEPTANCE_LABELS: Readonly<Record<ContextualDeliveryReceipt["acceptance"], string>> = {
  accepted: msg("accepted", { $context: "context delivery to the agent" }),
  rejected: msg("rejected", { $context: "context delivery to the agent" }),
  unknown: msg("unknown", { $context: "context delivery to the agent" }),
};
const RETENTION_LABELS: Readonly<Record<ContextualDisclosure["retention"], string>> = {
  available: msg("available", { $context: "supplied context, still stored" }),
  forgotten: msg("forgotten", { $context: "supplied context, no longer stored" }),
  expired: msg("expired", { $context: "supplied context, no longer stored" }),
  "source-deleted": msg("source-deleted", { $context: "supplied context, no longer stored" }),
};
const REASON_LABELS: Readonly<Record<ContextualReason, string>> = {
  constraint: msg("Constraint", { $context: "why context was supplied" }),
  decision: msg("Decision", { $context: "why context was supplied" }),
  explanation: msg("Explanation", { $context: "why context was supplied" }),
  conflict: msg("Conflicting information"),
};
const CONFLICT_STATE_LABELS: Readonly<Record<ContextualConflict["state"], string>> = {
  possible: msg("possible", { $context: "state of conflicting guidance" }),
  "awaiting-review": msg("awaiting-review", { $context: "state of conflicting guidance" }),
  resolved: msg("resolved", { $context: "state of conflicting guidance" }),
  invalidated: msg("invalidated", { $context: "state of conflicting guidance" }),
};

function preparationLabel(preparation: ContextualPreparation, resolve: MessageResolver): string {
  const outcome = contextualPreparationOutcome(preparation, resolve);
  if (outcome !== null) return outcome;
  switch (preparation.state) {
    case "requested":
      return resolve(msg("Contextual: requested"));
    case "retrieving":
      return resolve(msg("Contextual: retrieving"));
    case "evaluating":
      return resolve(msg("Contextual: evaluating"));
    case "checking-conflicts":
      return resolve(msg("Contextual: checking conflicts"));
    case "awaiting-conflict-review":
      return resolve(msg("Contextual: awaiting conflict review"));
    case "prepared":
      return resolve(msg("Contextual: prepared"));
    case "dispatching":
      return resolve(msg("Contextual: dispatching"));
    case "delivered":
      return resolve(msg("Contextual: delivered"));
    default:
      return resolve(msg("Contextual"));
  }
}

export function ContextualThreadPanel({
  environmentId,
  threadId,
  messageId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  messageId?: MessageId;
}) {
  const gt = useGT();
  const m = useMessages();
  const access = useEnvironmentQuery(environmentSession.sessionStateAtom(environmentId));
  const canOperate = access.data?.scopes?.includes(AuthOrchestrationOperateScope) === true;
  const administer = access.data?.scopes?.includes(AuthAccessWriteScope) === true;
  const [sourceCursor, setSourceCursor] = useState<string | undefined>();
  const sources = useEnvironmentQuery(
    administer
      ? contextual.sources({
          environmentId,
          input: { limit: 50, ...(sourceCursor ? { cursor: sourceCursor } : {}) },
        })
      : null,
  );
  const status = useEnvironmentQuery(contextual.status({ environmentId, input: { threadId } }));
  const [cursor, setCursor] = useState<string | undefined>();
  const [conflictCursor, setConflictCursor] = useState<string | undefined>();
  const disclosures = useEnvironmentQuery(
    contextual.disclosures({
      environmentId,
      input: {
        threadId,
        ...(messageId ? { messageId } : {}),
        limit: 20,
        ...(cursor ? { cursor } : {}),
      },
    }),
  );
  const conflicts = useEnvironmentQuery(
    contextual.conflicts({
      environmentId,
      input: { threadId, limit: 20, ...(conflictCursor ? { cursor: conflictCursor } : {}) },
    }),
  );
  const refresh = useAtomCommand(contextual.refresh);
  const preparationAction = useAtomCommand(contextual.preparationAction);
  const projectUpdate = useAtomCommand(contextual.updateProjectSettings);
  const threadUpdate = useAtomCommand(contextual.updateThreadSettings);
  const exclude = useAtomCommand(contextual.exclude);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<{ _tag: string }>) => {
    setBusy(true);
    setError(null);
    await (async () => {
      if ((await work())._tag !== "Success")
        setError(gt("The state changed or the request failed. Refresh and try again."));
    })().finally(() => {
      setBusy(false);
    });
  };
  const data = status.data;
  const preparation = data?.preparation;
  return (
    <View className="gap-3">
      <ContextualThreadControl environmentId={environmentId} threadId={threadId} />
      {status.error ? <Text className="text-danger-foreground">{status.error}</Text> : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <Button
        label={gt("Reload status and evidence")}
        onPress={() => {
          status.refresh();
          conflicts.refresh();
          disclosures.refresh();
        }}
      />
      {data && canOperate ? (
        <>
          <Button
            label={gt("Refresh context for next message")}
            disabled={busy}
            onPress={() =>
              void run(() =>
                refresh({
                  environmentId,
                  input: {
                    threadId,
                    actionId: randomHex(16),
                    expectedRevision: data.thread.revision,
                  },
                }),
              )
            }
          />
          <Button
            label={
              data.project.defaultEnabled
                ? gt("Turn off for new project threads")
                : gt("Turn on for new project threads")
            }
            disabled={busy}
            onPress={() =>
              void run(() =>
                projectUpdate({
                  environmentId,
                  input: {
                    ...data.project,
                    expectedRevision: data.project.revision,
                    defaultEnabled: !data.project.defaultEnabled,
                  },
                }),
              )
            }
          />
          <Text className="font-lecturn-bold text-foreground">
            <T>Sources permitted for this project</T>
          </Text>
          {[
            {
              id: `decisions:${data.project.projectId}`,
              label: gt("Saved Decisions from this project"),
            },
            ...(sources.data?.sources.filter((source) =>
              sources.data!.policy.allowedSourceIds.includes(source.id),
            ) ?? []),
          ].map((source) => (
            <Button
              key={source.id}
              label={
                data.project.sourceIds.includes(source.id)
                  ? gt("Remove: {source}", { source: source.label })
                  : gt("Permit: {source}", { source: source.label })
              }
              disabled={busy}
              onPress={() =>
                void run(() =>
                  projectUpdate({
                    environmentId,
                    input: {
                      projectId: data.project.projectId,
                      expectedRevision: data.project.revision,
                      defaultEnabled: data.project.defaultEnabled,
                      sourceIds: data.project.sourceIds.includes(source.id)
                        ? data.project.sourceIds.filter((id) => id !== source.id)
                        : [...data.project.sourceIds, source.id],
                    },
                  }),
                )
              }
            />
          ))}
          {sources.data?.nextCursor ? (
            <Button
              label={gt("More project source choices")}
              onPress={() => setSourceCursor(sources.data!.nextCursor!)}
            />
          ) : null}
          {sourceCursor ? (
            <Button
              label={gt("First project source choices")}
              onPress={() => setSourceCursor(undefined)}
            />
          ) : null}
          {!administer ? (
            <Text className="text-foreground-muted">
              <T>The host administrator can permit additional Slack sources for this project.</T>
            </Text>
          ) : null}
          <Text className="font-lecturn-bold text-foreground">
            <T>Sources for this thread</T>
          </Text>
          <Text className="text-foreground-muted">
            <T>Choose the permitted sources to use. No selection means no context is supplied.</T>
          </Text>
          {data.permittedSources?.map((source) => (
            <Button
              key={source.id}
              label={
                data.thread.sourceIds.includes(source.id)
                  ? gt("Selected: {source} · {host}", {
                      source: source.label,
                      host: source.hostName,
                    })
                  : gt("Select: {source} · {host}", { source: source.label, host: source.hostName })
              }
              disabled={busy}
              onPress={() =>
                void run(() =>
                  threadUpdate({
                    environmentId,
                    input: {
                      threadId,
                      expectedRevision: data.thread.revision,
                      enabled: data.thread.enabled,
                      sourceIds: data.thread.sourceIds.includes(source.id)
                        ? data.thread.sourceIds.filter((id) => id !== source.id)
                        : [...data.thread.sourceIds, source.id],
                    },
                  }),
                )
              }
            />
          ))}
        </>
      ) : null}
      {preparation ? (
        <View className="gap-2 rounded-xl border border-border p-3">
          <Text className="text-foreground">{preparationLabel(preparation, m)}</Text>
          {!preparation.coverage.complete ? (
            <Text className="text-foreground-muted">
              <T>
                Checks were bounded. Some evidence was not examined; this is not a guarantee of
                consistency.
              </T>
            </Text>
          ) : null}
          {canOperate &&
          [
            "requested",
            "retrieving",
            "evaluating",
            "checking-conflicts",
            "awaiting-conflict-review",
            "prepared",
          ].includes(preparation.state) ? (
            <>
              <Button
                label={gt("Send without context")}
                disabled={busy}
                onPress={() =>
                  void run(() =>
                    preparationAction({
                      environmentId,
                      input: {
                        actionId: randomHex(16),
                        preparationId: preparation.id,
                        expectedRevision: preparation.revision,
                        action: "send-without-context",
                      },
                    }),
                  )
                }
              />
              <Button
                label={gt("Cancel pending turn")}
                disabled={busy}
                onPress={() =>
                  void run(() =>
                    preparationAction({
                      environmentId,
                      input: {
                        actionId: randomHex(16),
                        preparationId: preparation.id,
                        expectedRevision: preparation.revision,
                        action: "cancel",
                      },
                    }),
                  )
                }
              />
            </>
          ) : null}
        </View>
      ) : null}
      {conflicts.error ? <Text className="text-danger-foreground">{conflicts.error}</Text> : null}
      {conflicts.data?.items.map((conflict) => (
        <ConflictCard
          key={`${conflict.id}:${conflict.revision}`}
          environmentId={environmentId}
          conflict={conflict}
          canOperate={canOperate}
        />
      ))}
      {conflicts.data?.nextCursor ? (
        <Button
          label={gt("More conflicts")}
          onPress={() => setConflictCursor(conflicts.data!.nextCursor!)}
        />
      ) : null}
      {conflictCursor ? (
        <Button label={gt("First conflicts")} onPress={() => setConflictCursor(undefined)} />
      ) : null}
      <Text accessibilityRole="header" className="text-xl font-lecturn-bold text-foreground">
        <T>Supplied evidence</T>
      </Text>
      {disclosures.error ? (
        <Text className="text-danger-foreground">{disclosures.error}</Text>
      ) : null}
      {disclosures.data?.items.length === 0 ? (
        <Text className="text-foreground-muted">
          <T>No context has been supplied to this thread.</T>
        </Text>
      ) : null}
      {disclosures.data?.items.map((item) => (
        <View key={item.receipt.id} className="gap-3 rounded-xl border border-border p-3">
          <Text className="text-foreground-muted">
            {[
              m(ACCEPTANCE_LABELS[item.receipt.acceptance]),
              m(RETENTION_LABELS[item.retention]),
              item.inherited ? gt("inherited context") : null,
              item.messageId ? gt("message {id}", { id: item.messageId }) : null,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </Text>
          {item.coverage && !item.coverage.complete ? (
            <Text className="text-foreground-muted">
              <T>Partial evidence coverage</T>
            </Text>
          ) : null}
          {deliveredGroups(item.packet?.groups ?? [], item.receipt).map((group) => (
            <View key={group.guidanceId} className="gap-2">
              {group.attribution ? (
                <Text className="text-foreground">
                  {m(DECISION_ATTRIBUTION_LABELS[group.attribution])}
                </Text>
              ) : null}
              <Text className="text-foreground-muted">
                {group.reasons.map((reason) => m(REASON_LABELS[reason])).join(" · ")}
              </Text>
              {group.evidence.map((evidence) => (
                <EvidenceCard key={evidence.id} evidence={evidence} />
              ))}
              {data && canOperate ? (
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    label={gt("Exclude from this thread")}
                    disabled={busy}
                    onPress={() =>
                      void run(() =>
                        exclude({
                          environmentId,
                          input: {
                            actionId: randomHex(16),
                            threadId,
                            guidanceId: group.guidanceId,
                            excluded: true,
                            expectedRevision: data.thread.exclusionRevision,
                          },
                        }),
                      )
                    }
                  />
                  <Button
                    label={gt("Allow in this thread again")}
                    disabled={busy}
                    onPress={() =>
                      void run(() =>
                        exclude({
                          environmentId,
                          input: {
                            actionId: randomHex(16),
                            threadId,
                            guidanceId: group.guidanceId,
                            excluded: false,
                            expectedRevision: data.thread.exclusionRevision,
                          },
                        }),
                      )
                    }
                  />
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ))}
      {disclosures.data?.nextCursor ? (
        <Button
          label={gt("Earlier evidence")}
          onPress={() => setCursor(disclosures.data!.nextCursor!)}
        />
      ) : null}
      {cursor ? (
        <Button label={gt("Latest evidence")} onPress={() => setCursor(undefined)} />
      ) : null}
    </View>
  );
}

export function EvidenceCard({ evidence }: { evidence: ContextualEvidence }) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenThreadOverPage();
  const locator = evidence.locator;
  return (
    <View className="gap-2 border-l-2 border-primary pl-3">
      <Text className="text-foreground-muted">
        {[
          evidence.sourceKind === "slack" ? gt("Slack cache") : gt("Saved Decision"),
          evidence.author,
          evidence.occurredAt,
          gt("observed {time}", { time: evidence.observedAt }),
          m(EVIDENCE_AVAILABILITY_LABELS[evidence.availability]),
        ].join(" · ")}
      </Text>
      <Text className="text-foreground-muted">
        {locator.sourceKind === "slack"
          ? `${locator.workspaceId} / ${locator.channelId}`
          : gt("Project {project}, thread {thread}", {
              project: locator.projectId,
              thread: locator.threadId,
            })}
      </Text>
      <Text selectable className="text-foreground">
        {evidence.quote}
      </Text>
      {locator.sourceKind === "lecturn-decision" ? (
        <Button
          label={gt("Open source conversation")}
          onPress={() =>
            openThread({ environmentId: locator.environmentId, threadId: locator.threadId })
          }
        />
      ) : evidence.sourceUrl &&
        /^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\//i.test(evidence.sourceUrl) ? (
        <Button
          label={gt("Open in Slack")}
          onPress={() => void Linking.openURL(evidence.sourceUrl!)}
        />
      ) : null}
    </View>
  );
}
const choices: ReadonlyArray<[ContextualConflictResolution["action"], string]> = [
  ["use-left", msg("Use first for this task")],
  ["use-right", msg("Use second for this task")],
  ["different-scopes", msg("These apply to different scopes")],
  ["continue-unresolved", msg("Continue with conflict unresolved")],
  ["skip-context", msg("Skip context for this turn")],
  ["cancel-turn", msg("Cancel turn")],
];
function ConflictCard({
  environmentId,
  conflict,
  canOperate,
}: {
  environmentId: EnvironmentId;
  conflict: ContextualConflict;
  canOperate: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const resolve = useAtomCommand(contextual.resolveConflict);
  const [clarification, setClarification] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View className="gap-3 rounded-xl border border-border p-4">
      <Text accessibilityRole="header" className="font-lecturn-bold text-foreground">
        {gt("Conflicting guidance · {state}", { state: m(CONFLICT_STATE_LABELS[conflict.state]) })}
      </Text>
      <Text className="text-foreground-muted">
        <T>Your choice applies only to this task and does not replace saved project Decisions.</T>
      </Text>
      {[conflict.pair.left, conflict.pair.right].map((claim, index) => (
        <View key={claim.id} className="gap-2">
          <Text className="font-lecturn-bold text-foreground">
            {index === 0
              ? gt("First · {scope}", { scope: claim.scope })
              : gt("Second · {scope}", { scope: claim.scope })}
          </Text>
          {claim.evidence.map((e) => (
            <Text key={e.id} selectable className="text-foreground">
              {e.quote}
            </Text>
          ))}
        </View>
      ))}
      {error ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
      {canOperate && conflict.state === "awaiting-review" ? (
        <>
          <TextInput
            accessibilityLabel={gt("Clarify scope")}
            placeholder={gt("Explain the different scopes")}
            value={clarification}
            onChangeText={setClarification}
            maxLength={2000}
            multiline
            className="min-h-11 rounded-lg border border-border p-3 text-foreground"
          />
          {choices.map(([action, label]) => (
            <Button
              key={action}
              label={m(label)}
              disabled={busy || (action === "different-scopes" && !clarification.trim())}
              onPress={async () => {
                setBusy(true);
                setError(null);
                await (async () => {
                  const result = await resolve({
                    environmentId,
                    input: {
                      actionId: randomHex(16),
                      conflictId: conflict.id,
                      expectedRevision: conflict.revision,
                      leftRevision: conflict.pair.left.revision,
                      rightRevision: conflict.pair.right.revision,
                      threadId: conflict.threadId,
                      taskFingerprint: conflict.taskFingerprint,
                      action,
                      clarification: clarification.trim() || null,
                    },
                  });
                  if (result._tag !== "Success")
                    setError(gt("This conflict changed. Reload before choosing again."));
                })().finally(() => {
                  setBusy(false);
                });
              }}
            />
          ))}
        </>
      ) : null}
    </View>
  );
}
