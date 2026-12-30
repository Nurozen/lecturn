import {
  LECTURN_MCP_TOOL_NAMES,
  resolveLecturnMcpToolDefinition,
} from "@lecturn/shared/lecturnMcpToolPresentation";
import { describe, expect, it } from "@effect/vitest";

import { lecturnToolSentence } from "./lecturnToolSentences.ts";

describe("lecturnToolSentence", () => {
  // The table is keyed by the joined labels, so a label renamed on one side only
  // leaves that row in English in every language.
  it("finds a sentence for tools whose label names the product", () => {
    for (const tool of ["create_threads", "lecturn_thread_list", "lecturn_thread_update"]) {
      const definition = resolveLecturnMcpToolDefinition(tool);
      expect(definition, tool).not.toBeNull();
      expect(lecturnToolSentence(definition!.labels), tool).toBeDefined();
    }
  });

  it("has a sentence for every tool but those upstream has none for", () => {
    const missing = Array.from(LECTURN_MCP_TOOL_NAMES).filter(
      (tool) => !lecturnToolSentence(resolveLecturnMcpToolDefinition(tool)!.labels),
    );
    expect(missing).toEqual([
      "pull_request_read",
      "pull_request_list",
      "pull_request_create",
      "pull_request_update",
      "pull_request_respond",
      "pull_request_review",
      "ci_logs",
      "ci_rerun",
      "pull_request_merge",
      "lecturn_workflow",
      "lecturn_submit_output",
    ]);
  });
});
