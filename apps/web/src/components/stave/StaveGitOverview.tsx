import { T, useGT } from "gt-react";
import { useState } from "react";
import {
  type ProjectGitTarget,
  resolveRepositoryPullRequestSelector,
} from "@lecturn/client-runtime/state/projectGit";
import { sourceControlClients } from "@lecturn/client-runtime/source-control-clients";
import {
  type SourceControlProviderKind,
  type OrchestrationProjectShell,
  type ScopedThreadRef,
} from "@lecturn/contracts";
import { GitBranchIcon, RefreshCwIcon } from "lucide-react";
import type { DraftId } from "~/composerDraftStore";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import GitActionsControl from "../GitActionsControl";
import { BranchToolbarBranchSelector } from "../BranchToolbarBranchSelector";
import { useStaveGitSelection } from "./staveGitSelection";

export interface StavePullRequestTarget {
  readonly repository: string;
  readonly host?: string;
}

interface Props {
  project: OrchestrationProjectShell;
  threadRef: ScopedThreadRef;
  draftId?: DraftId;
  onOpenDiff: () => void;
  onOpenPullRequest?: (number: number, target?: StavePullRequestTarget) => void;
}

function RepoRow({
  target,
  selected,
  onSelect,
  onInspect,
  threadRef,
  project,
  draftId,
  onOpenPullRequest,
}: Props & {
  target: ProjectGitTarget;
  selected: boolean;
  onSelect: () => void;
  onInspect: () => void;
}) {
  const gt = useGT();
  const status = useEnvironmentQuery(
    vcsEnvironment.status({
      environmentId: threadRef.environmentId,
      input: { cwd: target.cwd },
    }),
  );
  const data = status.data;
  const identity = target.repositoryIdentity;
  const repository = resolveRepositoryPullRequestSelector(identity);
  const repositoryTarget =
    identity && repository
      ? {
          repository,
          host: sourceControlClients.changeRequestHost(
            identity,
            identity.provider as SourceControlProviderKind,
          ),
        }
      : undefined;
  const editable = target.mode === "edit" && project.stave?.state !== "archived";
  const conflicts = data?.workingTree.files.filter((file) => file.conflicted).length ?? 0;
  const staged = data?.workingTree.files.filter((file) => file.staged).length ?? 0;
  return (
    <section
      className="rounded-lg border border-border/70"
      aria-label={gt("{repo} repository", { repo: target.repoName })}
    >
      <button
        type="button"
        data-lecturn-hover
        aria-expanded={selected}
        onClick={onSelect}
        className="flex w-full flex-col gap-2 rounded-lg px-4 py-3 text-left focus-visible:outline-ring"
      >
        <span className="flex w-full items-center justify-between gap-3">
          <span className="font-medium">{target.repoName}</span>
          <span className="text-xs text-muted-foreground">
            {target.mode === "reference"
              ? gt("Reference · read only", { $context: "mode of a repository in a Stave space" })
              : gt("Editable", { $context: "mode of a repository in a Stave space" })}
          </span>
        </span>
        <span className="break-all font-mono text-xs text-muted-foreground">{target.cwd}</span>
        {status.error ? (
          <span className="text-xs text-error">{status.error}</span>
        ) : !data ? (
          <span className="text-xs text-muted-foreground">
            <T>Loading repository…</T>
          </span>
        ) : !data.isRepo ? (
          <span className="text-xs text-error">
            <T>Repository unavailable</T>
          </span>
        ) : (
          <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <GitBranchIcon className="size-3" />
              {data.refName ?? gt("Detached HEAD")}
            </span>
            <span>
              {data.workingTree.files.length
                ? gt("{count, plural, one {{count} changed files} other {{count} changed files}}", {
                    count: data.workingTree.files.length,
                  })
                : gt("Clean", { $context: "git working tree without changes" })}
            </span>
            <span>
              {gt("↑ {ahead} ahead · ↓ {behind} behind", {
                ahead: data.aheadCount,
                behind: data.behindCount,
                $context: "commits compared with the upstream branch",
              })}
            </span>
            {staged > 0 ? (
              <span>
                {gt("{count, plural, one {{count} staged} other {{count} staged}}", {
                  count: staged,
                  $context: "count of staged files",
                })}
              </span>
            ) : null}
            {conflicts > 0 ? (
              <span className="text-error">
                {gt("{count, plural, one {{count} conflicts} other {{count} conflicts}}", {
                  count: conflicts,
                })}
              </span>
            ) : null}
            {data.pr ? (
              <span>
                {gt(
                  "{state, select, open {PR #{number} · open} closed {PR #{number} · closed} merged {PR #{number} · merged} other {PR #{number} · {state}}}",
                  { state: data.pr.state, number: data.pr.number },
                )}
              </span>
            ) : null}
          </span>
        )}
      </button>
      {selected ? (
        <div className="space-y-3 border-t border-border/70 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => status.refresh()}
              aria-label={gt("Refresh {repo}", { repo: target.repoName })}
            >
              <RefreshCwIcon className="size-3.5" /> <T>Refresh</T>
            </Button>
            <Button size="sm" variant="outline" onClick={onInspect}>
              <T>Inspect changes</T>
            </Button>
            {data?.pr && repositoryTarget && onOpenPullRequest ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onOpenPullRequest(data.pr!.number, repositoryTarget)}
              >
                <PullRequestGlyph.pullRequest className="size-3.5" />
                {gt("PR #{number}", { number: data.pr.number })}
              </Button>
            ) : null}
            {editable && data?.isRepo ? (
              <>
                <BranchToolbarBranchSelector
                  repoTarget={target}
                  environmentId={threadRef.environmentId}
                  threadId={threadRef.threadId}
                  {...(draftId ? { draftId } : {})}
                  envLocked
                  startFromOrigin={false}
                  onStartFromOriginChange={() => {}}
                />
                <GitActionsControl
                  key={target.key}
                  displayMode="toolbar"
                  gitCwd={target.cwd}
                  name={target.repoName}
                  activeThreadRef={threadRef}
                  syncThreadBranch={false}
                  {...(draftId ? { draftId } : {})}
                />
              </>
            ) : null}
          </div>
          {editable && data?.workingTree.files.length ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Choose files in Commit to stage and commit only those changes in this repository.
              </T>
            </p>
          ) : null}
          {data?.workingTree.files.length ? (
            <ul className="max-h-48 space-y-1 overflow-auto font-mono text-xs">
              {data.workingTree.files.map((file) => (
                <li key={file.path} className="flex flex-wrap justify-between gap-2">
                  <span className="break-all">{file.path}</span>
                  <span className="text-muted-foreground">
                    {[
                      ...(file.conflicted ? [gt("Conflict", { $context: "git file state" })] : []),
                      ...(file.staged ? [gt("Staged", { $context: "git file state" })] : []),
                      ...(file.unstaged ? [gt("Unstaged", { $context: "git file state" })] : []),
                      `+${file.insertions} −${file.deletions}`,
                    ].join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {target.mode === "reference" ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Reference repositories are available for inspection. Git write actions are disabled.
              </T>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function StaveGitOverview(props: Props) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const selection = useStaveGitSelection(props.threadRef.environmentId, props.project);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <GitBranchIcon className="size-4" />
        <T>Space Git</T>{" "}
        <span className="text-muted-foreground">
          {selection.targets.filter((target) => target.mode === "edit").length}
        </span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{gt("Git in {project}", { project: props.project.title })}</DialogTitle>
            <DialogDescription>
              <T>
                Repositories share this space. Each commit, branch, and pull request belongs to its
                repository.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              {open
                ? selection.targets.map((target) => (
                    <RepoRow
                      key={target.key}
                      {...props}
                      target={target}
                      selected={selection.selected?.key === target.key}
                      onSelect={() => selection.select(target.key)}
                      onInspect={() => {
                        selection.select(target.key);
                        setOpen(false);
                        props.onOpenDiff();
                      }}
                      {...(props.onOpenPullRequest
                        ? {
                            onOpenPullRequest: (
                              number: number,
                              repository?: StavePullRequestTarget,
                            ) => {
                              setOpen(false);
                              props.onOpenPullRequest?.(number, repository);
                            },
                          }
                        : {})}
                    />
                  ))
                : null}
              {selection.targets.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>This space has no repositories.</T>
                </p>
              ) : null}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
