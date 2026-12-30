import { msg, T, useGT, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { useSettingsAccountGlass } from "./useSettingsAccountGlass";
import { staveRpcErrorMessage } from "@lecturn/client-runtime/errors";
import type { EnvironmentId, StaveProjectInfo, StaveSpaceStatus } from "@lecturn/contracts";
import { RefreshCwIcon } from "lucide-react";

import { useStaveFeatureAvailable, useStaveSpaceStatus } from "../../state/stave";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { StaveSagaActions, StaveSpaceMembership } from "../stave/StaveSagaActions";
import { StaveMemoryProviderSupport, StaveCompatibilityNotice } from "../stave/StaveCompatibility";
import { staveMemoryConfigurationText } from "../stave/staveCompatibility.logic";
import { StaveSpaceActions } from "../stave/StaveSpaceActions";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { formatStaveRepoStatus } from "./StaveProjectSection.logic";

/**
 * Stave owns everything here; edits go through the CLI. Manifest rows always render; live
 * drift/memory columns from `stave.spaceStatus` appear once the probe answers, and a failed
 * probe is reported inline rather than replacing the view.
 */
export function StaveProjectSection({
  stave,
  environmentId,
  workspaceRoot,
}: {
  stave: StaveProjectInfo;
  environmentId: EnvironmentId;
  workspaceRoot: string;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const glass = useSettingsAccountGlass(environmentId);
  const { available, status } = useStaveFeatureAvailable(environmentId);
  const live = useStaveSpaceStatus({
    environmentId,
    workspaceRoot,
    enabled: available && stave.state !== "archived",
  });
  const kind = stave.isSaga || stave.kind === "saga" ? "saga" : (stave.kind ?? "space");
  const archived = stave.state === "archived";
  const liveRepoByName = new Map(
    live.data?.repos.map((repo) => [`${repo.mode}:${repo.name}`, repo]) ?? [],
  );
  const liveMemoryByName = new Map(
    live.data?.memories.map((memory) => [memory.name, memory]) ?? [],
  );
  const showLive = available && live.data !== null;
  const repoHeader = [
    gt("Name"),
    gt("Mode", { $context: "how Stave manages a repo" }),
    gt("Branch", { $context: "git branch" }),
    gt("Base", { $context: "git base branch" }),
    gt("Ref", { $context: "git ref" }),
  ];
  const memoryHeader = [
    gt("Name"),
    gt("Provider"),
    gt("Ownership", { $context: "whether a space owns a memory store" }),
  ];
  return (
    <SettingsSection
      {...glass}
      className="lecturn-account-surface lecturn-project-settings"
      title={kind === "saga" ? gt("Stave saga") : gt("Stave space")}
      headerAction={available ? <LiveStatusAction live={live} /> : null}
    >
      {available && live.error !== null ? (
        <p className="px-3 py-3 text-xs leading-relaxed text-muted-foreground sm:px-4">
          {staveRpcErrorMessage(live.error, resolveMessage) ??
            (live.error instanceof Error ? live.error.message : gt("Live status unavailable."))}
        </p>
      ) : null}
      <div className="px-3 py-3 sm:px-4">
        <StaveCompatibilityNotice status={status.data} />
      </div>
      <SettingsRow
        title={gt("Space id")}
        control={<ManifestValue>{stave.spaceId}</ManifestValue>}
      />
      <SettingsRow title={gt("Kind")} control={<ManifestValue>{kind}</ManifestValue>} />
      <SettingsRow
        title={gt("State", { $context: "whether a Stave space is live or archived" })}
        control={
          <span className="inline-flex items-center gap-2">
            <Badge variant={archived ? "warning" : "success"}>
              {archived
                ? gt("Archived", { $context: "project state" })
                : gt("Live", { $context: "Stave space state" })}
            </Badge>
            {stave.archiveBasename ? <ManifestValue>{stave.archiveBasename}</ManifestValue> : null}
          </span>
        }
      />
      {stave.memberOf ? (
        <SettingsRow
          title={gt("Member of")}
          control={<ManifestValue>{stave.memberOf}</ManifestValue>}
        />
      ) : null}
      <SettingsRow
        title={gt("Repos")}
        description={
          stave.repos.length === 0
            ? gt("No repos are listed in this space's manifest.")
            : gt("Repos checked out into this space and the mode Stave manages them in.")
        }
      >
        {stave.repos.length > 0 ? (
          <ManifestTable
            header={showLive ? [...repoHeader, gt("Status")] : repoHeader}
            rows={stave.repos.map((repo) => {
              const cells: ManifestCell[] = [
                repo.name,
                repo.mode,
                repo.branch ?? null,
                repo.base ?? null,
                repo.ref ?? null,
              ];
              if (showLive)
                cells.push(
                  repoStatusCell(liveRepoByName.get(`${repo.mode}:${repo.name}`), resolveMessage),
                );
              return cells;
            })}
          />
        ) : null}
      </SettingsRow>
      <SettingsRow
        title={gt("Memories")}
        description={
          stave.memories.length === 0
            ? gt("No memories are attached to this space.")
            : gt("Memory stores this space owns or has attached.")
        }
      >
        {stave.memories.length > 0 ? (
          <ManifestTable
            header={
              showLive
                ? [...memoryHeader, gt("State", { $context: "state of a memory store" })]
                : memoryHeader
            }
            rows={stave.memories.map((memory) => {
              const cells: ManifestCell[] = [
                memory.name,
                memory.provider,
                memory.owned
                  ? gt("owned", { $context: "memory store" })
                  : gt("attached", { $context: "memory store" }),
              ];
              if (showLive) cells.push(liveMemoryByName.get(memory.name)?.state ?? null);
              return cells;
            })}
          />
        ) : null}
      </SettingsRow>
      {stave.memories.some((memory) => memory.provider === "marmot") ? (
        <SettingsRow
          title={gt("Provider memory")}
          description={
            archived
              ? gt(
                  "Restore this space from New project → Stave before starting a provider session with its memory.",
                )
              : !available
                ? gt("Enable Stave with a runnable binary to inspect memory wiring.")
                : staveMemoryConfigurationText(live.data?.memoryWiring, resolveMessage)
          }
        >
          <div className="pb-3">
            <StaveMemoryProviderSupport providers={status.data?.memoryWiringProviders} />
          </div>
        </SettingsRow>
      ) : null}
      {/* Sibling keys must stay distinct: a duplicate made React remount the saga
          editor on every render and orphan the old copy, open dialog included. */}
      {available && (stave.isSaga || stave.kind === "saga") ? (
        <StaveSagaActions
          key={`${environmentId}:${workspaceRoot}:${stave.createdAt}:saga`}
          environmentId={environmentId}
          sagaRoot={workspaceRoot}
          stave={stave}
        />
      ) : null}
      {available && !stave.isSaga && stave.kind !== "saga" ? (
        <StaveSpaceMembership
          key={`${environmentId}:${workspaceRoot}:${stave.createdAt}:membership`}
          environmentId={environmentId}
          workspaceRoot={workspaceRoot}
          stave={stave}
        />
      ) : null}
      {available && (!archived || kind !== "saga") ? (
        <StaveSpaceActions
          key={`${environmentId}:${workspaceRoot}:${stave.createdAt ?? "legacy"}:actions`}
          environmentId={environmentId}
          workspaceRoot={workspaceRoot}
          stave={stave}
          onFinished={live.refresh}
        />
      ) : null}
    </SettingsSection>
  );
}

function repoStatusCell(
  repo: StaveSpaceStatus["repos"][number] | undefined,
  resolve: MessageResolver,
): ManifestCell {
  if (repo === undefined) return null;
  if (!repo.exists)
    return {
      text: resolve(msg("missing", { $context: "a repo has no checkout on disk" })),
      tone: "warning",
    };
  return formatStaveRepoStatus(repo, resolve);
}

// Section header slot: pending text while the probe runs, otherwise a
// freshness caption and a manual re-probe.
function LiveStatusAction({ live }: { live: ReturnType<typeof useStaveSpaceStatus> }) {
  const gt = useGT();
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      {live.isPending ? gt("Checking…") : live.data !== null ? gt("Live status") : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={live.isPending}
              onClick={live.refresh}
              aria-label={gt("Refresh live status")}
            >
              <RefreshCwIcon />
            </Button>
          }
        />
        <TooltipPopup side="top">
          <T>Refresh live status</T>
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}

function ManifestValue({ children }: { children: string }) {
  return (
    <span className="max-w-[20rem] break-all font-mono text-xs text-muted-foreground">
      {children}
    </span>
  );
}

type ManifestCell = string | null | { text: string; tone: "warning" };

function cellText(cell: ManifestCell): string | null {
  return typeof cell === "string" || cell === null ? cell : cell.text;
}

// Hand-rolled rows: a plain grid matches the surrounding SettingsRow rhythm
// without pulling in a table component for a handful of read-only values.
function ManifestTable({
  header,
  rows,
}: {
  header: ReadonlyArray<string>;
  rows: ReadonlyArray<ReadonlyArray<ManifestCell>>;
}) {
  const columns = `repeat(${header.length}, minmax(0, 1fr))`;
  return (
    <div className="lecturn-glass-panel mb-3 mt-2 overflow-x-auto rounded-xl border border-border/40 text-xs">
      <div
        className="grid gap-3 border-b border-border/60 bg-muted/40 px-3 py-2.5 font-medium text-muted-foreground"
        style={{ gridTemplateColumns: columns }}
      >
        {header.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      {rows.map((row) => (
        <div
          key={row.map((cell) => cellText(cell) ?? "").join(" ")}
          className="grid gap-3 px-3 py-2.5 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-border/40"
          style={{ gridTemplateColumns: columns }}
        >
          {row.map((cell, cellIndex) => (
            <span
              key={header[cellIndex]}
              className={
                cell === null
                  ? "text-muted-foreground/60"
                  : typeof cell === "string"
                    ? "break-all font-mono text-foreground"
                    : "break-all font-mono text-warning-foreground"
              }
            >
              {cellText(cell) ?? "-"}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
