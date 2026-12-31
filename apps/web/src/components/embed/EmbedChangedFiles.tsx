import { useSyncLayout } from "@legendapp/list/react";
import { turnChanges, turnHasChanges } from "@lecturn/client-runtime/state/thread-repositories";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import type { TurnDiffSummary } from "../../types";
import { DiffStatLabel } from "../chat/DiffStatLabel";

/** An embed draws no right panel to open a diff in, so a reply lists the files its turn changed. */
export function EmbedChangedFiles({ summary }: { readonly summary: TurnDiffSummary | undefined }) {
  const gt = useGT();
  const syncTimelineLayout = useSyncLayout();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  if (summary === undefined || !turnHasChanges(summary)) return null;
  const { rootFiles, totals } = turnChanges(summary);
  const hiddenCount = totals.count - rootFiles.length;
  return (
    <div className="mt-2 text-xs" data-testid="embed-changed-files">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        data-scroll-anchor-ignore
        className="flex min-h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => {
          setExpanded(!expanded);
          syncTimelineLayout();
        }}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-90")}
        />
        <span className="truncate">
          {gt(
            "{count, plural, one {{formattedCount} changed file} other {{formattedCount} changed files}}",
            { count: totals.count, formattedCount: totals.count.toLocaleString() },
          )}
        </span>
        {totals.additions + totals.deletions > 0 ? (
          <DiffStatLabel
            additions={totals.additions}
            deletions={totals.deletions}
            layout="inline"
            className="shrink-0"
          />
        ) : null}
      </button>
      {expanded ? (
        <ul id={listId} className="max-h-60 overflow-y-auto ps-5 pt-1">
          {rootFiles.map((file) => (
            <li key={file.path} className="flex min-w-0 items-center gap-2 py-0.5">
              <span className="min-w-0 flex-1 font-mono text-2xs break-all">{file.path}</span>
              {file.additions + file.deletions > 0 ? (
                <DiffStatLabel
                  additions={file.additions}
                  deletions={file.deletions}
                  layout="inline"
                  className="shrink-0 text-3xs"
                />
              ) : null}
            </li>
          ))}
          {hiddenCount > 0 ? (
            <li className="py-0.5 text-muted-foreground">
              {gt(
                "{count, plural, one {{formattedCount} more file} other {{formattedCount} more files}}",
                { count: hiddenCount, formattedCount: hiddenCount.toLocaleString() },
              )}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
