/**
 * Lecturn's own messages in a Codex capture. Codex wraps each `buildCodexAdditionalContext` entry
 * in a tag named after its key. The committed template was captured upstream, so it keeps that name.
 */
const CONTEXT_TAG = /<(?:lecturn_(?:runtime|tools|orchestration_\d+|squire_\d+)|t3_code_\w+)>/;
const RUNTIME_TAG = /<(?:lecturn|t3_code)_runtime>/;

/** The slot trim-capture.ts leaves where run.ts puts the current text. */
export const CODEX_RUNTIME_SLOT = "<lecturn_runtime></lecturn_runtime>";
export const isLecturnCodexContext = (text: string) => CONTEXT_TAG.test(text);
export const hasCodexRuntimeContext = (text: string) => RUNTIME_TAG.test(text);
