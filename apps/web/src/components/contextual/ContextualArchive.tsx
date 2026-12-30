import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";
import type {
  ContextualDataJobReceipt,
  ContextualDataSelection,
  EnvironmentId,
} from "@lecturn/contracts";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import { DownloadIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { m } from "../../i18n/messages";
import { contextualEnvironment } from "../../state/contextual";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { DATA_JOB_LABELS, EVIDENCE_AVAILABILITY_LABELS, SLACK_NAME } from "./contextualLabels";

/** Mounted only for host administrators; raw archive queries start after an explicit search. */
export function ContextualArchive({ environmentId }: { environmentId: EnvironmentId }) {
  const id = useId();
  const gt = useGT();
  const messages = useMessages();
  const [cursors, setCursors] = useState<readonly (string | undefined)[]>([undefined]);
  const cursor = cursors[cursors.length - 1];
  const sources = useEnvironmentQuery(
    contextualEnvironment.sources({
      environmentId,
      input: { ...(cursor ? { cursor } : {}), limit: 25 },
    }),
  );
  const [source, setSource] = useState<{ id: string; label: string } | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ query: string; sourceId: string } | null>(null);
  const inspect = useEnvironmentQuery(
    search
      ? contextualEnvironment.inspect({
          environmentId,
          input: { query: search.query, sourceIds: [search.sourceId], limit: 24 },
        })
      : null,
  );
  const capture = useEnvironmentQuery(
    contextualEnvironment.captureStatus({ environmentId, input: {} }),
  );
  const exportData = useAtomCommand(contextualEnvironment.export, { reportFailure: false });
  const forgetData = useAtomCommand(contextualEnvironment.forget, { reportFailure: false });
  const download = useAtomCommand(contextualEnvironment.downloadExport, { reportFailure: false });
  const [forget, setForget] = useState<{
    selection: ContextualDataSelection;
    /** Null for a single exchange. */
    label: string | null;
  } | null>(null);
  const [receipt, setReceipt] = useState<ContextualDataJobReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function manage(operation: "export" | "forget", selection: ContextualDataSelection) {
    const captured = capture.data;
    if (!captured || busy) return;
    setBusy(true);
    setError(null);
    setReceipt(null);
    const attempt = async () => {
      const input = {
        actionId: randomUUID(),
        selection,
        expectedSourceGeneration: inspect.data?.sourceGeneration ?? captured.sourceGeneration,
        expectedPurgeGeneration: inspect.data?.purgeGeneration ?? captured.purgeGeneration,
      };
      const result =
        operation === "export"
          ? await exportData({ environmentId, input })
          : await forgetData({ environmentId, input });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      setReceipt(result.value);
      if (operation === "forget") {
        setForget(null);
        setSearch(null);
      }
      capture.refresh();
      sources.refresh();
    };
    return await attempt()
      .catch((cause: unknown) => {
        setError(
          thrownErrorMessage(cause, m) ??
            (operation === "export"
              ? m(msg("The archive could not export this selection."))
              : m(msg("The archive could not forget this selection."))),
        );
      })
      .finally(() => {
        setBusy(false);
      });
  }
  async function saveExport(artifactId: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      const result = await download({ environmentId, input: { artifactId } });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      const url = URL.createObjectURL(new Blob([result.value], { type: "application/x-ndjson" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `lecturn-contextual-${artifactId}.ndjson`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    };
    return await attempt()
      .catch((cause: unknown) => {
        setError(thrownErrorMessage(cause, m) ?? m(msg("The export could not be downloaded.")));
      })
      .finally(() => {
        setBusy(false);
      });
  }
  return (
    <div className="space-y-4 rounded-xl border border-border/60 p-3 text-xs">
      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">
          <T>Choose an archive source</T>
        </legend>
        {sources.data?.sources.map((entry) => (
          <label
            key={entry.id}
            className="flex cursor-pointer items-start gap-2 rounded-md p-2 hover:bg-muted/40"
          >
            <input
              type="radio"
              name={`${id}-source`}
              value={entry.id}
              checked={source?.id === entry.id}
              onChange={() => {
                setSource({ id: entry.id, label: entry.label });
                setSearch(null);
                setForget(null);
                setReceipt(null);
              }}
              className="mt-0.5 accent-primary"
            />
            <span className="min-w-0 break-words">
              {entry.label}
              <span className="ml-1 text-muted-foreground">
                · {entry.sourceKind === "slack" ? SLACK_NAME : gt("Saved Decisions")}
              </span>
            </span>
          </label>
        ))}
        {sources.data?.sources.length === 0 && (
          <p className="text-muted-foreground">
            <T>No archive sources were discovered.</T>
          </p>
        )}
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={cursors.length <= 1 || sources.isPending}
            onClick={() => setCursors((value) => value.slice(0, -1))}
          >
            <T>Previous sources</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!sources.data?.nextCursor || sources.isPending}
            onClick={() => {
              if (sources.data?.nextCursor)
                setCursors((value) => [...value, sources.data!.nextCursor!]);
            }}
          >
            <T>Next sources</T>
          </Button>
        </div>
      </fieldset>
      {source && (
        <>
          <p className="break-words text-muted-foreground">
            <T>
              Selected:{" "}
              <span className="font-medium text-foreground">
                <Var>{source.label}</Var>
              </span>
            </T>
          </p>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setSearch({ query: query.trim(), sourceId: source.id });
              setError(null);
              inspect.refresh();
            }}
          >
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-query`} className="mb-1 block font-medium">
                <T>Search stored exchanges</T>
              </label>
              <input
                id={`${id}-query`}
                value={query}
                maxLength={1000}
                placeholder={gt("Keyword, issue, or decision")}
                onChange={(event) => setQuery(event.target.value)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            </div>
            <Button size="sm" variant="outline" type="submit" disabled={inspect.isPending}>
              <SearchIcon />
              <T>Search archive</T>
            </Button>
          </form>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !capture.data}
              onClick={() => void manage("export", { kind: "sources", sourceIds: [source.id] })}
            >
              <DownloadIcon />
              <T>Export this source</T>
            </Button>
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={busy || !capture.data}
              onClick={() =>
                setForget({
                  selection: { kind: "sources", sourceIds: [source.id] },
                  label: source.label,
                })
              }
            >
              <Trash2Icon />
              <T>Forget this source…</T>
            </Button>
          </div>
        </>
      )}
      {forget && (
        <div className="space-y-2 rounded-lg border border-destructive/30 p-3">
          <p className="break-words font-medium">
            {forget.label === null
              ? gt("Forget this exchange?")
              : gt("Forget {source}?", { source: forget.label })}
          </p>
          <p>
            <T>
              Stored content and derived data will be purged and suppressed against recapture.
              Linked Decisions will not automatically resupply forgotten evidence; authoritative
              saved notes remain. Evidence already delivered to an agent cannot be retracted.
            </T>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void manage("forget", forget.selection)}
            >
              {busy ? gt("Forgetting…") : gt("Forget stored data")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setForget(null)}>
              <T>Keep data</T>
            </Button>
          </div>
        </div>
      )}
      {receipt && (
        <div role="status" className="space-y-2 rounded-lg bg-muted/40 p-3">
          <p>
            {messages(DATA_JOB_LABELS[receipt.operation][receipt.state])} ·{" "}
            {gt("{count, plural, one {{records} records} other {{records} records}}", {
              count: receipt.affectedRecords,
              records: receipt.affectedRecords.toLocaleString(),
            })}
          </p>
          {receipt.state === "completed" && receipt.artifactId && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void saveExport(receipt.artifactId!)}
            >
              <DownloadIcon />
              <T>Download NDJSON</T>
            </Button>
          )}
          {receipt.state === "accepted" || receipt.state === "running" ? (
            <p className="text-muted-foreground">
              <T>
                The host is processing this request. This is not a completed export or deletion.
              </T>
            </p>
          ) : null}
        </div>
      )}
      {inspect.isPending && (
        <p role="status">
          <T>Searching local archive…</T>
        </p>
      )}
      {search && inspect.data && !inspect.isPending && (
        <div className="space-y-3">
          <p className="text-muted-foreground">
            {[
              gt(
                "{count, plural, one {{count} exchanges returned, up to 24 per search. Narrow your search to inspect other records.} other {{count} exchanges returned, up to 24 per search. Narrow your search to inspect other records.}}",
                { count: inspect.data.candidates.length },
              ),
              ...(!inspect.data.coverage.complete || inspect.data.coverage.truncated
                ? [gt("Results have partial coverage.")]
                : []),
              ...(inspect.data.coverage.unexaminedCount > 0
                ? [
                    gt(
                      "{count, plural, one {{count} candidates were not examined.} other {{count} candidates were not examined.}}",
                      { count: inspect.data.coverage.unexaminedCount },
                    ),
                  ]
                : []),
            ].join(" ")}
          </p>
          {inspect.data.candidates.length === 0 && (
            <p>
              <T>No stored exchanges matched this search.</T>
            </p>
          )}
          {inspect.data.candidates.map((candidate) => (
            <article
              key={candidate.id}
              className="space-y-2 rounded-lg border border-border/60 p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  {candidate.sourceKind === "slack" ? gt("Slack exchange") : gt("Saved Decision")}
                </Badge>
                {candidate.coverage.missingAntecedents && (
                  <span className="text-warning-foreground">
                    <T>Missing conversation context</T>
                  </span>
                )}
              </div>
              {candidate.evidence.map((evidence) => (
                <div key={evidence.id} className="space-y-1">
                  <p className="break-words text-muted-foreground">
                    {evidence.author} · {new Date(evidence.occurredAt).toLocaleString()}
                  </p>
                  <blockquote className="whitespace-pre-wrap break-words border-l-2 border-primary/30 pl-3 text-sm">
                    {evidence.quote}
                  </blockquote>
                  <p className="text-muted-foreground">
                    {gt("Observed {date}", {
                      date: new Date(evidence.observedAt).toLocaleString(),
                    })}{" "}
                    · {messages(EVIDENCE_AVAILABILITY_LABELS[evidence.availability])}
                  </p>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void manage("export", {
                      kind: "items",
                      sourceId: candidate.sourceId,
                      occurrenceIds: [candidate.occurrenceId],
                    })
                  }
                >
                  <T>Export exchange</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    setForget({
                      selection: {
                        kind: "items",
                        sourceId: candidate.sourceId,
                        occurrenceIds: [candidate.occurrenceId],
                      },
                      label: null,
                    })
                  }
                >
                  <T>Forget exchange…</T>
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
      {(error ?? sources.error ?? inspect.error ?? capture.error) && (
        <p role="alert" className="text-destructive">
          {error ?? sources.error ?? inspect.error ?? capture.error}
        </p>
      )}
    </div>
  );
}
