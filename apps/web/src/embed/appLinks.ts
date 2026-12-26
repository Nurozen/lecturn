import type { ProjectId, ScopedThreadRef } from "@lecturn/contracts";

import { isGuestPage } from "../guestPage";
import { useEmbedPresentation } from "./EmbedPresentationContext";
import { embedThreadLocation } from "./embedNavigation";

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
