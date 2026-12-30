import { msg } from "gt-react";
import { m, type MessageResolver } from "./i18n/messages";

const DISCONNECTED_COMPOSER_PLACEHOLDER = msg("Ask for changes, send follow-ups, or attach images");

export const DEFAULT_COMPOSER_PLACEHOLDER = msg(
  "Ask anything, @tag files/folders, $use skills, or / for commands",
);

/**
 * The composer's prompt while nothing asks the user for anything. A thread with no provider
 * session yet (a copied or imported one) reads as "disconnected" here, though it is as idle as any
 * other, so an embed host's placeholder replaces that prompt too.
 */
export function idleComposerPlaceholder(
  input: {
    readonly hostPlaceholder: string | null;
    readonly hasSession: boolean;
    readonly resting: boolean;
    readonly canAttach: boolean;
  },
  resolve: MessageResolver = m,
): string {
  if (input.hostPlaceholder !== null) return input.hostPlaceholder;
  if (!input.hasSession) return resolve(DISCONNECTED_COMPOSER_PLACEHOLDER);
  if (!input.resting) return resolve(DEFAULT_COMPOSER_PLACEHOLDER);
  return input.canAttach
    ? resolve(msg("Ask for changes, send follow-ups, or attach files"))
    : resolve(msg("Ask for changes or send a follow-up"));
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
