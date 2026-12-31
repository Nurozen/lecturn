import type { StaveProjectInfo, StaveRepoEntry } from "@lecturn/contracts";
import { msg } from "gt-react";
import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "@lecturn/shared/path";

import type { MessageResolver } from "../../i18n/messages";

/** Compare manifest-relative repo paths with the absolute primary Git target. */
function repoPathForComparison(path: string, workspaceRoot: string): string {
  const absolute = path.startsWith("/") || isWindowsAbsolutePath(path);
  const joined = absolute ? path : `${workspaceRoot}/${path}`;
  const normalized = normalizeProjectPathForComparison(joined);
  const separator = isWindowsAbsolutePath(normalized) ? "\\" : "/";
  const segments: string[] = [];
  for (const segment of normalized.split(separator)) {
    if (segment === ".") continue;
    if (!segment && segments.some((part) => part.length > 0)) continue;
    if (segment === ".." && segments.length > 1) segments.pop();
    else segments.push(segment);
  }
  return segments.join(separator);
}

/** Present the whole Stave workspace and all of its editable Git targets. */
export function describeStaveWorkspace(
  project:
    | { readonly workspaceRoot: string; readonly stave?: StaveProjectInfo | null | undefined }
    | null
    | undefined,
  resolve: MessageResolver,
): {
  label: string;
  title: string;
  primaryRepoName: string | null;
  primaryRepoPath: string | null;
  editableRepos: readonly StaveRepoEntry[];
  referenceRepos: readonly StaveRepoEntry[];
  workspaceRoot: string;
} | null {
  const stave = project?.stave;
  if (!project || !stave) return null;

  const editableRepos = stave.repos.filter((repo) => repo.mode === "edit");
  const referenceRepos = stave.repos.filter((repo) => repo.mode === "reference");
  const editableNames = editableRepos.map((repo) => repo.name).join(", ");
  const kind =
    stave.isSaga || stave.kind === "saga"
      ? resolve(msg("Stave saga"))
      : resolve(msg("Stave space"));
  const count = editableRepos.length
    ? resolve(
        msg("{count, plural, one {{count} editable repo} other {{count} editable repos}}", {
          count: editableRepos.length,
        }),
      )
    : referenceRepos.length
      ? resolve(
          msg("{count, plural, one {{count} reference} other {{count} references}}", {
            count: referenceRepos.length,
            $context: "repositories a Stave space may read but not edit",
          }),
        )
      : null;
  const primaryPath = stave.primaryRepoPath;
  const primaryRepo = primaryPath
    ? editableRepos.find(
        (repo) =>
          repoPathForComparison(repo.path, project.workspaceRoot) ===
          repoPathForComparison(primaryPath, project.workspaceRoot),
      )
    : undefined;

  return {
    label: count ? `${kind} · ${count}` : kind,
    title: [
      resolve(msg("Workspace: {path}", { path: project.workspaceRoot })),
      editableNames
        ? resolve(msg("Editable repos: {repos}", { repos: editableNames }))
        : resolve(msg("Editable repos: None")),
      ...(referenceRepos.length
        ? [
            resolve(
              msg("References: {repos}", {
                repos: referenceRepos.map((repo) => repo.name).join(", "),
              }),
            ),
          ]
        : []),
      editableNames
        ? resolve(msg("Git targets: {repos}", { repos: editableNames }))
        : resolve(msg("Git targets: None")),
    ].join("\n"),
    primaryRepoName: primaryRepo?.name ?? null,
    primaryRepoPath: primaryPath ?? null,
    editableRepos,
    referenceRepos,
    workspaceRoot: project.workspaceRoot,
  };
}
