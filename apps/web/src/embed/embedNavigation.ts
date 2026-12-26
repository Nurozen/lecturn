import { scopeThreadRef } from "@lecturn/client-runtime/environment";
import { EnvironmentId, ThreadId, type ProjectId, type ScopedThreadRef } from "@lecturn/contracts";
import { useNavigate } from "@tanstack/react-router";

import { readThreadShell } from "../state/entities";
import { useEmbedPresentation, type EmbedPresentation } from "./EmbedPresentationContext";

type Navigate = ReturnType<typeof useNavigate>;

export type EmbedNavigationTarget =
  | { readonly kind: "thread"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "project" };

/**
 * Where a navigation meant for the full app lands inside the embed. Threads stay threads, and the
 * app's home and project pages become the embedded project. Everything else (drafts, settings)
 * has no embed route, so it goes nowhere rather than leaving the embed.
 */
export function embedNavigationTarget(options: {
  readonly to?: unknown;
  readonly params?: unknown;
}): EmbedNavigationTarget | null {
  if (options.to === "/" || options.to === "/projects/$projectKey") return { kind: "project" };
  if (options.to !== "/$environmentId/$threadId") return null;
  const param = (name: string): unknown =>
    typeof options.params === "object" && options.params !== null
      ? Reflect.get(options.params, name)
      : undefined;
  const environmentId = param("environmentId");
  const threadId = param("threadId");
  if (typeof environmentId !== "string" || typeof threadId !== "string" || threadId === "") {
    return null;
  }
  return {
    kind: "thread",
    threadRef: scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)),
  };
}

/** Where the embed shows a thread of `threadProjectId`; null outside the embedded project. */
export function embedThreadLocation(
  { projectRef }: EmbedPresentation,
  threadRef: ScopedThreadRef,
  threadProjectId: ProjectId | null,
) {
  const { environmentId, projectId } = projectRef;
  if (threadRef.environmentId !== environmentId || threadProjectId !== projectId) return null;
  return {
    to: "/embed/$environmentId/$projectId/$threadId" as const,
    params: { environmentId, projectId, threadId: threadRef.threadId },
  };
}

type EmbedNavigateOptions = Pick<
  Parameters<Navigate>[0],
  "hash" | "state" | "resetScroll" | "replace"
> & { readonly to?: unknown; readonly params?: unknown };

function navigateInEmbed(
  navigate: Navigate,
  presentation: EmbedPresentation,
  options: EmbedNavigateOptions,
) {
  const target = embedNavigationTarget(options);
  if (target === null) return Promise.resolve();
  const { environmentId, projectId } = presentation.projectRef;
  const replace = options.replace === true;
  if (target.kind === "project") {
    return navigate({
      to: "/embed/$environmentId/$projectId",
      params: { environmentId, projectId },
      replace,
    });
  }
  // A thread started from the embed may have no shell yet, so an unknown one counts as its own.
  const threadProjectId = readThreadShell(target.threadRef)?.projectId ?? projectId;
  const location = embedThreadLocation(presentation, target.threadRef, threadProjectId);
  if (location === null) return Promise.resolve();
  // A citation is in the hash, and its state makes the thread scroll to it.
  const { hash, state, resetScroll } = options;
  return navigate({
    ...location,
    replace,
    ...(hash === undefined ? {} : { hash }),
    ...(state === undefined ? {} : { state }),
    ...(resetScroll === undefined ? {} : { resetScroll }),
  });
}

/** `useNavigate`, except that under /embed it keeps the view inside the embedded project. */
export function useEmbedAwareNavigate(): Navigate {
  const navigate = useNavigate();
  const presentation = useEmbedPresentation();
  if (presentation === null) return navigate;
  return ((options: EmbedNavigateOptions) =>
    navigateInEmbed(navigate, presentation, options)) as Navigate;
}
