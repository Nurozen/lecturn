// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it } from "@effect/vitest";

import { buildCodexAdditionalContext } from "../../apps/server/src/provider/CodexDeveloperInstructions.ts";
import { hasCodexRuntimeContext, isLecturnCodexContext } from "./codex-context.ts";
import { buildCodexBase } from "./run.ts";

const runtime = { model: "gpt-6.1-sol" };
const message = (role: string, text: string) => ({
  type: "message",
  role,
  content: [{ type: "input_text", text }],
});

it("knows every context entry the server gives Codex", () => {
  for (const context of [
    buildCodexAdditionalContext(runtime, { browser: true, device: true }),
    buildCodexAdditionalContext(runtime, true, ["Watch the release."]),
  ])
    for (const key of Object.keys(context))
      expect(isLecturnCodexContext(`<${key}>`), key).toBe(true);
  expect(isLecturnCodexContext("<environment_context>")).toBe(false);
  expect(hasCodexRuntimeContext("<t3_code_runtime></t3_code_runtime>")).toBe(true);
});

it("builds a run from a capture that trim-capture wrote", () => {
  using directory = NodeFS.mkdtempDisposableSync(
    NodePath.join(NodeOS.tmpdir(), "lecturn-trim-capture-"),
  );
  const capture = NodePath.join(directory.path, "capture.json");
  const template = NodePath.join(directory.path, "codex.json.gz");
  const context = Object.keys(buildCodexAdditionalContext(runtime));
  NodeFS.writeFileSync(
    capture,
    JSON.stringify({
      request: {
        provider_native: {
          reasoning: { effort: "low" },
          instructions: "",
          text: {},
          tool_choice: "auto",
          input: [
            {
              type: "additional_tools",
              role: "developer",
              tools: [{ name: "functions", tools: [{ name: "exec", description: "" }] }],
            },
            message("user", "<environment_context><cwd>/home/user/app</cwd></environment_context>"),
            ...context.map((key) => message("developer", `<${key}>captured text</${key}>`)),
          ],
        },
      },
    }),
  );
  NodeChildProcess.execFileSync(process.execPath, [
    NodePath.join(import.meta.dirname, "trim-capture.ts"),
    "codex",
    capture,
    template,
  ]);

  const trimmed = NodeZlib.gunzipSync(NodeFS.readFileSync(template)).toString();
  expect(trimmed).not.toContain("captured text");
  const base = buildCodexBase(JSON.parse(trimmed).request.provider_native, {
    model: "gpt-6.1-sol",
    keepUserInstructions: false,
  });
  const sent = JSON.stringify(base.codex);
  for (const key of context) expect(sent.split(`<${key}>`), key).toHaveLength(2);
});
