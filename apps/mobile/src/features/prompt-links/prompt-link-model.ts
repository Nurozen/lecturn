import { findPromptLinkProjects } from "@lecturn/client-runtime/prompt-links";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/shell";
import type { PromptLinkRepository } from "@lecturn/shared/promptLinks";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

import { listedProjects } from "../../state/listed-entities";

const PROMPT_LINK_PARAM_KEYS = ["prompt", "repo", "pr", "provider", "model"] as const;

type RouteParams = Readonly<Record<string, unknown>> | undefined;

export function promptLinkSearchFromParams(
  params: RouteParams,
  keys: ReadonlyArray<string> = PROMPT_LINK_PARAM_KEYS,
): string | null {
  const search = new URLSearchParams();
  for (const key of keys) {
    const raw = params?.[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string") search.set(key, value);
  }
  return search.size > 0 ? search.toString() : null;
}

export function withoutPromptLinkParams(params: object | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params ?? {}).filter(
      ([key]) => !(PROMPT_LINK_PARAM_KEYS as ReadonlyArray<string>).includes(key),
    ),
  );
}

export function promptLinkNotice(
  input: {
    readonly hiddenCharacters: number;
    readonly modelUnavailable?: boolean;
    readonly pullRequestUnavailable?: number | null;
  },
  resolve: MessageResolver = m,
): string {
  return [
    input.hiddenCharacters > 0
      ? resolve(
          msg(
            "This prompt had hidden characters, it may be malicious. They were removed. Read it before you send.",
          ),
        )
      : resolve(msg("This prompt came from a link. Read it before you send.")),
    input.modelUnavailable
      ? resolve(msg("The requested model is not available, so your default is used."))
      : null,
    input.pullRequestUnavailable != null
      ? resolve(
          msg(
            "Pull request #{number} could not be loaded, so this task starts from your default branch.",
            { number: input.pullRequestUnavailable },
          ),
        )
      : null,
  ]
    .filter((line) => line !== null)
    .join("\n\n");
}

export function linkedThreadDraftAction(currentText: string, prompt: string) {
  if (currentText.trim().length === 0) return "fill" as const;
  return currentText === prompt ? ("keep" as const) : ("ask" as const);
}

export function promptLinkScratchEnvironmentId<Id extends string>(
  environmentIdsMostRecentFirst: ReadonlyArray<Id>,
  scratchEnvironmentIds: ReadonlyArray<Id>,
): Id | null {
  return (
    environmentIdsMostRecentFirst.find((id) => scratchEnvironmentIds.includes(id)) ??
    scratchEnvironmentIds[0] ??
    null
  );
}

export function latestThreadEnvironmentIds<Id extends string>(
  threads: ReadonlyArray<{ readonly environmentId: Id; readonly updatedAt: string }>,
): ReadonlyArray<Id> {
  const latest = new Map<Id, string>();
  for (const thread of threads) {
    if (thread.updatedAt > (latest.get(thread.environmentId) ?? "")) {
      latest.set(thread.environmentId, thread.updatedAt);
    }
  }
  return Array.from(latest.keys()).sort((left, right) =>
    (latest.get(right) ?? "").localeCompare(latest.get(left) ?? ""),
  );
}

export const promptLinkRepositoryName = (repository: PromptLinkRepository) =>
  `${repository.owner}/${repository.name}`;

/**
 * The Threads tab's projects checked out from the link's repository, most recently active first.
 * App workspaces and archived Stave spaces are not offered by the picker, so a link never opens them.
 */
export function promptLinkProjects(
  projects: ReadonlyArray<EnvironmentProject>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  repository: PromptLinkRepository,
): EnvironmentProject[] {
  const lastActivity = new Map<string, string>();
  for (const thread of threads) {
    const key = `${thread.environmentId}:${thread.projectId}`;
    if (thread.updatedAt > (lastActivity.get(key) ?? "")) lastActivity.set(key, thread.updatedAt);
  }
  const activityOf = (project: EnvironmentProject) =>
    lastActivity.get(`${project.environmentId}:${project.id}`) ?? "";
  return findPromptLinkProjects(
    [...listedProjects(projects)].sort((left, right) =>
      activityOf(right).localeCompare(activityOf(left)),
    ),
    repository,
  );
}

/**
 * Advances a parsed link at each navigation state; `resolve` is the link to apply. The first
 * state after the parse must hold the link's screen. A link that never lands there, or whose
 * screen is left before its target is ready, is dropped so it cannot apply on a later visit.
 */
export function stepPendingPromptLink<Link>(
  link: Link,
  input: { readonly screenOnStack: boolean; readonly ready: boolean },
): { readonly pending: Link | null; readonly resolve: Link | null } {
  if (!input.screenOnStack) return { pending: null, resolve: null };
  if (input.ready) return { pending: null, resolve: link };
  return { pending: link, resolve: null };
}
