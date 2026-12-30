import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpErrors from "effect-acp/errors";

import { type GithubCopilotSettings, type ModelSelection } from "@lecturn/contracts";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@lecturn/shared/git";
import { extractJsonObject } from "@lecturn/shared/schemaJson";

import { TextGenerationError } from "@lecturn/contracts";
import * as TextGenerationOperations from "@lecturn/provider-core/server/textGenerationOperations";
import * as TextGeneration from "./TextGeneration.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildPrContentPrompt,
  buildThreadTitlePrompt,
  buildWorkflowSummaryPrompt,
  normalizeWorkflowSummary,
} from "@lecturn/provider-core/server/textGenerationPrompts";
import {
  sanitizeCommitSubject,
  sanitizePrTitle,
} from "@lecturn/provider-core/server/textGenerationUtils";
import {
  applyCopilotModelSelection,
  COPILOT_TEXT_GENERATION_SPAWN_ARGS,
  makeCopilotAcpRuntime,
} from "../provider/acp/CopilotAcpSupport.ts";

const COPILOT_TIMEOUT_MS = 180_000;

const isTextGenerationError = Schema.is(TextGenerationError);

/**
 * Text generation over a fresh `copilot --acp` session per call. The agent cannot
 * ask the user questions, and any permission request is rejected, so a request
 * never blocks on a human.
 */
export const makeCopilotTextGeneration = Effect.fn("makeCopilotTextGeneration")(function* (
  copilotSettings: GithubCopilotSettings,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const random = yield* SecureRandom.SecureRandom;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;

  const runCopilotJson = Effect.fn("CopilotTextGeneration.runCopilotJson")(function* <
    S extends Schema.Top,
  >({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    modelSelection,
  }: {
    operation:
      | "generateCommitMessage"
      | "generatePrContent"
      | "generateBranchName"
      | "generateThreadTitle"
      | "generateWorkflowSummary"
      | "generateTranscriptionPostProcessing";
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    modelSelection: ModelSelection;
  }): Effect.fn.Return<S["Type"], TextGenerationError, S["DecodingServices"]> {
    return yield* Effect.gen(function* () {
      const inference = operation === "generateWorkflowSummary";
      const commandCwd = inference
        ? yield* fileSystem.makeTempDirectoryScoped({ prefix: "lecturn-workflow-inference-" }).pipe(
            Effect.mapError(
              (cause) =>
                new TextGenerationError({
                  operation,
                  detail: "Could not isolate workflow inference.",
                  cause,
                }),
            ),
          )
        : cwd;
      const usedToolRef = yield* Ref.make(false);
      const outputRef = yield* Ref.make("");
      const runtime = yield* makeCopilotAcpRuntime({
        copilotSettings,
        environment,
        args: COPILOT_TEXT_GENERATION_SPAWN_ARGS,
        childProcessSpawner: commandSpawner,
        cwd: commandCwd,
        clientInfo: { name: "lecturn-git-text", version: "0.0.0" },
      }).pipe(Effect.provideService(SecureRandom.SecureRandom, random));

      yield* runtime.handleRequestPermission((request) => {
        const rejectOptionId = request.options.find(
          (option) => option.kind === "reject_once",
        )?.optionId;
        return Effect.succeed({
          outcome:
            rejectOptionId === undefined
              ? ({ outcome: "cancelled" } as const)
              : { outcome: "selected" as const, optionId: rejectOptionId },
        });
      });
      yield* runtime.handleSessionUpdate((notification) => {
        const update = notification.update;
        if (
          inference &&
          (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")
        ) {
          return Ref.set(usedToolRef, true);
        }
        if (update.sessionUpdate !== "agent_message_chunk") {
          return Effect.void;
        }
        const content = update.content;
        if (content.type !== "text") {
          return Effect.void;
        }
        return Ref.update(outputRef, (current) => current + content.text);
      });

      const promptResult = yield* Effect.gen(function* () {
        const started = yield* runtime.start();
        const modelSelectionError = (cause: EffectAcpErrors.AcpError) =>
          new TextGenerationError({
            operation,
            detail: "Failed to set the GitHub Copilot model for text generation.",
            cause,
          });
        // Copilot CLI (ACP v1) advertises no model state, so the model goes through
        // session/set_model; an ACP v2 agent selects it through its model option.
        if (started.initializeResult.protocolVersion === 1) {
          yield* applyCopilotModelSelection({
            runtime,
            currentModelId: undefined,
            requestedModelId: modelSelection.model,
            mapError: modelSelectionError,
          });
        } else {
          const configOptions = yield* runtime.getConfigOptions;
          const modelOption = configOptions.find((option) => option.category === "model");
          // Copilot reports its default as the current model without having applied it.
          if (modelOption !== undefined) {
            yield* runtime
              .setConfigOption(modelOption.id, modelSelection.model, { resendCurrentValue: true })
              .pipe(Effect.mapError(modelSelectionError));
          }
        }

        return yield* runtime.prompt({
          prompt: [{ type: "text", text: prompt }],
        });
      }).pipe(
        Effect.timeoutOption(COPILOT_TIMEOUT_MS),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new TextGenerationError({
                  operation,
                  detail: "GitHub Copilot ACP request timed out.",
                }),
              ),
            onSome: (value) => Effect.succeed(value),
          }),
        ),
        Effect.mapError((cause: EffectAcpErrors.AcpError | TextGenerationError) =>
          isTextGenerationError(cause)
            ? cause
            : new TextGenerationError({
                operation,
                detail: "GitHub Copilot ACP request failed.",
                cause,
              }),
        ),
      );

      if (inference && (yield* Ref.get(usedToolRef))) {
        return yield* new TextGenerationError({
          operation,
          detail: "Workflow inference used a tool; the result was discarded.",
        });
      }
      const trimmed = (yield* Ref.get(outputRef)).trim();
      if (!trimmed) {
        return yield* new TextGenerationError({
          operation,
          detail:
            promptResult.stopReason === "cancelled"
              ? "GitHub Copilot ACP request was cancelled."
              : "GitHub Copilot returned empty output.",
        });
      }

      const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson));
      return yield* decodeOutput(extractJsonObject(trimmed)).pipe(
        Effect.catchTags({
          SchemaError: (cause) =>
            Effect.fail(
              new TextGenerationError({
                operation,
                detail: "GitHub Copilot returned invalid structured output.",
                cause,
              }),
            ),
        }),
      );
    }).pipe(
      Effect.mapError((cause) =>
        isTextGenerationError(cause)
          ? cause
          : new TextGenerationError({
              operation,
              detail: "GitHub Copilot ACP text generation failed.",
              cause,
            }),
      ),
      Effect.scoped,
    );
  });

  const generateCommitMessage: TextGeneration.TextGeneration["Service"]["generateCommitMessage"] =
    Effect.fn("CopilotTextGeneration.generateCommitMessage")(function* (input) {
      const { prompt, outputSchema } = buildCommitMessagePrompt({
        branch: input.branch,
        stagedSummary: input.stagedSummary,
        stagedPatch: input.stagedPatch,
        includeBranch: input.includeBranch === true,
        policy: input.policy,
      });

      const generated = yield* runCopilotJson({
        operation: "generateCommitMessage",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });

      return {
        subject: sanitizeCommitSubject(generated.subject),
        body: generated.body.trim(),
        ...("branch" in generated && typeof generated.branch === "string"
          ? { branch: sanitizeFeatureBranchName(generated.branch) }
          : {}),
      };
    });

  const generatePrContent: TextGeneration.TextGeneration["Service"]["generatePrContent"] =
    Effect.fn("CopilotTextGeneration.generatePrContent")(function* (input) {
      const { prompt, outputSchema } = buildPrContentPrompt({
        baseBranch: input.baseBranch,
        headBranch: input.headBranch,
        commitSummary: input.commitSummary,
        diffSummary: input.diffSummary,
        diffPatch: input.diffPatch,
        policy: input.policy,
        changeRequestTemplate: input.changeRequestTemplate,
        threadContext: input.threadContext,
        producedBy: input.producedBy,
      });

      const generated = yield* runCopilotJson({
        operation: "generatePrContent",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });

      return {
        title: sanitizePrTitle(generated.title),
        body: generated.body.trim(),
      };
    });

  const generateBranchName: TextGeneration.TextGeneration["Service"]["generateBranchName"] =
    Effect.fn("CopilotTextGeneration.generateBranchName")(function* (input) {
      const { prompt, outputSchema } = buildBranchNamePrompt({
        message: input.message,
        attachments: input.attachments,
      });

      const generated = yield* runCopilotJson({
        operation: "generateBranchName",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });

      return {
        branch: sanitizeBranchFragment(generated.branch),
      };
    });

  const generateThreadTitle: TextGeneration.TextGeneration["Service"]["generateThreadTitle"] =
    Effect.fn("CopilotTextGeneration.generateThreadTitle")(function* (input) {
      const { prompt, outputSchema } = buildThreadTitlePrompt({
        message: input.message,
        previousTitle: input.previousTitle,
        linkedContext: input.linkedContext,
        attachments: input.attachments,
      });

      const generated = yield* runCopilotJson({
        operation: "generateThreadTitle",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });

      return {
        title: yield* TextGenerationOperations.generatedThreadTitle(generated.title),
        ...(generated.needsRefinement ? { needsRefinement: true } : {}),
      } satisfies TextGeneration.ThreadTitleGenerationResult;
    });

  const generateWorkflowSummary: TextGeneration.TextGeneration["Service"]["generateWorkflowSummary"] =
    Effect.fn("CopilotTextGeneration.generateWorkflowSummary")(function* (input) {
      const { prompt, outputSchema } = yield* Effect.try({
        try: () => buildWorkflowSummaryPrompt(input),
        catch: (cause) =>
          new TextGenerationError({
            operation: "generateWorkflowSummary",
            detail: "Workflow inference requires a prior summary and completed textual turns.",
            cause,
          }),
      });
      const generated = yield* runCopilotJson({
        operation: "generateWorkflowSummary",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });
      const summary = normalizeWorkflowSummary(generated.summary);
      if (!summary)
        return yield* new TextGenerationError({
          operation: "generateWorkflowSummary",
          detail: "The provider returned an empty workflow summary.",
        });
      return { summary, stage: generated.stage, confidence: generated.confidence };
    });

  const generateTranscriptionPostProcessing: TextGeneration.TextGeneration["Service"]["generateTranscriptionPostProcessing"] =
    Effect.fn("CopilotTextGeneration.generateTranscriptionPostProcessing")(function* (input) {
      // Copilot has no structured output flag; the reply is pulled from its JSON object.
      return yield* runCopilotJson({
        operation: "generateTranscriptionPostProcessing",
        cwd: input.cwd,
        prompt: `${input.prompt}\n\nReturn a JSON object with key: transcription.`,
        outputSchemaJson: TextGenerationOperations.TranscriptionPostProcessingOutput,
        modelSelection: input.modelSelection,
      });
    });

  return {
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateWorkflowSummary,
    generateTranscriptionPostProcessing,
    // Copilot's JSON runner has no read-only tool mode to investigate a checkout with.
    generateReviewGuide: () =>
      Effect.fail(
        TextGenerationOperations.investigationUnsupported("generateReviewGuide", "GitHub Copilot"),
      ),
  } satisfies TextGeneration.TextGeneration["Service"];
});
