import "@lecturn/client-runtime/assembly-highlighting";
import {
  getSharedHighlighter,
  setCustomExtension,
  type DiffsHighlighter,
  type HighlighterTypes,
  type SupportedLanguages,
} from "@pierre/diffs";

import { DIFF_THEME_NAMES } from "./diffRendering";

// Highlights has no lexer for these dialects, so they use their base language's.
setCustomExtension("luau", "lua");
setCustomExtension("xsl", "xml");
setCustomExtension("xslt", "xml");

/**
 * Highlights' hand-written WASM lexers tokenize large files 10-40x faster than
 * Shiki and never backtrack like Shiki's JS regex engine. Only one highlighter
 * type can be active per thread, so every creation site must pass this value.
 */
export const PREFERRED_HIGHLIGHTER: HighlighterTypes = "highlights";

const FAILED_LOAD_RETRY_DELAY_MS = 5_000;

const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

/** Draws a language without a lexer as plain text, so a rejection always means a failed load. */
export function getSyntaxHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const load = () =>
    getSharedHighlighter({
      // Every palette, so toggling the New design never needs a new highlighter.
      themes: Object.values(DIFF_THEME_NAMES),
      langs: [language as SupportedLanguages],
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
    });
  // Try twice before failing: code already drawn as plain text stays plain until it mounts again.
  const promise = load().catch(load);
  highlighterPromiseCache.set(language, promise);
  // `use` needs the same promise on every render, so a failure is kept until the next try is due.
  promise.catch(() => {
    setTimeout(() => highlighterPromiseCache.delete(language), FAILED_LOAD_RETRY_DELAY_MS);
  });
  return promise;
}
