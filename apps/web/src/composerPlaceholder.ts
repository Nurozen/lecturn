import { msg } from "gt-react";
import { m, type MessageResolver } from "./i18n/messages";

export const DEFAULT_COMPOSER_PLACEHOLDER = msg("Ask anything. @ files, $ skills, / commands");

/**
 * The composer's prompt while nothing asks the user for anything. An embed host's placeholder
 * replaces it on every idle thread, one with no provider session yet (a copied or imported one)
 * included.
 */
export function idleComposerPlaceholder(
  hostPlaceholder: string | null,
  resolve: MessageResolver = m,
): string {
  return hostPlaceholder ?? resolve(DEFAULT_COMPOSER_PLACEHOLDER);
}

/**
 * Lecturn: a Squire's home thread prompts with what it is for. Null is any other thread,
 * or a Squire the snapshot does not list yet.
 */
export function squireComposerPlaceholder(
  squire: { readonly name: string; readonly role: "lead" | "squire" } | null,
  resolve: MessageResolver = m,
): string | null {
  if (squire === null) return null;
  return squire.role === "lead"
    ? resolve(msg("Ask the Lead to route a task or check on your Squires…"))
    : resolve(msg("Ask {name} about anything it watches…", { name: squire.name }));
}
