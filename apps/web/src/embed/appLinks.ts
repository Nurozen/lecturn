import type { ProjectId, ScopedThreadRef } from "@lecturn/contracts";

import { isGuestPage } from "../guestPage";
import { useEmbedPresentation, type EmbedPresentation } from "./EmbedPresentationContext";

/** Where the embed shows a thread of `threadProjectId`; null outside the embedded project. */
function embedThreadLocation(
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

/** Whether this view can link to the app's own pages, such as settings. Embeds and guests cannot. */
export function useAppPagesLinkable(): boolean {
  return useEmbedPresentation() === null && !isGuestPage();
}

/** Resolves where a thread link leads from this view; null means show plain text. */
export function useThreadLocation() {
  const embed = useEmbedPresentation();
  return (threadRef: ScopedThreadRef, threadProjectId: ProjectId | null) => {
    if (embed !== null) return embedThreadLocation(embed, threadRef, threadProjectId);
    if (isGuestPage()) return null;
    const { environmentId, threadId } = threadRef;
    return { to: "/$environmentId/$threadId" as const, params: { environmentId, threadId } };
  };
}
