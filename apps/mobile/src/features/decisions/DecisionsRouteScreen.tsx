import { T, msg, useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { DecisionRelationSuggestions } from "../contextual/DecisionRelationSuggestions";
import { DecisionGroupPanel } from "../contextual/DecisionGroupPanel";
import {
  DECISION_ATTRIBUTION_LABELS,
  DECISION_LIFECYCLE_LABELS,
  DECISION_REVIEW_STATE_LABELS,
  MESSAGE_ROLE_LABELS,
} from "../contextual/contextualLabels";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ThreadDecision,
  type DecisionEvidence,
  type ThreadDecisionExportResult,
} from "@lecturn/contracts";
import {
  decisionToMarkdown,
  decisionStatusLabel,
  assembleDecisionJsonExport,
} from "@lecturn/client-runtime/state/threadDecisions";
import { useState } from "react";
import { Modal, Pressable, ScrollView, Share, View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { NativeHeaderPage } from "../../components/ui/NativeHeaderPage";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadDecisionEnvironment as decisions } from "../../state/thread-decisions";
import { environmentSession } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useOpenThreadOverPage } from "../layout/workspace/useOpenThreadOverPage";

const SOURCE_AVAILABILITY_LABELS: Readonly<Record<DecisionEvidence["availability"], string>> = {
  available: msg("available", { $context: "source of a saved decision" }),
  "message-missing": msg("message missing", { $context: "source of a saved decision" }),
  "thread-deleted": msg("thread deleted", { $context: "source of a saved decision" }),
  "thread-archived": msg("thread archived", { $context: "source of a saved decision" }),
  changed: msg("changed", { $context: "source of a saved decision" }),
};
const REPLACEMENT_LABELS: Readonly<
  Record<ThreadDecision["relationships"][number]["state"], string>
> = {
  proposed: msg("Replacement proposed"),
  accepted: msg("Replacement accepted"),
  rejected: msg("Replacement rejected"),
  undone: msg("Replacement undone"),
};

export type DecisionsRouteParams = { environmentId: string; projectId: string; threadId?: string };
function Button({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      className="min-h-11 justify-center rounded-lg border border-border px-3 py-2 disabled:opacity-40"
    >
      <Text className="text-foreground">{label}</Text>
    </Pressable>
  );
}

export function DecisionsRouteScreen({ route }: StaticScreenProps<DecisionsRouteParams>) {
  return (
    <DecisionsScreen
      key={`${route.params.environmentId}:${route.params.projectId}:${route.params.threadId ?? "all"}`}
      {...route.params}
    />
  );
}
function DecisionsScreen(params: DecisionsRouteParams) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(params.environmentId);
  const projectId = ProjectId.make(params.projectId);
  const threadId = params.threadId ? ThreadId.make(params.threadId) : undefined;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supported = config?.environment.capabilities.threadDecisions === true;
  const access = useEnvironmentQuery(environmentSession.sessionStateAtom(environmentId));
  const canOperate =
    access.data?.authenticated === true &&
    access.data.scopes?.includes(AuthOrchestrationOperateScope) === true;
  const [search, setSearch] = useState("");
  const [attribution, setAttribution] = useState<ThreadDecision["attribution"] | "all">("all");
  const contextualSupported = config?.environment.capabilities.contextual === true;
  const [showAll, setShowAll] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<{ note: ThreadDecision; evidence: DecisionEvidence } | null>(
    null,
  );
  const filters = {
    projectId,
    ...(contextualSupported && attribution !== "all" ? { attribution } : {}),
    ...(threadId ? { threadId } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(showAll ? { reviewState: "all" as const, lifecycle: "all" as const } : {}),
  };
  const list = useEnvironmentQuery(
    supported
      ? decisions.list({ environmentId, input: { ...filters, ...(cursor ? { cursor } : {}) } })
      : null,
  );
  const status = useEnvironmentQuery(
    supported
      ? decisions.status({ environmentId, input: { projectId, ...(threadId ? { threadId } : {}) } })
      : null,
  );
  const mutate = useAtomCommand(decisions.mutate);
  const exportPage = useAtomCommand(decisions.export);
  const review = async (
    note: ThreadDecision,
    reviewState: "confirmed" | "unreviewed" | "dismissed",
  ) => {
    setBusy(true);
    await (async () => {
      const result = await mutate({
        environmentId,
        input: {
          operation: "review",
          projectId,
          id: note.id,
          expectedRevision: note.revision,
          reviewState,
        },
      });
      if (result._tag !== "Success")
        Dialog.alert(gt("Could not update decision"), gt("Refresh the list and try again."));
    })().finally(() => {
      setBusy(false);
    });
  };
  const exportAll = async (format: "markdown" | "json") => {
    const listData = list.data;
    if (!listData) return;
    setBusy(true);
    await (async () => {
      const pages: ThreadDecisionExportResult[] = [];
      let next: string | undefined;
      do {
        const result = await exportPage({
          environmentId,
          input: {
            ...filters,
            format,
            expectedProjectRevision: listData.projectRevision,
            ...(next ? { cursor: next } : {}),
          },
        });
        if (result._tag !== "Success") {
          Dialog.alert(
            gt("Export changed"),
            gt("Refresh and export again so the file contains one consistent version."),
          );
          return;
        }
        pages.push(result.value);
        next = result.value.nextCursor ?? undefined;
      } while (next);
      await Share.share({
        title: gt("Decisions", { $context: "screen title, recorded project decisions" }),
        message:
          format === "json"
            ? assembleDecisionJsonExport(projectId, pages)
            : pages.map((page) => page.content).join("\n\n"),
      });
    })().finally(() => {
      setBusy(false);
    });
  };
  return (
    <NativeHeaderPage
      title={gt("Decisions", { $context: "screen title, recorded project decisions" })}
    >
      <View className="flex-1 bg-screen">
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: 16, gap: 14 }}
        >
          <Text className="text-2xl font-lecturn-bold text-foreground">
            {gt("Decisions", { $context: "screen title, recorded project decisions" })}
          </Text>
          {!supported ? (
            <Text className="text-foreground-muted">
              <T>This environment does not support Decisions yet.</T>
            </Text>
          ) : (
            <>
              <Text className="text-foreground-muted">
                {status.data
                  ? gt("{status}. Saved decisions remain available to read and share.", {
                      status: decisionStatusLabel(status.data.processing, m),
                    })
                  : gt("Loading status. Saved decisions remain available to read and share.")}
              </Text>
              {contextualSupported ? (
                <View className="flex-row flex-wrap gap-2">
                  {(["all", "user-directed", "user-accepted", "agent-chosen"] as const).map(
                    (value) => {
                      const label =
                        value === "all"
                          ? gt("all", { $context: "filter, decisions made by anyone" })
                          : m(DECISION_ATTRIBUTION_LABELS[value]);
                      return (
                        <Pressable
                          key={value}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: attribution === value }}
                          accessibilityLabel={label}
                          className={
                            attribution === value
                              ? "min-h-11 justify-center rounded-full bg-primary px-3"
                              : "min-h-11 justify-center rounded-full border border-border px-3"
                          }
                          onPress={() => {
                            setAttribution(value);
                            setCursor(undefined);
                          }}
                        >
                          <Text
                            className={
                              attribution === value ? "text-primary-foreground" : "text-foreground"
                            }
                          >
                            {label}
                          </Text>
                        </Pressable>
                      );
                    },
                  )}
                </View>
              ) : null}
              <TextInput
                accessibilityLabel={gt("Search decisions")}
                placeholder={gt("Search decisions")}
                maxLength={500}
                value={search}
                onChangeText={(value) => {
                  setSearch(value);
                  setCursor(undefined);
                }}
                className="min-h-11 rounded-lg border border-border p-3 text-foreground"
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={
                    showAll ? gt("Show current decisions") : gt("Include dismissed and superseded")
                  }
                  onPress={() => {
                    setShowAll(!showAll);
                    setCursor(undefined);
                  }}
                />
                <Button
                  label={gt("Refresh")}
                  onPress={() => {
                    list.refresh();
                    status.refresh();
                  }}
                />
                <Button
                  label={gt("Share Markdown")}
                  disabled={busy || !list.data}
                  onPress={() => void exportAll("markdown")}
                />
                <Button
                  label={gt("Share JSON")}
                  disabled={busy || !list.data}
                  onPress={() => void exportAll("json")}
                />
                {threadId ? (
                  <Button
                    label={gt("All project decisions")}
                    onPress={() => navigation.navigate("Decisions", { environmentId, projectId })}
                  />
                ) : null}
              </View>
              {list.error ? (
                <Text accessibilityRole="alert" className="text-danger-foreground">
                  {list.error}
                </Text>
              ) : null}
              {list.isPending ? (
                <Text className="text-foreground-muted">
                  <T>Loading decisions…</T>
                </Text>
              ) : null}
              {!list.isPending && list.data?.decisions.length === 0 ? (
                <Text className="text-foreground-muted">
                  <T>
                    No matching decisions. Configure tracking and history scans in Lecturn on your
                    computer.
                  </T>
                </Text>
              ) : null}
              {list.data?.decisions.map((note) => (
                <View key={note.id} className="gap-3 rounded-xl border border-border p-4">
                  <Text className="text-xl font-lecturn-bold text-foreground" selectable>
                    {note.title}
                  </Text>
                  <Text className="text-foreground-muted">
                    {[
                      m(DECISION_REVIEW_STATE_LABELS[note.reviewState]),
                      m(DECISION_LIFECYCLE_LABELS[note.lifecycle]),
                      ...(note.userEdited
                        ? [gt("edited", { $context: "the user edited a saved decision" })]
                        : []),
                    ].join(" · ")}
                  </Text>
                  <View className="self-start rounded-full border border-border px-3 py-1">
                    <Text
                      accessibilityLabel={gt("Decision attribution: {attribution}", {
                        attribution: m(DECISION_ATTRIBUTION_LABELS[note.attribution]),
                      })}
                      className="text-foreground"
                    >
                      {m(DECISION_ATTRIBUTION_LABELS[note.attribution])}
                    </Text>
                  </View>
                  <Text className="text-foreground" selectable>
                    {note.body}
                  </Text>
                  {note.rationale ? (
                    <Text className="text-foreground-muted" selectable>
                      {note.rationale}
                    </Text>
                  ) : null}
                  {note.comment ? (
                    <Text className="text-foreground" selectable>
                      {gt("Comment: {comment}", { comment: note.comment })}
                    </Text>
                  ) : null}
                  <Text className="text-foreground-muted">
                    {note.threadTitle ?? gt("Deleted thread")} ·{" "}
                    {new Date(note.occurredAt).toLocaleString()}
                  </Text>
                  {note.evidence.map((evidence) => (
                    <Pressable
                      key={evidence.id}
                      accessibilityRole="button"
                      accessibilityLabel={gt("View source: {quote}", { quote: evidence.quote })}
                      onPress={() => setSource({ note, evidence })}
                      className="min-h-11 border-l-2 border-primary pl-3 py-2"
                    >
                      <Text className="text-foreground" selectable>
                        {evidence.quote}
                      </Text>
                      <Text className="text-foreground-muted">
                        {gt("View source · {availability}", {
                          availability: m(SOURCE_AVAILABILITY_LABELS[evidence.availability]),
                        })}
                      </Text>
                    </Pressable>
                  ))}
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label={gt("Copy decision")}
                      onPress={() =>
                        void tryCopyTextWithHaptic(decisionToMarkdown(note, environmentId))
                      }
                    />
                    {canOperate ? (
                      <>
                        <Button
                          label={note.reviewState === "confirmed" ? gt("Unconfirm") : gt("Confirm")}
                          disabled={busy}
                          onPress={() =>
                            void review(
                              note,
                              note.reviewState === "confirmed" ? "unreviewed" : "confirmed",
                            )
                          }
                        />
                        <Button
                          label={note.reviewState === "dismissed" ? gt("Restore") : gt("Dismiss")}
                          disabled={busy}
                          onPress={() =>
                            void review(
                              note,
                              note.reviewState === "dismissed" ? "unreviewed" : "dismissed",
                            )
                          }
                        />
                      </>
                    ) : null}
                  </View>
                  {contextualSupported ? (
                    <DecisionGroupPanel
                      environmentId={environmentId}
                      note={note}
                      canOperate={canOperate}
                      onChanged={list.refresh}
                    />
                  ) : null}
                  {contextualSupported ? (
                    <DecisionRelationSuggestions
                      environmentId={environmentId}
                      note={note}
                      canOperate={canOperate}
                      onChanged={list.refresh}
                    />
                  ) : null}
                  {note.relationships.length ? (
                    <Text className="text-foreground-muted">
                      {gt("{states}. Review replacements on your computer.", {
                        states: note.relationships
                          .map((relation) => m(REPLACEMENT_LABELS[relation.state]))
                          .join(" · "),
                      })}
                    </Text>
                  ) : null}
                </View>
              ))}
              <View className="flex-row gap-2">
                {cursor ? (
                  <Button label={gt("First page")} onPress={() => setCursor(undefined)} />
                ) : null}
                {list.data?.nextCursor ? (
                  <Button
                    label={gt("Next page")}
                    onPress={() => setCursor(list.data!.nextCursor!)}
                  />
                ) : null}
              </View>
            </>
          )}
        </ScrollView>
        {source ? (
          <DecisionSourceModal
            environmentId={environmentId}
            projectId={projectId}
            note={source.note}
            evidence={source.evidence}
            onClose={() => setSource(null)}
          />
        ) : null}
      </View>
    </NativeHeaderPage>
  );
}
function DecisionSourceModal({
  environmentId,
  projectId,
  note,
  evidence,
  onClose,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  note: ThreadDecision;
  evidence: DecisionEvidence;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenThreadOverPage();
  const source = useEnvironmentQuery(
    decisions.sourceWindow({
      environmentId,
      input: { projectId, decisionId: note.id, evidenceId: evidence.id },
    }),
  );
  const result = source.data;
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-screen p-4">
        <Button label={gt("Close source")} onPress={onClose} />
        {result && result.outcome !== "unavailable" ? (
          <Button
            label={gt("Open conversation")}
            onPress={() => {
              onClose();
              openThread({ environmentId, threadId: evidence.threadId });
            }}
          />
        ) : null}
        <ScrollView contentContainerStyle={{ gap: 12, paddingVertical: 16 }}>
          <Text className="text-xl font-lecturn-bold text-foreground">
            <T>Decision source</T>
          </Text>
          <Text className="text-foreground-muted">
            {result?.outcome === "exact"
              ? gt("Exact passage")
              : result?.outcome === "message-only"
                ? gt("The source changed; the saved quote is shown below.")
                : result?.outcome === "unavailable"
                  ? gt("The source is unavailable. Your saved evidence is retained.")
                  : gt("Loading source…")}
          </Text>
          <Text selectable className="text-foreground">
            {evidence.quote}
          </Text>
          {source.error ? <Text className="text-danger-foreground">{source.error}</Text> : null}
          {result?.messages.map((message) => (
            <View key={message.id} className="gap-2 border-t border-border py-3">
              <Text className="text-foreground-muted">{m(MESSAGE_ROLE_LABELS[message.role])}</Text>
              <Text selectable className="text-foreground">
                {message.id === result.messageId &&
                result.outcome === "exact" &&
                result.start !== null &&
                result.end !== null ? (
                  <>
                    {message.text.slice(0, result.start)}
                    <Text className="bg-primary text-primary-foreground">
                      {message.text.slice(result.start, result.end)}
                    </Text>
                    {message.text.slice(result.end)}
                  </>
                ) : (
                  message.text
                )}
              </Text>
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}
