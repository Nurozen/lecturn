import { T, useGT, useMessages, Var } from "gt-react";
import { DecisionRelationSuggestions } from "./contextual/DecisionRelationSuggestions";
import { ContextualDecisionGroupCard } from "./contextual/ContextualDecisionGroupCard";
import { DecisionAttributionChip } from "./DecisionAttributionChip";
import { useState } from "react";
import { m } from "~/i18n/messages";
import { useNavigate } from "@tanstack/react-router";
import { namedClipboardTarget, writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { downloadTextFile } from "../lib/downloadTextFile";
import type {
  DecisionEvidence,
  DecisionAttribution,
  DecisionRelationship,
  EnvironmentId,
  ProjectId,
  ThreadId,
  ThreadDecision,
  ThreadDecisionListInput,
  ThreadDecisionMutateInput,
  ThreadDecisionScanResult,
  ThreadDecisionExportResult,
} from "@lecturn/contracts";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import {
  assembleDecisionJsonExport,
  decisionToMarkdown,
} from "@lecturn/client-runtime/state/threadDecisions";
import {
  executeAtomQuery,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@lecturn/client-runtime/state/runtime";
import { threadDecisionEnvironment, useDecisionOperateAccess } from "../state/threadDecisions";
import { useEnvironmentQuery } from "../state/query";
import { useServerConfigs } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "./ui/dialog";
import { DecisionSourceDialog } from "./DecisionSourceDialog";
import { DecisionsFunding } from "./DecisionsFunding";
import { DecisionEditor } from "./DecisionEditor";
import {
  DECISION_REVIEW_STATE_LABELS,
  DECISION_WORK_STATE_LABELS,
  decisionFilterKey,
  decisionRelationshipLabel,
  decisionStatusLabel,
  reconcileVisibleDecisions,
} from "./DecisionsPanel.logic";

const EMPTY: readonly ThreadDecision[] = [];
const inputClass = "rounded-md border border-border bg-background px-2 py-1.5 text-sm";
export function DecisionsPanel({
  environmentId,
  projectId,
  threadId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId?: ThreadId;
}) {
  const available =
    useServerConfigs().get(environmentId)?.environment.capabilities.threadDecisions === true;
  if (!available)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        <T>Decisions are unavailable on this environment.</T>
      </p>
    );
  return (
    <AvailableDecisionsPanel
      key={`${environmentId}:${projectId}:${threadId ?? "project"}`}
      environmentId={environmentId}
      projectId={projectId}
      {...(threadId ? { threadId } : {})}
    />
  );
}
function AvailableDecisionsPanel({
  environmentId,
  projectId,
  threadId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId?: ThreadId;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const canOperate = useDecisionOperateAccess(environmentId);
  const [attribution, setAttribution] = useState<DecisionAttribution | "all">("all");
  const [search, setSearch] = useState(""),
    [review, setReview] = useState<"active" | "all" | "unreviewed" | "confirmed" | "dismissed">(
      "active",
    ),
    [lifecycle, setLifecycle] = useState<"current" | "superseded" | "all">("current");
  const [cursor, setCursor] = useState<string | undefined>(),
    [history, setHistory] = useState<(string | undefined)[]>([]);
  const input: ThreadDecisionListInput = {
    projectId,
    ...(threadId ? { threadId } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(attribution === "all" ? {} : { attribution }),
    ...(review === "active" ? {} : { reviewState: review }),
    lifecycle,
    ...(cursor ? { cursor } : {}),
  };
  const list = useEnvironmentQuery(threadDecisionEnvironment.list({ environmentId, input }));
  const status = useEnvironmentQuery(
    threadDecisionEnvironment.status({
      environmentId,
      input: { projectId, ...(threadId ? { threadId } : {}) },
    }),
  );
  const filterKey = decisionFilterKey(input);
  const [view, setView] = useState<{
    source: object | null;
    filterKey: string | null;
    visible: readonly ThreadDecision[];
    newCount: number;
  }>({ source: null, filterKey: null, visible: EMPTY, newCount: 0 });
  // A filter's first answer shows whole; later answers keep visible cards and count new ones.
  if (list.data && (view.source !== list.data || view.filterKey !== filterKey)) {
    setView({
      source: list.data,
      filterKey,
      ...(view.filterKey === filterKey
        ? reconcileVisibleDecisions(view.visible, list.data.decisions)
        : { visible: list.data.decisions, newCount: 0 }),
    });
  }
  const { visible, newCount } = view;
  const [relationshipReview, setRelationshipReview] = useState<{
    action: "accept-replacement" | "reject-replacement" | "undo-replacement";
    relation: DecisionRelationship;
    before: ThreadDecision;
    after: ThreadDecision;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  const [configOpen, setConfigOpen] = useState(false),
    [description, setDescription] = useState("");
  const [editing, setEditing] = useState<{ note: ThreadDecision; mode: "edit" | "comment" } | null>(
    null,
  );
  const [source, setSource] = useState<{ note: ThreadDecision; evidence: DecisionEvidence } | null>(
    null,
  );
  const [scanOpen, setScanOpen] = useState(false);
  const [deleting, setDeleting] = useState<ThreadDecision | "project" | null>(null),
    [scan, setScan] = useState<ThreadDecisionScanResult | null>(null);
  const mutateCommand = useAtomCommand(threadDecisionEnvironment.mutate, { reportFailure: false });
  const settingsCommand = useAtomCommand(threadDecisionEnvironment.settings, {
    reportFailure: false,
  });
  const scanCommand = useAtomCommand(threadDecisionEnvironment.scan, { reportFailure: false });
  const exportCommand = useAtomCommand(threadDecisionEnvironment.export, { reportFailure: false });
  const navigate = useNavigate();
  async function perform<A, E>(execute: () => Promise<AtomCommandResult<A, E>>): Promise<A | null> {
    setBusy(true);
    setError(null);
    setNotice(null);
    const attempt = async () => {
      const result = await execute();
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        setError(
          cause instanceof Error ? cause.message : gt("The request failed. Refresh and try again."),
        );
        return null;
      }
      return result.value;
    };
    return await attempt()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : gt("The request failed."));
        return null;
      })
      .finally(() => {
        setBusy(false);
      });
  }
  async function mutate(input: ThreadDecisionMutateInput) {
    const result = await perform(() => mutateCommand({ environmentId, input }));
    return result !== null;
  }
  function setFilters(change: () => void) {
    change();
    setCursor(undefined);
    setHistory([]);
  }
  async function relationship(
    action: "accept-replacement" | "reject-replacement" | "undo-replacement",
    relation: DecisionRelationship,
  ) {
    setBusy(true);
    setError(null);
    const attempt = async () => {
      const [before, after] = await Promise.all(
        [relation.predecessorId, relation.successorId].map((id) =>
          executeAtomQuery(
            appAtomRegistry,
            threadDecisionEnvironment.get({ environmentId, input: { projectId, id } }),
            { refresh: true, reportFailure: false },
          ),
        ),
      );
      if (!before || !after || before._tag === "Failure" || after._tag === "Failure") {
        setError(
          gt("Both decisions must be available to change this replacement. Refresh and try again."),
        );
        return;
      }
      setRelationshipReview({ action, relation, before: before.value, after: after.value });
    };
    return await attempt().finally(() => {
      setBusy(false);
    });
  }
  async function exportNotes(format: "markdown" | "json") {
    const revision = list.data?.projectRevision;
    if (revision === undefined) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      let next: string | null = null;
      const pages: string[] = [];
      const exportPages: ThreadDecisionExportResult[] = [];
      const cursors = new Set<string>();
      do {
        const { cursor: _cursor, limit: _limit, ...filters } = input;
        const result = await exportCommand({
          environmentId,
          input: {
            ...filters,
            format,
            expectedProjectRevision: revision,
            ...(next ? { cursor: next } : {}),
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        if (format === "json") exportPages.push(result.value);
        else pages.push(result.value.content);
        next = result.value.nextCursor;
        if (next) {
          if (cursors.has(next))
            throw new Error(gt("Export did not advance. Refresh and try again."));
          cursors.add(next);
        }
      } while (next);
      const content =
        format === "json"
          ? assembleDecisionJsonExport(projectId, exportPages)
          : pages.join("\n\n---\n\n");
      const saved = await downloadTextFile(
        content,
        `decisions.${format === "json" ? "json" : "md"}`,
        format === "json" ? "application/json" : "text/markdown",
      );
      if (saved.status === "error") setError(saved.message);
      else
        setNotice(
          saved.status === "saved"
            ? gt("Decisions saved.")
            : saved.status === "canceled"
              ? gt("Export canceled.")
              : gt("Download requested. Complete the save dialog if prompted."),
        );
    };
    return await attempt()
      .catch((cause: unknown) => {
        setError(thrownErrorMessage(cause, m) ?? gt("Export failed. Refresh and try again."));
      })
      .finally(() => {
        setBusy(false);
      });
  }
  const settings = status.data?.settings,
    processing = status.data?.processing;
  const canAnalyze =
    canOperate &&
    settings?.enabled &&
    settings.fundingState === "active" &&
    processing?.writerSupported &&
    !["access-expired", "allowance-exhausted", "unfunded"].includes(processing.blockedReason ?? "");
  const message = error ?? list.error ?? status.error;
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={gt("Decisions")}>
      <div className="space-y-3 border-b border-border/50 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="mr-auto text-xs text-muted-foreground">
            {processing
              ? decisionStatusLabel(processing, resolveMessage)
              : gt("Loading tracking status…")}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              list.refresh();
              status.refresh();
            }}
          >
            <T>Refresh</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setDescription(settings?.description ?? "");
              setConfigOpen(true);
            }}
          >
            <T>Settings</T>
          </Button>
        </div>
        {!canOperate ? (
          <p className="text-xs text-muted-foreground">
            <T>Read-only access. You can read, copy, and export saved decisions.</T>
          </p>
        ) : null}
        <label className="block">
          <span className="sr-only">
            <T>Search decisions</T>
          </span>
          <input
            className={`${inputClass} w-full`}
            placeholder={gt("Search decisions and evidence…")}
            value={search}
            maxLength={500}
            onChange={(event) => setFilters(() => setSearch(event.target.value))}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <label className="text-xs">
            <T>Decision maker</T>{" "}
            <select
              className={inputClass}
              value={attribution}
              onChange={(event) =>
                setFilters(() => setAttribution(event.target.value as DecisionAttribution | "all"))
              }
            >
              <option value="all">
                <T>All origins</T>
              </option>
              <option value="user-directed">
                <T>User directed</T>
              </option>
              <option value="user-accepted">
                <T>User accepted</T>
              </option>
              <option value="agent-chosen">
                <T>Agent chosen</T>
              </option>
            </select>
          </label>
          <label className="text-xs">
            <T context="noun, decision filter">Review</T>{" "}
            <select
              className={inputClass}
              value={review}
              onChange={(e) => setFilters(() => setReview(e.target.value as typeof review))}
            >
              <option value="active">
                <T>Not dismissed</T>
              </option>
              <option value="unreviewed">
                <T>Unreviewed</T>
              </option>
              <option value="confirmed">
                <T>Confirmed</T>
              </option>
              <option value="dismissed">
                <T context="decision status">Dismissed</T>
              </option>
              <option value="all">
                <T>All reviews</T>
              </option>
            </select>
          </label>
          <label className="text-xs">
            <T>History</T>{" "}
            <select
              className={inputClass}
              value={lifecycle}
              onChange={(e) => setFilters(() => setLifecycle(e.target.value as typeof lifecycle))}
            >
              <option value="current">
                <T context="decision status">Current</T>
              </option>
              <option value="superseded">
                <T context="decision status">Superseded</T>
              </option>
              <option value="all">
                <T>All decisions</T>
              </option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || !list.data}
            onClick={() => void exportNotes("markdown")}
          >
            <T>Export Markdown</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || !list.data}
            onClick={() => void exportNotes("json")}
          >
            <T>Export JSON</T>
          </Button>
          {threadId && canOperate && processing ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void perform(() =>
                  settingsCommand({
                    environmentId,
                    input: {
                      operation: "pause-thread",
                      projectId,
                      threadId,
                      paused: !processing.paused,
                      expectedPauseEpoch: processing.pauseEpoch,
                    },
                  }),
                )
              }
            >
              {processing.paused ? gt("Resume thread") : gt("Pause thread")}
            </Button>
          ) : null}
        </div>
        {processing ? (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              <T>Processing details</T>
            </summary>
            <p className="mt-2">
              {gt("{pending} pending · {incomplete} incomplete · {unscanned} unscanned messages", {
                pending: processing.pendingCount,
                incomplete: processing.incompleteCount,
                unscanned: processing.unscannedMessageCount,
              })}
            </p>
            <p>
              <T>
                Tracking ready covers new conversation only; earlier history is scanned separately.
              </T>
            </p>
            {processing.writerSupportReason ? <p>{processing.writerSupportReason}</p> : null}
            {settings?.fundingAccountLabel ? (
              <p>
                {gt("Detection allowance: {account}", { account: settings.fundingAccountLabel })}
              </p>
            ) : null}
          </details>
        ) : null}
        {status.data?.activeScans.length ? (
          <details className="text-xs">
            <summary>
              {gt("Historical scans ({count})", { count: status.data.activeScans.length })}
            </summary>
            {status.data.activeScans.map((active) => (
              <div key={active.scanId} className="mt-2 flex items-center gap-2">
                <span className="mr-auto">
                  {gt("{count, plural, one {{count} message} other {{count} messages}} · {state}", {
                    count: active.messageCount,
                    state: resolveMessage(DECISION_WORK_STATE_LABELS[active.state]),
                  })}
                </span>
                {canOperate ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void perform(() =>
                        scanCommand({
                          environmentId,
                          input: { operation: "cancel", projectId, scanId: active.scanId },
                        }),
                      )
                    }
                  >
                    <T>Cancel scan</T>
                  </Button>
                ) : null}
              </div>
            ))}
          </details>
        ) : null}
        {status.data?.incompleteJobs.length ? (
          <details className="text-xs">
            <summary>
              {gt("Unfinished analysis ({count})", { count: status.data.incompleteJobs.length })}
            </summary>
            <div className="mt-2 space-y-2">
              {status.data.incompleteJobs.map((job) => (
                <div key={job.id} className="flex items-center gap-2">
                  <span className="mr-auto">
                    {resolveMessage(DECISION_WORK_STATE_LABELS[job.state])} ·{" "}
                    {job.reason ?? gt("Needs attention")}
                  </span>
                  {canAnalyze &&
                  (!job.reason ||
                    [
                      "budget",
                      "error",
                      "provider-unavailable",
                      "detector-unavailable",
                      "host-policy",
                    ].includes(job.reason)) ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void perform(() =>
                          scanCommand({
                            environmentId,
                            input: { operation: "retry", projectId, jobId: job.id },
                          }),
                        )
                      }
                    >
                      {job.reason === "detector-unavailable" ? gt("Retry detection") : gt("Retry")}
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </details>
        ) : null}
        {message ? (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-xs">
            {notice}
          </p>
        ) : null}
        {newCount > 0 ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setView((current) => ({
                ...current,
                visible: list.data?.decisions ?? EMPTY,
                newCount: 0,
              }));
            }}
          >
            {gt(
              "{count, plural, one {Show {count} new decision} other {Show {count} new decisions}}",
              { count: newCount },
            )}
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {list.isPending && !list.data ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            <T>Loading decisions…</T>
          </p>
        ) : null}
        {!list.isPending && visible.length === 0 ? (
          <div className="p-5 text-sm text-muted-foreground">
            <p>
              <T>No decisions match this view.</T>
            </p>
            <p className="mt-2">
              <T>
                Decisions capture agreed choices, constraints, and reversals with their source
                evidence.
              </T>
            </p>
            {canOperate && !settings?.enabled ? (
              <Button
                className="mt-3"
                size="sm"
                variant="outline"
                onClick={() => {
                  setDescription(settings?.description ?? "");
                  setConfigOpen(true);
                }}
              >
                <T>Set up tracking</T>
              </Button>
            ) : null}
          </div>
        ) : null}
        {visible.map((note) => (
          <article
            key={note.id}
            tabIndex={0}
            className="lecturn-panel-tile rounded-lg p-4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
            aria-label={note.title}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" && note.evidence[0]) {
                event.preventDefault();
                setSource({ note, evidence: note.evidence[0] });
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next =
                  event.key === "ArrowDown"
                    ? event.currentTarget.nextElementSibling
                    : event.currentTarget.previousElementSibling;
                if (next instanceof HTMLElement) next.focus();
              }
            }}
          >
            <div className="mb-2 flex flex-wrap gap-2 text-2xs text-muted-foreground">
              <DecisionAttributionChip attribution={note.attribution} />
              <span>{resolveMessage(DECISION_REVIEW_STATE_LABELS[note.reviewState])}</span>
              {note.lifecycle === "superseded" ? (
                <span>
                  <T context="decision status">Superseded</T>
                </span>
              ) : null}
              {note.userEdited ? (
                <span>
                  <T>Edited</T>
                </span>
              ) : null}
            </div>
            <h3 className="text-sm font-semibold">{note.title}</h3>
            {note.consolidation && note.consolidation.occurrenceCount > 1 ? (
              <ContextualDecisionGroupCard
                environmentId={environmentId}
                projectId={projectId}
                note={note}
                onChange={list.refresh}
              />
            ) : null}
            <p className="mt-2 whitespace-pre-wrap break-words text-sm">{note.body}</p>
            {note.rationale ? (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>
                  Rationale: <Var>{note.rationale}</Var>
                </T>
              </p>
            ) : null}
            {note.comment ? (
              <p className="mt-3 rounded border border-border/50 p-2 text-sm whitespace-pre-wrap">
                <T>
                  Comment: <Var>{note.comment}</Var>
                </T>
              </p>
            ) : null}
            <details className="mt-3 text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                {gt(
                  "{count, plural, one {{count} source excerpt} other {{count} source excerpts}}",
                  { count: note.evidence.length },
                )}
                {note.threadTitle ? ` · ${note.threadTitle}` : ""}
              </summary>
              <div className="mt-2 space-y-2">
                {note.evidence.map((evidence) => (
                  <button
                    key={evidence.id}
                    className="block w-full rounded border border-border/50 p-2 text-left hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                    onClick={() => setSource({ note, evidence })}
                  >
                    <span className="block whitespace-pre-wrap">{evidence.quote}</span>
                    <span className="mt-1 block text-3xs text-muted-foreground">
                      {evidence.availability === "available"
                        ? gt("Open source")
                        : gt("Saved evidence · source may be unavailable")}
                    </span>
                  </button>
                ))}
              </div>
            </details>
            <DecisionRelationSuggestions
              environmentId={environmentId}
              note={note}
              canOperate={canOperate}
              onChange={list.refresh}
            />
            {note.relationships
              .filter((r) => r.state !== "rejected" && r.state !== "undone")
              .map((relation) => (
                <div key={relation.id} className="mt-3 border-t border-border/50 pt-2 text-xs">
                  <p>{decisionRelationshipLabel(note.id, relation, resolveMessage)}</p>
                  {canOperate ? (
                    <div className="mt-1 flex gap-2">
                      {relation.state === "proposed" ? (
                        <>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void relationship("accept-replacement", relation)}
                          >
                            <T>Accept replacement</T>
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void relationship("reject-replacement", relation)}
                          >
                            <T>Reject</T>
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void relationship("undo-replacement", relation)}
                        >
                          <T>Undo replacement</T>
                        </Button>
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            <div className="mt-3 flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void writeTextToClipboard(
                    decisionToMarkdown(note, environmentId),
                    namedClipboardTarget("decision"),
                  ).then(
                    () => setNotice(gt("Decision copied.")),
                    () => setError(gt("Could not copy the decision.")),
                  )
                }
              >
                <T>Copy</T>
              </Button>
              {canOperate ? (
                <>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void mutate({
                        operation: "review",
                        projectId,
                        id: note.id,
                        expectedRevision: note.revision,
                        reviewState: note.reviewState === "confirmed" ? "unreviewed" : "confirmed",
                      })
                    }
                  >
                    {note.reviewState === "confirmed" ? gt("Undo confirmation") : gt("Confirm")}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setEditing({ note, mode: "edit" })}
                  >
                    <T>Edit</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setEditing({ note, mode: "comment" })}
                  >
                    <T context="verb, button">Comment</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void mutate({
                        operation: "review",
                        projectId,
                        id: note.id,
                        expectedRevision: note.revision,
                        reviewState: note.reviewState === "dismissed" ? "unreviewed" : "dismissed",
                      })
                    }
                  >
                    {note.reviewState === "dismissed" ? gt("Restore") : gt("Dismiss")}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setDeleting(note)}
                  >
                    <T>Delete…</T>
                  </Button>
                </>
              ) : null}
            </div>
          </article>
        ))}
        <div className="flex justify-between gap-2">
          <Button
            size="xs"
            variant="ghost"
            disabled={!history.length || busy}
            onClick={() => {
              setCursor(history.at(-1));
              setHistory(history.slice(0, -1));
            }}
          >
            <T>Previous page</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!list.data?.nextCursor || busy}
            onClick={() => {
              setHistory([...history, cursor]);
              setCursor(list.data?.nextCursor ?? undefined);
            }}
          >
            <T>Next page</T>
          </Button>
        </div>
      </div>
      {source ? (
        <DecisionSourceDialog
          environmentId={environmentId}
          projectId={projectId}
          {...source}
          onClose={() => setSource(null)}
        />
      ) : null}
      {editing ? (
        <DecisionEditor
          {...editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={(value) =>
            mutate(
              editing.mode === "edit"
                ? {
                    operation: "edit",
                    projectId,
                    id: editing.note.id,
                    expectedRevision: editing.note.revision,
                    title: value.title,
                    body: value.body,
                    rationale: value.rationale,
                  }
                : {
                    operation: "comment",
                    projectId,
                    id: editing.note.id,
                    expectedRevision: editing.note.revision,
                    comment: value.comment,
                  },
            )
          }
        />
      ) : null}
      <Dialog open={configOpen} onOpenChange={setConfigOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Decision tracking</T>
            </DialogTitle>
            <DialogDescription>
              <T>Settings apply to this project on this environment.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <DecisionsFunding environmentId={environmentId} onChange={status.refresh} />
            <p className="text-sm">
              <T>
                Lecturn’s evaluation service finds decisions in conversation excerpts. Your thread’s
                connected agent writes the notes using that account’s usage allowance. Detection
                uses your membership allowance.
              </T>
            </p>
            <label className="block text-sm">
              <T>What decisions should Lecturn track?</T>
              <textarea
                className={`${inputClass} mt-1 w-full`}
                rows={4}
                maxLength={2000}
                disabled={!canOperate}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={gt(
                  "Track agreed architecture, product behavior, scope, and constraints.",
                )}
              />
            </label>
            {settings ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={
                    !canOperate || busy || (!settings.enabled && settings.fundingState !== "active")
                  }
                  onClick={() =>
                    void perform(() =>
                      settingsCommand({
                        environmentId,
                        input: {
                          operation: "update",
                          projectId,
                          expectedRevision: settings.revision,
                          enabled: !settings.enabled,
                          description,
                        },
                      }),
                    )
                  }
                >
                  {settings.enabled ? gt("Turn tracking off") : gt("Enable from now on")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canOperate || busy || description === settings.description}
                  onClick={() =>
                    void perform(() =>
                      settingsCommand({
                        environmentId,
                        input: {
                          operation: "update",
                          projectId,
                          expectedRevision: settings.revision,
                          enabled: settings.enabled,
                          description,
                        },
                      }),
                    )
                  }
                >
                  <T>Save description</T>
                </Button>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              <T>
                Changing the description affects future work. Existing notes stay unchanged. Turning
                tracking off preserves notes.
              </T>
            </p>
            {settings?.fundingState !== "active" ? (
              <p className="text-sm">
                <T>
                  Membership funding is required before new tracking can start. Saved decisions
                  remain available.
                </T>
              </p>
            ) : null}
            {scan?.scanId ? (
              <Button size="sm" variant="outline" onClick={() => setScanOpen(true)}>
                <T>View last historical scan</T>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={!canAnalyze || busy}
              onClick={() =>
                void perform(() =>
                  scanCommand({
                    environmentId,
                    input: { operation: "preview", projectId, ...(threadId ? { threadId } : {}) },
                  }),
                ).then((result) => {
                  if (result) {
                    setScan(result);
                    setScanOpen(true);
                  }
                })
              }
            >
              <T>Scan existing conversation…</T>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!canOperate || busy}
              onClick={() => setDeleting("project")}
            >
              <T>Delete project decision data…</T>
            </Button>
            {threadId ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void navigate({
                    to: "/decisions/$environmentId/$projectId",
                    params: { environmentId, projectId },
                  })
                }
              >
                <T>Open all project decisions</T>
              </Button>
            ) : null}
            {message ? (
              <p role="alert" className="text-sm text-destructive">
                {message}
              </p>
            ) : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={relationshipReview !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRelationshipReview(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Review decision replacement</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Both notes and their evidence stay available. This changes which decision is
                current.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {relationshipReview ? (
              <>
                <div>
                  <p className="text-xs text-muted-foreground">
                    <T>Earlier decision</T>
                  </p>
                  <h3 className="font-medium">{relationshipReview.before.title}</h3>
                  <p className="whitespace-pre-wrap text-sm">{relationshipReview.before.body}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">
                    <T>Proposed replacement</T>
                  </p>
                  <h3 className="font-medium">{relationshipReview.after.title}</h3>
                  <p className="whitespace-pre-wrap text-sm">{relationshipReview.after.body}</p>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setRelationshipReview(null)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button
                    disabled={busy || !canOperate}
                    onClick={() =>
                      void mutate({
                        operation: relationshipReview.action,
                        projectId,
                        relationshipId: relationshipReview.relation.id,
                        expectedRevision: relationshipReview.relation.revision,
                        expectedPredecessorRevision: relationshipReview.before.revision,
                        expectedSuccessorRevision: relationshipReview.after.revision,
                      }).then((ok) => {
                        if (ok) setRelationshipReview(null);
                      })
                    }
                  >
                    {relationshipReview.action === "accept-replacement"
                      ? gt("Accept replacement")
                      : relationshipReview.action === "reject-replacement"
                        ? gt("Reject proposal")
                        : gt("Undo replacement")}
                  </Button>
                </div>
              </>
            ) : null}
            {message ? <p role="alert">{message}</p> : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <Dialog open={scanOpen} onOpenChange={setScanOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Scan existing conversation</T>
            </DialogTitle>
            <DialogDescription>
              <T>Historical analysis uses detection allowance and your agent’s account.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {scan ? (
              <>
                <p className="text-sm">
                  {threadId
                    ? gt(
                        "Range: all finalized user and assistant messages currently in this thread. The scan uses this captured snapshot; if its source changes before preparation finishes, preview a new scan.",
                      )
                    : gt(
                        "Range: all finalized user and assistant messages currently in this project. The scan uses this captured snapshot; if its source changes before preparation finishes, preview a new scan.",
                      )}
                </p>
                <p>
                  {scan.state === "preview"
                    ? gt(
                        "{count, plural, one {{count} message} other {{count} messages}} · approximately {tokens} detection input tokens.",
                        {
                          count: scan.messageCount,
                          tokens: scan.estimatedInputTokens.toLocaleString(),
                        },
                      )
                    : gt("{count, plural, one {{count} message} other {{count} messages}}", {
                        count: scan.messageCount,
                      })}
                </p>
                <p className="text-sm">
                  {settings?.fundingAccountLabel
                    ? gt("Funding account: {account}", { account: settings.fundingAccountLabel })
                    : gt("Funding account: Not linked")}
                </p>
                <p className="text-xs">
                  {gt("Status: {state}", {
                    state: resolveMessage(DECISION_WORK_STATE_LABELS[scan.state]),
                  })}
                </p>
                {scan.state === "preview" && scan.previewToken && settings ? (
                  <Button
                    disabled={!canAnalyze || busy}
                    onClick={() =>
                      void perform(() =>
                        scanCommand({
                          environmentId,
                          input: {
                            operation: "start",
                            projectId,
                            ...(threadId ? { threadId } : {}),
                            expectedSettingsRevision: settings.revision,
                            previewToken: scan.previewToken!,
                          },
                        }),
                      ).then((value) => {
                        if (value) setScan(value);
                      })
                    }
                  >
                    <T>Start this scan</T>
                  </Button>
                ) : null}
                {scan.scanId && ["queued", "running", "incomplete"].includes(scan.state) ? (
                  <Button
                    variant="outline"
                    disabled={!canOperate || busy}
                    onClick={() =>
                      void perform(() =>
                        scanCommand({
                          environmentId,
                          input: { operation: "cancel", projectId, scanId: scan.scanId! },
                        }),
                      ).then((value) => {
                        if (value) setScan(value);
                      })
                    }
                  >
                    <T>Cancel scan</T>
                  </Button>
                ) : null}
              </>
            ) : null}
            {message ? <p role="alert">{message}</p> : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleting(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {deleting === "project"
                ? gt("Delete all project decision data?")
                : gt("Permanently delete this decision?")}
            </DialogTitle>
            <DialogDescription>
              {deleting === "project"
                ? gt(
                    "This disables tracking and removes this project’s decisions, evidence, processing jobs, and suppression history. Saved manual notes and conversation messages stay intact.",
                  )
                : gt(
                    "This deletes the note and keeps a minimal suppression marker to avoid immediate recreation. Conversation messages stay intact.",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setDeleting(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                variant="destructive"
                disabled={busy || !canOperate}
                onClick={() => {
                  if (deleting === "project" && settings)
                    void perform(() =>
                      settingsCommand({
                        environmentId,
                        input: {
                          operation: "purge",
                          projectId,
                          expectedRevision: settings.revision,
                        },
                      }),
                    ).then((result) => {
                      if (result) setDeleting(null);
                    });
                  else if (deleting && deleting !== "project")
                    void mutate({
                      operation: "delete",
                      projectId,
                      id: deleting.id,
                      expectedRevision: deleting.revision,
                    }).then((ok) => {
                      if (ok) setDeleting(null);
                    });
                }}
              >
                <T>Delete permanently</T>
              </Button>
            </div>
            {message ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {message}
              </p>
            ) : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </section>
  );
}
