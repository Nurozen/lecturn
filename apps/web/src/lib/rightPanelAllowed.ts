import { createContext, use } from "react";

import { useEmbedPresentation } from "../embed/EmbedPresentationContext";

/** Lecturn: a ChatView without the "right-panel" control (a Squire's home) provides `false`. */
export const RightPanelAllowedContext = createContext(true);

/** False where nothing draws the right panel, so a link must stay an ordinary link there. */
export function useRightPanelAllowed(): boolean {
  const allowed = use(RightPanelAllowedContext);
  return useEmbedPresentation() === null && allowed;
}
