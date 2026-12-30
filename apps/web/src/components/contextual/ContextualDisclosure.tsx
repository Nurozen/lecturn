import {
  contextualTranscriptOutcome,
  contextualDisclosurePreview,
} from "@lecturn/client-runtime/state/contextual";
import { Link } from "@tanstack/react-router";
import { randomUUID } from "../../lib/utils";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import type {
  ContextualDisclosure as Disclosure,
  EnvironmentId,
  MessageId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@lecturn/contracts";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import {
  contextualEnvironment,
  contextualErrorMessage,
  useContextualAccess,
  useContextualAvailable,
} from "../../state/contextual";
import { useAppPagesLinkable, useThreadLocation } from "../../embed/appLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { DecisionAttributionChip } from "../DecisionAttributionChip";
import { CONTEXTUAL_NAME, EVIDENCE_AVAILABILITY_LABELS } from "./contextualLabels";
const reasonLabels = {
  constraint: msg("Constraint", { $context: "why this context was added" }),
  decision: msg("Decision", { $context: "why this context was added" }),
  explanation: msg("Explanation", { $context: "why this context was added" }),
  conflict: msg("Conflicting information"),
} as const;
export function ContextualDisclosureCard({
  environmentId,
  threadId,
  disclosure,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  disclosure: Disclosure;
}) {
  const gt = useGT();
  const m = useMessages();
  const access = useContextualAccess(environmentId);
  const status = useEnvironmentQuery(
    access.operate ? contextualEnvironment.status({ environmentId, input: { threadId } }) : null,
  );
  const exclude = useAtomCommand(contextualEnvironment.exclude, { reportFailure: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { receipt, packet } = disclosure;
  const delivered = receipt.acceptance === "accepted" && receipt.evidenceIncluded;
  async function suppress(guidanceId: string, excluded: boolean) {
    const statusData = status.data;
    if (!access.operate || !statusData || busy) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      const r = await exclude({
        environmentId,
        input: {
          actionId: randomUUID(),
          threadId,
          guidanceId,
          excluded,
          expectedRevision: statusData.thread.exclusionRevision,
        },
      });
      if (r._tag === "Failure") setError(contextualErrorMessage(squashAtomCommandFailure(r)));
    };
    return await attempt().finally(() => {
      setBusy(false);
    });
  }
  const groups =
    packet?.groups.filter((group) =>
      group.evidence.some((e) => receipt.suppliedEvidenceIds.includes(e.id)),
    ) ?? [];
  const decisionCount = groups.filter((group) => group.attribution !== null).length;
  const conversationCount = groups.length - decisionCount;
  const inherited = "inherited" in disclosure && disclosure.inherited !== undefined;
  return (
    <details className="max-w-full rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        {inherited
          ? gt("Inherited context")
          : delivered
            ? gt("Context added")
            : receipt.acceptance === "unknown"
              ? gt("Context delivery uncertain")
              : receipt.disposition === "skipped"
                ? gt("No context was added")
                : gt("Context was not delivered")}
        {decisionCount > 0
          ? ` · ${gt("{count, plural, one {{count} decision} other {{count} decisions}}", { count: decisionCount })}`
          : ""}
        {conversationCount > 0
          ? ` · ${gt("{count, plural, one {{count} conversation} other {{count} conversations}}", { count: conversationCount })}`
          : ""}
      </summary>
      <div className="mt-3 space-y-3">
        {disclosure.coverage ? (
          <p className="text-muted-foreground">
            {[
              disclosure.coverage.complete
                ? gt("Checked evidence coverage is complete.")
                : gt("Partial evidence coverage."),
              ...(disclosure.coverage.missingAntecedents
                ? [gt("Earlier context may be missing.")]
                : []),
              ...(disclosure.coverage.truncated ? [gt("Source content was truncated.")] : []),
              ...(disclosure.coverage.unexaminedCount
                ? [
                    gt(
                      "{count, plural, one {{count} candidate was not examined.} other {{count} candidates were not examined.}}",
                      { count: disclosure.coverage.unexaminedCount },
                    ),
                  ]
                : []),
            ].join(" ")}
          </p>
        ) : null}
        {packet?.purpose === "restored-after-compaction" ? (
          <p>
            <T>Context restored after compaction</T>
          </p>
        ) : null}
        {packet?.purpose === "refresh" ? (
          <p>
            <T>Context refreshed at your request</T>
          </p>
        ) : null}
        {!packet ? (
          <p>
            {gt(
              "{retention, select, available {Evidence is available. It may still be present in the agent’s conversation.} forgotten {Evidence is forgotten. It may still be present in the agent’s conversation.} expired {Evidence is expired. It may still be present in the agent’s conversation.} other {The source of this evidence was deleted. The evidence may still be present in the agent’s conversation.}}",
              { retention: disclosure.retention },
            )}
          </p>
        ) : null}
        {groups.map((group) => (
          <article key={group.guidanceId} className="space-y-2 border-t border-border/60 pt-2">
            {group.attribution ? <DecisionAttributionChip attribution={group.attribution} /> : null}
            <p className="text-muted-foreground">
              {group.reasons.map((r) => m(reasonLabels[r])).join(" · ")}
            </p>
            {group.evidence
              .filter((e) => receipt.suppliedEvidenceIds.includes(e.id))
              .map((e) => (
                <div key={e.id}>
                  <blockquote className="whitespace-pre-wrap break-words border-l-2 border-primary/30 pl-2 text-sm">
                    {e.quote}
                  </blockquote>
                  <p className="mt-1 text-muted-foreground">
                    {e.author} · {new Date(e.occurredAt).toLocaleString()} ·{" "}
                    {gt("observed {date}", { date: new Date(e.observedAt).toLocaleString() })}
                  </p>
                  <p className="break-all text-muted-foreground">
                    {e.locator.sourceKind === "slack"
                      ? `${e.locator.workspaceId} / ${e.locator.channelId}`
                      : gt("Decision from project {project}, thread {thread}", {
                          project: e.locator.projectId,
                          thread: e.locator.threadId,
                        })}{" "}
                    · {m(EVIDENCE_AVAILABILITY_LABELS[e.availability])}
                  </p>
                  {e.locator.sourceKind === "lecturn-decision" ? (
                    <SourceThreadLink locator={e.locator} />
                  ) : null}
                  {e.sourceUrl && e.sourceUrl.startsWith("https://") ? (
                    <a
                      className="inline-block py-1 underline underline-offset-4"
                      href={e.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <T>Open source</T>
                    </a>
                  ) : null}
                </div>
              ))}
            {access.operate ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy || !status.data}
                  onClick={() => void suppress(group.guidanceId, true)}
                >
                  <T>Exclude from this thread</T>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy || !status.data}
                  onClick={() => void suppress(group.guidanceId, false)}
                >
                  <T>Allow in this thread again</T>
                </Button>
              </div>
            ) : null}
          </article>
        ))}
        <p className="text-muted-foreground">
          <T>
            Only the evidence handed to the provider is shown. Excluding or forgetting it cannot
            retract text already sent.
          </T>
        </p>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}
function SourceThreadLink({ locator }: { locator: ScopedThreadRef & { projectId: ProjectId } }) {
  const location = useThreadLocation()(locator, locator.projectId);
  if (location === null) return null;
  return (
    <Link className="inline-block py-1 underline underline-offset-4" {...location}>
      <T>Open source thread</T>
    </Link>
  );
}

export function ContextualMessageDisclosure({
  environmentId,
  threadId,
  messageId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  messageId: MessageId;
}) {
  const gt = useGT();
  const m = useMessages();
  const appPagesLinkable = useAppPagesLinkable();
  const available = useContextualAvailable(environmentId);
  const query = useEnvironmentQuery(
    available
      ? contextualEnvironment.disclosures({
          environmentId,
          input: { threadId, messageId, limit: 50 },
        })
      : null,
  );
  const status = useEnvironmentQuery(
    available ? contextualEnvironment.status({ environmentId, input: { threadId } }) : null,
  );
  const preparation = query.data?.preparation ?? status.data?.preparation;
  const outcome =
    preparation?.task.messageId === messageId ? contextualTranscriptOutcome(preparation, m) : null;
  const items =
    query.data?.items.filter(
      (d) =>
        d.messageId === messageId ||
        d.packet?.task.messageId === messageId ||
        ("inherited" in d && d.inherited?.messageId === messageId),
    ) ?? [];
  if (!items.length && !outcome) return null;
  return (
    <article
      aria-label={gt("Contextual message")}
      data-message-type="contextual"
      data-chat-contextual-message
      className="mt-2 w-full max-w-[80%] self-start rounded-2xl px-4 py-3 text-sm text-foreground space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-wide text-primary">{CONTEXTUAL_NAME}</span>
        <span className="text-2xs text-muted-foreground">
          <T>For this message</T>
        </span>
      </div>
      {outcome ? (
        <p className="text-xs leading-relaxed text-muted-foreground" role="status">
          {outcome}{" "}
          {appPagesLinkable ? (
            <Link
              to="/contextual/$environmentId"
              params={{ environmentId }}
              className="font-medium text-primary underline underline-offset-2"
            >
              <T>Review Contextual settings</T>
            </Link>
          ) : null}
        </p>
      ) : null}
      {items.map((d) => (
        <div key={d.receipt.id} className="space-y-2">
          {contextualDisclosurePreview(d, m) ? (
            <p className="whitespace-pre-wrap leading-relaxed">
              {contextualDisclosurePreview(d, m)}
            </p>
          ) : null}
          <ContextualDisclosureCard
            environmentId={environmentId}
            threadId={threadId}
            disclosure={d}
          />
        </div>
      ))}
    </article>
  );
}
