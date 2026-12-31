import { T, msg, useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import {
  contextualCollectionPresentation,
  fundingSupersedesChallenge,
} from "@lecturn/client-runtime/state/contextual";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthAccessWriteScope,
  AuthRelayWriteScope,
  ExtensionFundingChallengeResult,
  type EnvironmentId,
  type ExtensionFeatureId,
  type ExtensionFundingObserveResult,
  type ExtensionHostFundingRequest,
  type ExtensionFundingStatusResult,
  type ContextualCaptureStatusResult,
  type ContextualSource,
  type ContextualSourcePolicy,
  type ContextualDataSelection,
  type ContextualDataJobReceipt,
} from "@lecturn/contracts";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { randomUUID } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { contextualEnvironment as contextual } from "../../state/contextual";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentSession } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useEnvironments } from "../../state/environments";
import { m as resolveMessage, type MessageResolver } from "../../i18n/messages";
import { ContextualButton as Button } from "./ContextualControls";
import { EVIDENCE_AVAILABILITY_LABELS } from "./contextualLabels";
import {
  updateSourceSelection,
  matchesFundingChallenge,
  matchesFundingRedemption,
  FUNDING_OBSERVATION_LIMIT,
  FUNDING_OBSERVATION_INTERVAL_MS,
} from "./ContextualHostSettings.logic";

const decodeChallenge = Schema.decodeUnknownSync(ExtensionFundingChallengeResult);
const errorMessage = (cause: unknown, resolve: MessageResolver) =>
  thrownErrorMessage(cause, resolve) ??
  resolve(msg("The request could not be completed. Reconnect and try again."));

const CAPTURE_STATE_LABELS: Readonly<Record<ContextualCaptureStatusResult["state"], string>> = {
  running: msg("running", { $context: "collection state" }),
  paused: msg("paused", { $context: "collection state" }),
  unavailable: msg("unavailable", { $context: "collection state" }),
};
const CONVERSATION_TYPE_LABELS: Readonly<Record<ContextualSource["conversationType"], string>> = {
  channel: msg("channel", { $context: "Slack conversation type" }),
  "private-channel": msg("private channel", { $context: "Slack conversation type" }),
  dm: msg("direct message", { $context: "Slack conversation type" }),
  "group-dm": msg("group direct message", { $context: "Slack conversation type" }),
  unknown: msg("unknown", { $context: "Slack conversation type" }),
  decisions: msg("decisions", { $context: "source type, saved Decisions" }),
};
const ARCHIVE_JOB_LABELS: Readonly<
  Record<
    ContextualDataJobReceipt["operation"],
    Readonly<Record<ContextualDataJobReceipt["state"], string>>
  >
> = {
  export: {
    accepted: msg("export accepted", { $context: "archive request status" }),
    running: msg("export running", { $context: "archive request status" }),
    completed: msg("export completed", { $context: "archive request status" }),
    canceled: msg("export canceled", { $context: "archive request status" }),
    failed: msg("export failed", { $context: "archive request status" }),
  },
  forget: {
    accepted: msg("forget accepted", { $context: "archive request status" }),
    running: msg("forget running", { $context: "archive request status" }),
    completed: msg("forget completed", { $context: "archive request status" }),
    canceled: msg("forget canceled", { $context: "archive request status" }),
    failed: msg("forget failed", { $context: "archive request status" }),
  },
};
const FUNDING_STATE_LABELS: Readonly<Record<ExtensionFundingStatusResult["state"], string>> = {
  unfunded: msg("unfunded", { $context: "membership state" }),
  pending: msg("pending", { $context: "membership state" }),
  active: msg("active", { $context: "membership state" }),
  revoked: msg("revoked", { $context: "membership state" }),
  unavailable: msg("unavailable", { $context: "membership state" }),
};
const CHALLENGE_STATE_LABELS: Readonly<Record<ExtensionFundingObserveResult["state"], string>> = {
  "awaiting-approval": msg("awaiting approval", { $context: "approval request state" }),
  "approved-awaiting-host": msg("approved, waiting for the host", {
    $context: "approval request state",
  }),
  linked: msg("linked", { $context: "approval request state" }),
  expired: msg("expired", { $context: "approval request state" }),
  revoked: msg("revoked", { $context: "approval request state" }),
  canceled: msg("canceled", { $context: "approval request state" }),
};
function ErrorText({ message }: { message: string | null }) {
  return message ? (
    <Text accessibilityRole="alert" className="text-danger-foreground">
      {message}
    </Text>
  ) : null;
}

export function ContextualHostSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.environment.capabilities.contextual === true ? (
    <HostSettings key={environmentId} environmentId={environmentId} />
  ) : (
    <Text className="text-foreground-muted">
      <T>Update this host to configure Contextual.</T>
    </Text>
  );
}
function HostSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const host = useEnvironments().environments.find(
    (value) => value.environmentId === environmentId,
  )?.label;
  const access = useEnvironmentQuery(environmentSession.sessionStateAtom(environmentId));
  const admin =
    access.data?.authenticated === true &&
    access.data.scopes?.includes(AuthAccessWriteScope) === true;
  const capture = useEnvironmentQuery(contextual.captureStatus({ environmentId, input: {} }));
  const funding = useEnvironmentQuery(
    contextual.fundingStatus({ environmentId, input: { featureId: "contextual" } }),
  );
  const setCapture = useAtomCommand(contextual.setCapture, { reportFailure: false });
  const [sources, showSources] = useState(false);
  const [archive, showArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const collection = contextualCollectionPresentation(
    {
      capture: capture.data,
      funding: funding.data,
      captureFailed: Boolean(capture.error),
      fundingFailed: Boolean(funding.error),
    },
    m,
  );
  return (
    <View className="gap-4">
      <Text className="font-lecturn-bold text-lg text-foreground">
        {host ? gt("Collection on {host}", { host }) : gt("Collection on this connected host")}
      </Text>
      <Text className="text-foreground-muted">
        <T>
          Slack desktop caches are read on the host, not this phone. Saved Decisions work
          independently of Slack.
        </T>
      </Text>
      <View className="rounded-xl border border-border p-4 gap-3">
        <Text className="font-lecturn-bold text-foreground">
          {gt("Local collection · {state}", {
            state: capture.data
              ? m(CAPTURE_STATE_LABELS[capture.data.state])
              : gt("Checking", { $context: "status is being loaded" }),
          })}
        </Text>
        <Text className="text-foreground-muted">{collection.message}</Text>
        <Text className="text-foreground-muted">
          <T>
            Pausing stops new intake. Existing permitted archive and saved Decisions remain
            available. Turning a thread off does not pause collection.
          </T>
        </Text>
        {capture.data ? (
          <Text className="text-foreground-muted">
            {capture.data.coverage === "complete-for-observed-cache"
              ? gt(
                  "{count, plural, one {{records} cached record} other {{records} cached records}} · Observed cache only",
                  {
                    count: capture.data.capturedRecords,
                    records: capture.data.capturedRecords.toLocaleString(),
                  },
                )
              : capture.data.coverage === "partial"
                ? gt(
                    "{count, plural, one {{records} cached record} other {{records} cached records}} · Partial coverage",
                    {
                      count: capture.data.capturedRecords,
                      records: capture.data.capturedRecords.toLocaleString(),
                    },
                  )
                : gt(
                    "{count, plural, one {{records} cached record} other {{records} cached records}} · Coverage unknown",
                    {
                      count: capture.data.capturedRecords,
                      records: capture.data.capturedRecords.toLocaleString(),
                    },
                  )}
          </Text>
        ) : null}
        {admin ? (
          <Button
            label={
              capture.data?.state === "running" ? gt("Pause collection") : gt("Start collection")
            }
            disabled={
              busy || !capture.data || (capture.data.state !== "running" && !collection.canStart)
            }
            onPress={() => {
              void (async () => {
                const current = capture.data;
                if (!current || busy) return;
                setBusy(true);
                setError(null);
                await (async () => {
                  const result = await setCapture({
                    environmentId,
                    input: {
                      state: current.state === "running" ? "paused" : "running",
                      expectedGeneration: current.generation,
                    },
                  });
                  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
                  capture.refresh();
                })()
                  .catch((cause: unknown) => {
                    setError(errorMessage(cause, resolveMessage));
                  })
                  .finally(() => {
                    setBusy(false);
                  });
              })();
            }}
          />
        ) : (
          <Text className="text-foreground-muted">
            <T>
              Source selection, collection, and raw archive access require host administration
              permission.
            </T>
          </Text>
        )}
        <Button
          label={gt("Refresh host status")}
          onPress={() => {
            capture.refresh();
            funding.refresh();
          }}
        />
        <ErrorText message={error ?? capture.error ?? funding.error} />
      </View>
      {admin ? (
        <View className="gap-3">
          <Button
            label={sources ? gt("Hide sources") : gt("Discover and select sources")}
            onPress={() => showSources(!sources)}
          />
          {sources ? <SourceSelection environmentId={environmentId} /> : null}
          <Button
            label={archive ? gt("Close archive") : gt("Inspect, export, or forget archive")}
            onPress={() => showArchive(!archive)}
          />
          {archive ? <Archive environmentId={environmentId} /> : null}
        </View>
      ) : null}
      <ContextualFunding environmentId={environmentId} featureId="contextual" />
      <ContextualFunding environmentId={environmentId} featureId="decisions" />
    </View>
  );
}

function SourceSelection({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const [cursors, setCursors] = useState<readonly (string | undefined)[]>([undefined]);
  const cursor = cursors[cursors.length - 1];
  const sources = useEnvironmentQuery(
    contextual.sources({ environmentId, input: { ...(cursor ? { cursor } : {}), limit: 25 } }),
  );
  const configure = useAtomCommand(contextual.configureSources, { reportFailure: false });
  const [draft, setDraft] = useState<ContextualSourcePolicy | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const policy = draft ?? sources.data?.policy;
  const stale =
    draft !== null && sources.data !== null && draft.revision !== sources.data.policy.revision;
  return (
    <View className="gap-3 rounded-xl border border-border p-4">
      <Text className="font-lecturn-bold text-foreground">
        <T>Source selection</T>
      </Text>
      <Text className="text-foreground-muted">
        <T>
          Discovery previews metadata only. Older cached messages may be included; this does not
          fetch Slack history. People who operate this host can see evidence attached to its
          threads.
        </T>
      </Text>
      <Text className="text-foreground-muted">
        <T>
          Direct and group messages need individual opt-in. New conversations, drafts, and
          unclassified conversations remain excluded.
        </T>
      </Text>
      {sources.isPending ? (
        <Text className="text-foreground-muted">
          <T>Discovering sources…</T>
        </Text>
      ) : null}
      {sources.data?.sources.length === 0 ? (
        <Text className="text-foreground-muted">
          <T>No sources found. Slack requires a supported local desktop cache.</T>
        </Text>
      ) : null}
      {sources.data?.sources.map((source) => {
        const selected = policy?.allowedSourceIds.includes(source.id) ?? source.selected;
        return (
          <View key={source.id} className="flex-row items-center gap-3">
            <View className="flex-1">
              <Text className="text-foreground">{source.label}</Text>
              <Text className="text-foreground-muted">
                {[
                  source.workspaceId
                    ? gt("Workspace {workspace}", { workspace: source.workspaceId })
                    : null,
                  source.sourceKind === "lecturn-decision"
                    ? gt("Saved Decisions · no Slack helper needed")
                    : m(CONVERSATION_TYPE_LABELS[source.conversationType]),
                  source.sourceKind !== "lecturn-decision" &&
                  (source.conversationType === "dm" || source.conversationType === "group-dm")
                    ? gt("explicit opt-in")
                    : null,
                  source.available
                    ? null
                    : gt("unavailable", { $context: "source cannot be read right now" }),
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel={gt("Include {source}", { source: source.label })}
              value={selected}
              disabled={
                busy ||
                !policy ||
                (!selected &&
                  (!source.available ||
                    source.conversationType === "unknown" ||
                    policy.allowedSourceIds.length >= 256))
              }
              onValueChange={(value) => {
                if (policy) {
                  setDraft(updateSourceSelection(policy, source, value));
                  setMessage(null);
                }
              }}
            />
          </View>
        );
      })}
      <Text className="text-foreground-muted">
        {gt("{count, plural, other {{count} selected across all pages}} · up to 256", {
          count: policy?.allowedSourceIds.length ?? 0,
        })}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt("Previous sources")}
          disabled={cursors.length <= 1 || sources.isPending}
          onPress={() => setCursors((value) => value.slice(0, -1))}
        />
        <Button
          label={gt("Next sources")}
          disabled={!sources.data?.nextCursor || sources.isPending}
          onPress={() => {
            const next = sources.data?.nextCursor;
            if (next) setCursors((value) => [...value, next]);
          }}
        />
      </View>
      {stale ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          <T>
            Another administrator changed these sources. Discard your draft and review the current
            selection.
          </T>
        </Text>
      ) : null}
      <Button
        label={busy ? gt("Saving…") : gt("Save source selection")}
        disabled={!draft || stale || busy}
        onPress={() => {
          void (async () => {
            if (!draft || stale || busy) return;
            setBusy(true);
            setError(null);
            setMessage(null);
            await (async () => {
              const result = await configure({
                environmentId,
                input: {
                  expectedRevision: draft.revision,
                  policy: { ...draft, revision: draft.revision + 1 },
                },
              });
              if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              setDraft(null);
              setMessage(gt("Sources saved. Start collection separately when ready."));
              sources.refresh();
            })()
              .catch((cause: unknown) => {
                setError(errorMessage(cause, resolveMessage));
              })
              .finally(() => {
                setBusy(false);
              });
          })();
        }}
      />
      <Button
        label={draft ? gt("Discard changes and refresh") : gt("Refresh discovery")}
        disabled={busy}
        onPress={() => {
          setDraft(null);
          sources.refresh();
        }}
      />
      {message ? <Text className="text-foreground">{message}</Text> : null}
      <ErrorText message={error ?? sources.error} />
    </View>
  );
}

function Archive({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const [cursor, setCursor] = useState<string | undefined>();
  const sources = useEnvironmentQuery(
    contextual.sources({ environmentId, input: { ...(cursor ? { cursor } : {}), limit: 25 } }),
  );
  const capture = useEnvironmentQuery(contextual.captureStatus({ environmentId, input: {} }));
  const [source, setSource] = useState<{ id: string; label: string } | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ query: string; sourceId: string } | null>(null);
  const inspect = useEnvironmentQuery(
    search
      ? contextual.inspect({
          environmentId,
          input: { query: search.query, sourceIds: [search.sourceId], limit: 24 },
        })
      : null,
  );
  const exportData = useAtomCommand(contextual.export, { reportFailure: false });
  const forget = useAtomCommand(contextual.forget, { reportFailure: false });
  const download = useAtomCommand(contextual.downloadExport, { reportFailure: false });
  const [receipt, setReceipt] = useState<ContextualDataJobReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function manage(operation: "export" | "forget", selection: ContextualDataSelection) {
    const current = capture.data;
    if (!current || busy) return;
    setBusy(true);
    setError(null);
    setReceipt(null);
    await (async () => {
      const input = {
        actionId: randomUUID(),
        selection,
        expectedSourceGeneration: inspect.data?.sourceGeneration ?? current.sourceGeneration,
        expectedPurgeGeneration: inspect.data?.purgeGeneration ?? current.purgeGeneration,
      };
      const result =
        operation === "export"
          ? await exportData({ environmentId, input })
          : await forget({ environmentId, input });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      setReceipt(result.value);
      if (operation === "forget") setSearch(null);
      capture.refresh();
      sources.refresh();
    })()
      .catch((cause: unknown) => {
        setError(errorMessage(cause, resolveMessage));
      })
      .finally(() => {
        setBusy(false);
      });
  }
  function confirmForget(selection: ContextualDataSelection, title: string) {
    Dialog.alert(
      title,
      gt(
        "Stored content and derived data will be purged and suppressed against recapture. Linked Decisions will not automatically resupply forgotten evidence; saved notes remain. Evidence already sent to an agent cannot be retracted.",
      ),
      [
        { text: gt("Keep data"), style: "cancel" },
        {
          text: gt("Forget stored data"),
          style: "destructive",
          onPress: () => {
            void manage("forget", selection);
          },
        },
      ],
    );
  }
  async function shareExport(artifactId: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const file = new File(Paths.cache, `lecturn-contextual-${randomUUID()}.ndjson`);
    await (async () => {
      if (!(await Sharing.isAvailableAsync()))
        throw new Error(gt("File sharing is not available on this device."));
      const result = await download({ environmentId, input: { artifactId } });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      file.write(new Uint8Array(result.value));
      await Sharing.shareAsync(file.uri, {
        mimeType: "application/x-ndjson",
        UTI: "public.plain-text",
        dialogTitle: gt("Save Contextual export"),
      });
    })()
      .catch((cause: unknown) => {
        setError(errorMessage(cause, resolveMessage));
      })
      .finally(() => {
        try {
          if (file.exists) file.delete();
        } catch (cause) {
          setError(errorMessage(cause, resolveMessage));
        }
        setBusy(false);
      });
  }
  return (
    <View className="gap-3 rounded-xl border border-border p-4">
      <Text className="font-lecturn-bold text-foreground">
        <T>Local archive</T>
      </Text>
      <Text className="text-foreground-muted">
        <T>
          Inspect, export, and forget remain available without paid access. Choose a source to
          search stored exchanges.
        </T>
      </Text>
      {sources.data?.sources.map((entry) => (
        <Button
          key={entry.id}
          label={
            source?.id === entry.id
              ? gt("Selected: {source}", { source: entry.label })
              : entry.label
          }
          disabled={busy}
          onPress={() => {
            setSource(entry);
            setSearch(null);
            setReceipt(null);
          }}
        />
      ))}
      {sources.data?.sources.length === 0 ? (
        <Text className="text-foreground-muted">
          <T>No archive sources found.</T>
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt("First sources")}
          disabled={!cursor || sources.isPending}
          onPress={() => setCursor(undefined)}
        />
        <Button
          label={gt("More sources")}
          disabled={!sources.data?.nextCursor || sources.isPending}
          onPress={() => setCursor(sources.data?.nextCursor ?? undefined)}
        />
      </View>
      {source ? (
        <>
          <Text className="text-foreground">
            {gt("Selected: {source}", { source: source.label })}
          </Text>
          <TextInput
            accessibilityLabel={gt("Search stored exchanges")}
            placeholder={gt("Keyword, issue, or decision")}
            value={query}
            onChangeText={setQuery}
            maxLength={1000}
            className="min-h-11 rounded-lg border border-border px-3 text-foreground"
          />
          <Button
            label={gt("Search archive")}
            disabled={busy || inspect.isPending}
            onPress={() => {
              setSearch({ query: query.trim(), sourceId: source.id });
              inspect.refresh();
            }}
          />
          <Button
            label={gt("Export selected source")}
            disabled={busy || !capture.data}
            onPress={() => {
              void manage("export", { kind: "sources", sourceIds: [source.id] });
            }}
          />
          <Button
            label={gt("Forget selected source…")}
            disabled={busy || !capture.data}
            onPress={() =>
              confirmForget(
                { kind: "sources", sourceIds: [source.id] },
                gt("Forget {source}?", { source: source.label }),
              )
            }
          />
        </>
      ) : null}
      {receipt ? (
        <View className="gap-2">
          <Text className="text-foreground">
            {gt("{status} · {count, plural, one {{count} record} other {{count} records}}", {
              status: m(ARCHIVE_JOB_LABELS[receipt.operation][receipt.state]),
              count: receipt.affectedRecords,
            })}
          </Text>
          {receipt.state === "accepted" || receipt.state === "running" ? (
            <Text className="text-foreground-muted">
              <T>The host is processing this request; it has not completed yet.</T>
            </Text>
          ) : null}
          {receipt.state === "completed" && receipt.artifactId ? (
            <Button
              label={gt("Download and share NDJSON")}
              disabled={busy}
              onPress={() => {
                if (receipt.artifactId) void shareExport(receipt.artifactId);
              }}
            />
          ) : null}
        </View>
      ) : null}
      {inspect.isPending ? (
        <Text className="text-foreground-muted">
          <T>Searching archive…</T>
        </Text>
      ) : null}
      {search && inspect.data ? (
        <>
          <Text className="text-foreground-muted">
            {!inspect.data.coverage.complete || inspect.data.coverage.truncated
              ? gt(
                  "{count, plural, one {{count} exchange, up to 24.} other {{count} exchanges, up to 24.}} Narrow the search for other records. Partial coverage. {unexamined, plural, one {{unexamined} candidate unexamined.} other {{unexamined} candidates unexamined.}}",
                  {
                    count: inspect.data.candidates.length,
                    unexamined: inspect.data.coverage.unexaminedCount,
                  },
                )
              : gt(
                  "{count, plural, one {{count} exchange, up to 24.} other {{count} exchanges, up to 24.}} Narrow the search for other records. {unexamined, plural, one {{unexamined} candidate unexamined.} other {{unexamined} candidates unexamined.}}",
                  {
                    count: inspect.data.candidates.length,
                    unexamined: inspect.data.coverage.unexaminedCount,
                  },
                )}
          </Text>
          {inspect.data.candidates.map((candidate) => (
            <View key={candidate.id} className="gap-2 border-t border-border py-3">
              <Text className="font-lecturn-bold text-foreground">
                {candidate.sourceKind === "slack" ? gt("Slack exchange") : gt("Saved Decision")}
              </Text>
              {candidate.coverage.missingAntecedents ? (
                <Text className="text-foreground-muted">
                  <T>Missing conversation context</T>
                </Text>
              ) : null}
              {candidate.evidence.map((evidence) => (
                <View key={evidence.id} className="gap-1">
                  <Text className="text-foreground-muted">
                    {evidence.author} · {evidence.occurredAt} ·{" "}
                    {m(EVIDENCE_AVAILABILITY_LABELS[evidence.availability])}
                  </Text>
                  <Text selectable className="text-foreground">
                    {evidence.quote}
                  </Text>
                </View>
              ))}
              <Button
                label={gt("Export exchange")}
                disabled={busy}
                onPress={() => {
                  void manage("export", {
                    kind: "items",
                    sourceId: candidate.sourceId,
                    occurrenceIds: [candidate.occurrenceId],
                  });
                }}
              />
              <Button
                label={gt("Forget exchange…")}
                disabled={busy}
                onPress={() =>
                  confirmForget(
                    {
                      kind: "items",
                      sourceId: candidate.sourceId,
                      occurrenceIds: [candidate.occurrenceId],
                    },
                    gt("Forget this exchange?"),
                  )
                }
              />
            </View>
          ))}
        </>
      ) : null}
      <ErrorText message={error ?? sources.error ?? inspect.error ?? capture.error} />
    </View>
  );
}

/** Each mounted leaf owns one environment/feature request, including across browser returns. */
export function ContextualFunding(props: {
  environmentId: EnvironmentId;
  featureId: ExtensionFeatureId;
}) {
  return <Funding key={`${props.environmentId}:${props.featureId}`} {...props} />;
}
function Funding({
  environmentId,
  featureId,
}: {
  environmentId: EnvironmentId;
  featureId: ExtensionFeatureId;
}) {
  const gt = useGT();
  const m = useMessages();
  const access = useEnvironmentQuery(environmentSession.sessionStateAtom(environmentId));
  const canFund =
    access.data?.authenticated === true &&
    access.data.scopes?.includes(AuthRelayWriteScope) === true;
  const funding = useEnvironmentQuery(
    contextual.fundingStatus({ environmentId, input: { featureId } }),
  );
  const command = useAtomCommand(contextual.funding, { reportFailure: false });
  const host = useEnvironments().environments.find(
    (value) => value.environmentId === environmentId,
  )?.label;
  const name =
    featureId === "contextual"
      ? "Contextual"
      : gt("Decisions", { $context: "screen title, recorded project decisions" });
  const storageKey = `lecturn.funding.${Array.from(environmentId)
    .map((c) => c.charCodeAt(0).toString(16))
    .join("-")}.${featureId}`;
  const [pending, setPending] = useState<ExtensionFundingChallengeResult | null>(null);
  const [pendingState, setPendingState] = useState<ExtensionFundingObserveResult["state"] | null>(
    null,
  );
  const [payer, setPayer] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const pendingId = useRef(pending?.challengeId);
  const pendingChallengeId = pending?.challengeId;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- keeps the latest pending challenge id for funding requests that resume after await
  useEffect(() => {
    pendingId.current = pendingChallengeId;
  }, [pendingChallengeId]);
  const locked = useRef(false);
  const allowed = useRef(canFund);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- keeps the latest funding permission for funding requests that resume after await
  useEffect(() => {
    allowed.current = canFund;
  }, [canFund]);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- restores the stored funding challenge from SecureStore and drops the read after unmount
  useEffect(() => {
    active.current = true;
    void (async () => {
      await (async () => {
        const value = await SecureStore.getItemAsync(storageKey);
        if (!active.current || !value) return;
        const challenge = decodeChallenge(JSON.parse(value));
        if (challenge.environmentId !== environmentId || challenge.featureId !== featureId)
          throw new Error(
            resolveMessage(msg("Stored approval belongs to another host or feature.")),
          );
        setPending(challenge);
        setPendingState(
          Date.parse(challenge.expiresAt) <= Date.now() ? "expired" : "awaiting-approval",
        );
      })()
        .catch((cause: unknown) => {
          if (active.current) setError(errorMessage(cause, resolveMessage));
        })
        .finally(() => {
          if (active.current) setReady(true);
        });
    })();
    return () => {
      active.current = false;
    };
  }, [storageKey, environmentId, featureId]);
  const refresh = funding.refresh;
  const pendingStateLabel = pendingState === null ? null : m(CHALLENGE_STATE_LABELS[pendingState]);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- deletes the SecureStore challenge once the funding query shows the host already funded
  useEffect(() => {
    if (!pending || funding.error || !fundingSupersedesChallenge(pending, funding.data)) return;
    pendingId.current = undefined;
    // oxlint-disable-next-line react/set-state-in-effect -- Funding arrives from a server query; once it covers the pending request, the request and its stored challenge are dropped.
    setPending(null);
    setPendingState(null);
    setPayer(null);
    setError(null);
    void SecureStore.deleteItemAsync(storageKey).catch(() => {
      // A retained obsolete challenge is reconciled against current funding again on reopening.
    });
  }, [pending, funding.data, funding.error, storageKey]);
  const waiting = pendingState === "awaiting-approval" || pendingState === "approved-awaiting-host";
  const check = async () => {
    if (!pending || !waiting || !allowed.current || locked.current || !active.current) return;
    if (Date.parse(pending.expiresAt) <= Date.now()) {
      setPendingState("expired");
      return;
    }
    locked.current = true;
    setBusy(true);
    setError(null);
    return await (async () => {
      const input = {
        featureId,
        challengeId: pending.challengeId,
        expectedGeneration: pending.generation,
      };
      const observed = await command({ environmentId, input: { ...input, operation: "observe" } });
      if (!active.current || !allowed.current || pendingId.current !== pending.challengeId) return;
      if (observed._tag === "Failure") throw squashAtomCommandFailure(observed);
      if ("allowance" in observed.value && matchesFundingRedemption(pending, observed.value)) {
        setPendingState("linked");
        setPayer(observed.value.accountLabel);
        await SecureStore.deleteItemAsync(storageKey);
        refresh();
        return false;
      }
      if (
        !("challengeId" in observed.value) ||
        !("state" in observed.value) ||
        !matchesFundingChallenge(pending, observed.value)
      )
        throw new Error(resolveMessage(msg("Approval request changed. Start a new request.")));
      setPendingState(observed.value.state);
      setPayer(observed.value.accountLabel);
      if (observed.value.state === "approved-awaiting-host") {
        const redeemed = await command({ environmentId, input: { ...input, operation: "redeem" } });
        if (!active.current || !allowed.current || pendingId.current !== pending.challengeId)
          return;
        if (redeemed._tag === "Failure") throw squashAtomCommandFailure(redeemed);
        if (!("allowance" in redeemed.value) || !matchesFundingRedemption(pending, redeemed.value))
          throw new Error(resolveMessage(msg("Host funding changed. Refresh its status.")));
        setPendingState("linked");
        setPayer(redeemed.value.accountLabel);
        await SecureStore.deleteItemAsync(storageKey);
      } else if (observed.value.state !== "awaiting-approval")
        await SecureStore.deleteItemAsync(storageKey);
      refresh();
      return observed.value.state === "awaiting-approval";
    })()
      .catch((cause: unknown) => {
        if (active.current && pendingId.current === pending.challengeId) {
          refresh();
          setError(errorMessage(cause, resolveMessage));
        }
        return false;
      })
      .finally(() => {
        locked.current = false;
        if (active.current) setBusy(false);
      });
  };
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- polls funding approval on a timer and resumes polling through an AppState listener
  useEffect(() => {
    let canceled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checks = 0;
    const observe = async () => {
      if (canceled || AppState.currentState !== "active" || checks >= FUNDING_OBSERVATION_LIMIT)
        return;
      checks += 1;
      const waitingForApproval = await check();
      if (!canceled && waitingForApproval && checks < FUNDING_OBSERVATION_LIMIT)
        timer = setTimeout(() => {
          void observe();
        }, FUNDING_OBSERVATION_INTERVAL_MS);
    };
    if (ready && canFund && pending && waiting)
      timer = setTimeout(() => {
        void observe();
      }, 0);
    const subscription = AppState.addEventListener("change", (state) => {
      if (timer) clearTimeout(timer);
      if (state === "active" && ready && canFund && pending && waiting) void observe();
    });
    return () => {
      canceled = true;
      if (timer) clearTimeout(timer);
      subscription.remove();
    };
  }, [ready, canFund, pending, waiting, check]);
  async function openApproval() {
    if (!pending || !canFund) return;
    try {
      await WebBrowser.openBrowserAsync(pending.approvalUrl);
      await check();
    } catch (cause) {
      if (active.current) setError(errorMessage(cause, resolveMessage));
    }
  }
  async function act(operation: "create" | "cancel" | "revoke") {
    const fundingData = funding.data;
    if (!fundingData || !allowed.current || locked.current || !ready) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    await (async () => {
      let input: ExtensionHostFundingRequest;
      if (operation === "cancel") {
        if (!pending) return;
        input = {
          featureId,
          operation,
          challengeId: pending.challengeId,
          expectedGeneration: pending.generation,
        };
      } else input = { featureId, operation, expectedGeneration: fundingData.generation };
      const result = await command({ environmentId, input });
      if (!active.current || !allowed.current) return;
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      if (operation === "create") {
        if (
          !("approvalUrl" in result.value) ||
          result.value.environmentId !== environmentId ||
          result.value.featureId !== featureId ||
          (result.value.generation !== fundingData.generation &&
            result.value.generation !== fundingData.generation + 1)
        )
          throw new Error(
            resolveMessage(msg("The funding request changed. Refresh and try again.")),
          );
        let persisted = true;
        try {
          await SecureStore.setItemAsync(storageKey, JSON.stringify(result.value));
        } catch {
          persisted = false;
        }
        if (!active.current) return;
        setPending(result.value);
        setPendingState("awaiting-approval");
        setPayer(null);
        if (!persisted)
          throw new Error(
            resolveMessage(
              msg(
                "Could not save this approval request on your phone. Keep this screen open to finish linking or cancel the request.",
              ),
            ),
          );
      } else {
        await SecureStore.deleteItemAsync(storageKey);
        if (!active.current) return;
        setPending(null);
        setPendingState(null);
        setPayer(null);
      }
      refresh();
    })()
      .catch((cause: unknown) => {
        if (active.current) setError(errorMessage(cause, resolveMessage));
      })
      .finally(() => {
        locked.current = false;
        if (active.current) setBusy(false);
      });
  }
  return (
    <View className="gap-3 rounded-xl border border-border p-4">
      <Text className="font-lecturn-bold text-lg text-foreground">
        {gt("{name} membership · {state}", {
          name,
          state: funding.data
            ? m(FUNDING_STATE_LABELS[funding.data.state])
            : gt("Checking", { $context: "status is being loaded" }),
        })}
      </Text>
      <Text className="text-foreground-muted">
        {host
          ? gt(
              "Approval authorizes only {name} on {host}. The browser confirms the paying account; this phone completes authenticated host linking after approval. Automatic checks are bounded; use Check approval to retry.",
              { name, host },
            )
          : gt(
              "Approval authorizes only {name} on this connected host. The browser confirms the paying account; this phone completes authenticated host linking after approval. Automatic checks are bounded; use Check approval to retry.",
              { name },
            )}
      </Text>
      {funding.data?.accountLabel ? (
        <Text className="text-foreground">
          {gt("Membership: {account}", { account: funding.data.accountLabel })}
        </Text>
      ) : null}
      {funding.data && !funding.data.eligible ? (
        <Text className="text-foreground-muted">
          {funding.data.reason === "disabled"
            ? gt("{name} is disabled by the service operator.", { name })
            : funding.data.reason === "cohort"
              ? gt("{name} is not available to this account yet.", { name })
              : funding.data.reason === "trial" || funding.data.reason === "not-paid"
                ? gt("A paid membership is required. Confirm the account on the approval page.")
                : funding.data.reason === "stale-billing"
                  ? gt("Membership status needs to be refreshed.")
                  : gt("Membership access is temporarily unavailable.")}
        </Text>
      ) : null}
      {funding.data?.allowance ? (
        <View className="gap-1">
          <Text className="text-foreground">
            {funding.data.state === "active" && funding.data.eligible && !funding.error
              ? gt(
                  "{count, plural, one {{tokens} token remaining} other {{tokens} tokens remaining}}",
                  {
                    count: funding.data.allowance.remainingInputTokens,
                    tokens: funding.data.allowance.remainingInputTokens.toLocaleString(),
                  },
                )
              : gt(
                  "{count, plural, one {{tokens} token last reported} other {{tokens} tokens last reported}} · refresh membership status to confirm",
                  {
                    count: funding.data.allowance.remainingInputTokens,
                    tokens: funding.data.allowance.remainingInputTokens.toLocaleString(),
                  },
                )}
          </Text>
          <Text className="text-foreground-muted">
            <T>One monthly pool shared by Contextual and Decisions.</T>
          </Text>
          {funding.data.allowance.byFeature.map((usage) => (
            <Text key={usage.featureId} className="text-foreground-muted">
              {gt("{feature}: {used} used · {reserved} reserved", {
                feature:
                  usage.featureId === "decisions"
                    ? gt("decisions", { $context: "feature name in a token usage line" })
                    : usage.featureId,
                used: usage.usedInputTokens.toLocaleString(),
                reserved: usage.reservedInputTokens.toLocaleString(),
              })}
            </Text>
          ))}
          {funding.data.state === "active" &&
          funding.data.eligible &&
          !funding.error &&
          funding.data.allowance.remainingInputTokens === 0 ? (
            <Text className="text-foreground-muted">
              <T>
                Paid evaluation is paused until the shared allowance resets. Eligible local
                collection and data management remain available.
              </T>
            </Text>
          ) : null}
        </View>
      ) : null}
      {funding.data?.remoteRevocationPending ? (
        <Text className="text-foreground-muted">
          <T>Revoked on this host. Cloud revocation will be retried.</T>
        </Text>
      ) : null}
      {canFund ? (
        <>
          {pending && pendingStateLabel !== null ? (
            <Text className="text-foreground">
              {payer
                ? gt("Request: {state} · Paying account: {payer}", {
                    state: pendingStateLabel,
                    payer,
                  })
                : gt("Request: {state}", { state: pendingStateLabel })}
            </Text>
          ) : null}
          {waiting ? (
            <>
              <Button
                label={gt("Open approval in browser")}
                disabled={busy}
                onPress={() => {
                  void openApproval();
                }}
              />
              <Button
                label={gt("Check approval and finish linking")}
                disabled={busy}
                onPress={() => {
                  void check();
                }}
              />
              <Button
                label={gt("Cancel approval request")}
                disabled={busy}
                onPress={() => {
                  void act("cancel");
                }}
              />
            </>
          ) : (
            <Button
              label={
                funding.data?.state === "active" ? gt("Change membership") : gt("Link membership")
              }
              disabled={busy || !ready || !funding.data}
              onPress={() => {
                void act("create");
              }}
            />
          )}
          {funding.data?.state === "active" ? (
            <Button
              label={gt("Revoke {name} access…", { name })}
              disabled={busy}
              onPress={() =>
                Dialog.alert(
                  gt("Revoke {name} access?", { name }),
                  gt(
                    "This stops {name} from using this membership on this host. Other approved features keep their access; stored data remains available.",
                    { name },
                  ),
                  [
                    { text: gt("Keep access"), style: "cancel" },
                    {
                      text: gt("Revoke access"),
                      style: "destructive",
                      onPress: () => {
                        void act("revoke");
                      },
                    },
                  ],
                )
              }
            />
          ) : null}
        </>
      ) : (
        <Text className="text-foreground-muted">
          <T>
            Membership linking requires host relay administration permission. Ask the host
            administrator to approve this feature.
          </T>
        </Text>
      )}
      <Button label={gt("Refresh allowance")} disabled={busy} onPress={refresh} />
      <ErrorText message={error ?? funding.error} />
    </View>
  );
}
