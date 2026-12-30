import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type ChatAttachment, type ModelSelection, TextGenerationError } from "@lecturn/contracts";
import { formatGeneratedBranchName, sanitizeFeatureBranchName } from "@lecturn/shared/git";
import { extractJsonObject } from "@lecturn/shared/schemaJson";

import type { ProviderTextGeneration } from "./textGeneration.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildContextualSummaryPrompt,
  buildPrContentPrompt,
  buildReviewGuidePrompt,
  buildSquireTurnSummaryPrompt,
  buildThreadTitlePrompt,
  buildWorkflowSummaryPrompt,
  normalizeWorkflowSummary,
} from "./textGenerationPrompts.ts";
import {
  sanitizeCommitSubject,
  sanitizePrTitle,
  sanitizeThreadTitle,
} from "./textGenerationUtils.ts";

export const TranscriptionPostProcessingOutput = Schema.Struct({ transcription: Schema.String });

export type Operation = keyof ProviderTextGeneration;

export interface Request<S extends Schema.Top> {
  readonly operation: Operation;
  readonly cwd: string;
  readonly prompt: string;
  readonly outputSchema: S;
  readonly modelSelection: ModelSelection;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** Investigate cwd with read-only tools across turns; fail if the runner cannot guarantee read-only access. */
  readonly investigate?:
    | {
        readonly timeoutMs: number;
        /** cwd holds the content under review; paths the user configured resolve here instead. */
        readonly projectCwd: string;
      }
    | undefined;
}

const INVESTIGATION_TIMEOUT_MS = 15 * 60_000;

export const investigationUnsupported = (operation: Operation, provider: string) =>
  new TextGenerationError({
    operation,
    detail: `${provider} cannot investigate a checkout read-only. Choose another review guide model, or source control writer model when none is set.`,
  });

export type Runner = <S extends Schema.Top>(
  request: Request<S>,
) => Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]>;

export const withoutInvestigation =
  (provider: string, run: Runner): Runner =>
  (request) =>
    request.investigate
      ? Effect.fail(investigationUnsupported(request.operation, provider))
      : run(request);

export const decodeJsonReply = <S extends Schema.Top>(
  request: Pick<Request<S>, "operation" | "outputSchema">,
  provider: string,
  text: string,
) => {
  const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(request.outputSchema));
  return decodeOutput(extractJsonObject(text)).pipe(
    Effect.mapError(
      (cause) =>
        new TextGenerationError({
          operation: request.operation,
          detail: `${provider} returned invalid structured output.`,
          cause,
        }),
    ),
  );
};

export const generatedThreadTitle = (raw: string) => {
  const title = sanitizeThreadTitle(raw);
  // Some models echo the output schema's key instead of a title.
  return title.toLowerCase() === "title"
    ? Effect.fail(
        new TextGenerationError({
          operation: "generateThreadTitle",
          detail: 'The model returned the placeholder title "title".',
        }),
      )
    : Effect.succeed(title);
};

export function fromRunner(name: string, run: Runner): ProviderTextGeneration {
  const generateCommitMessage: ProviderTextGeneration["generateCommitMessage"] = Effect.fn(
    `${name}.generateCommitMessage`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...buildCommitMessagePrompt({
        branch: input.branch,
        stagedSummary: input.stagedSummary,
        stagedPatch: input.stagedPatch,
        includeBranch: input.includeBranch === true,
        policy: input.policy,
      }),
    });
    return {
      subject: sanitizeCommitSubject(generated.subject),
      body: generated.body.trim(),
      ...("branch" in generated && typeof generated.branch === "string"
        ? { branch: sanitizeFeatureBranchName(generated.branch) }
        : {}),
    };
  });

  const generatePrContent: ProviderTextGeneration["generatePrContent"] = Effect.fn(
    `${name}.generatePrContent`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generatePrContent",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...buildPrContentPrompt({
        baseBranch: input.baseBranch,
        headBranch: input.headBranch,
        commitSummary: input.commitSummary,
        diffSummary: input.diffSummary,
        diffPatch: input.diffPatch,
        policy: input.policy,
        changeRequestTemplate: input.changeRequestTemplate,
        threadContext: input.threadContext,
        producedBy: input.producedBy,
      }),
    });
    return { title: sanitizePrTitle(generated.title), body: generated.body.trim() };
  });

  const generateBranchName: ProviderTextGeneration["generateBranchName"] = Effect.fn(
    `${name}.generateBranchName`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateBranchName",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      attachments: input.attachments,
      ...buildBranchNamePrompt({
        message: input.message,
        attachments: input.attachments,
        naming: input.naming,
      }),
    });
    return { branch: formatGeneratedBranchName(generated.branch, input.naming) };
  });

  const generateThreadTitle: ProviderTextGeneration["generateThreadTitle"] = Effect.fn(
    `${name}.generateThreadTitle`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      attachments: input.attachments,
      ...buildThreadTitlePrompt({
        message: input.message,
        projectTitle: input.projectTitle,
        previousTitle: input.previousTitle,
        forkSource: input.forkSource,
        linkedContext: input.linkedContext,
        attachments: input.attachments,
        instructions: input.instructions,
      }),
    });
    return {
      title: yield* generatedThreadTitle(generated.title),
      ...(generated.needsRefinement ? { needsRefinement: true } : {}),
    };
  });

  const generateWorkflowSummary: ProviderTextGeneration["generateWorkflowSummary"] = Effect.fn(
    `${name}.generateWorkflowSummary`,
  )(function* (input) {
    // The decode cause can quote the conversation, so it stays out of the error.
    const request = yield* Effect.try({
      try: () => buildWorkflowSummaryPrompt(input),
      catch: () =>
        new TextGenerationError({
          operation: "generateWorkflowSummary",
          detail: "Workflow inference requires a prior summary and completed textual turns.",
        }),
    });
    const generated = yield* run({
      operation: "generateWorkflowSummary",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...request,
    });
    const summary = normalizeWorkflowSummary(generated.summary);
    if (!summary) {
      return yield* new TextGenerationError({
        operation: "generateWorkflowSummary",
        detail: "The provider returned an empty workflow summary.",
      });
    }
    return { summary, stage: generated.stage, confidence: generated.confidence };
  });

  const generateTranscriptionPostProcessing: ProviderTextGeneration["generateTranscriptionPostProcessing"] =
    Effect.fn(`${name}.generateTranscriptionPostProcessing`)(function* (input) {
      return yield* run({
        operation: "generateTranscriptionPostProcessing",
        cwd: input.cwd,
        prompt: input.prompt,
        outputSchema: TranscriptionPostProcessingOutput,
        modelSelection: input.modelSelection,
      });
    });

  const generateReviewGuide: ProviderTextGeneration["generateReviewGuide"] = Effect.fn(
    `${name}.generateReviewGuide`,
  )(function* (input) {
    return yield* run({
      operation: "generateReviewGuide",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      investigate: { timeoutMs: INVESTIGATION_TIMEOUT_MS, projectCwd: input.projectCwd },
      ...buildReviewGuidePrompt(input),
    });
  });

  return {
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateWorkflowSummary,
    generateReviewGuide,
    generateTranscriptionPostProcessing,
  } satisfies ProviderTextGeneration;
}

/**
 * Contextual summaries over `run`. Only providers whose runner isolates the
 * request from the checkout, tools, and session history may offer this.
 */
export function contextualSummaryFromRunner(
  name: string,
  run: Runner,
): NonNullable<ProviderTextGeneration["generateContextualSummary"]> {
  return Effect.fn(`${name}.generateContextualSummary`)(
    function* (input) {
      const request = yield* Effect.try({
        try: () => buildContextualSummaryPrompt(input),
        catch: () =>
          new TextGenerationError({
            operation: "generateContextualSummary",
            detail: "Contextual summary requires bounded evidence text.",
          }),
      });
      const generated = yield* run({
        operation: "generateContextualSummary",
        cwd: input.cwd,
        modelSelection: input.modelSelection,
        ...request,
      });
      const text = generated.text.trim();
      if (!text) {
        return yield* new TextGenerationError({
          operation: "generateContextualSummary",
          detail: "The provider returned an empty Contextual summary.",
        });
      }
      return { text };
    },
    // Contextual callers surface one stable message; provider detail stays in traces.
    Effect.mapError(
      () =>
        new TextGenerationError({
          operation: "generateContextualSummary",
          detail: "Contextual summary generation is unavailable.",
        }),
    ),
  );
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const bullets = (values: ReadonlyArray<string>, max: number) =>
  values.map(oneLine).filter(Boolean).slice(0, max);
const optionalLine = (value: string | null) => (value === null ? null : oneLine(value) || null);

/**
 * Squire turn summaries over `run`. Only providers whose runner isolates the
 * request from the checkout, tools, and session history may offer this.
 */
export function squireTurnSummaryFromRunner(
  name: string,
  run: Runner,
): NonNullable<ProviderTextGeneration["generateSquireTurnSummary"]> {
  return Effect.fn(`${name}.generateSquireTurnSummary`)(
    function* (input) {
      const request = yield* Effect.try({
        try: () =>
          buildSquireTurnSummaryPrompt({
            summaryInput: input.summaryInput,
            outcome: input.outcome,
          }),
        catch: () =>
          new TextGenerationError({
            operation: "generateSquireTurnSummary",
            detail: "Squire turn summary requires bounded run evidence.",
          }),
      });
      const generated = yield* run({
        operation: "generateSquireTurnSummary",
        cwd: input.cwd,
        modelSelection: input.modelSelection,
        ...request,
      });
      const summary = {
        goal: oneLine(generated.goal),
        completed: bullets(generated.completed, 5),
        remaining: bullets(generated.remaining, 3),
        blocked: generated.blocked
          .map((entry) => ({ item: oneLine(entry.item), reason: oneLine(entry.reason) }))
          .filter((entry) => entry.item && entry.reason)
          .slice(0, 3),
        pendingQuestion: optionalLine(generated.pendingQuestion),
        suggestedNextStep: optionalLine(generated.suggestedNextStep),
      };
      if (!summary.goal && summary.completed.length === 0) {
        return yield* new TextGenerationError({
          operation: "generateSquireTurnSummary",
          detail: "The provider returned an empty Squire turn summary.",
        });
      }
      return summary;
    },
    // Squire callers surface one stable message; provider detail stays in traces.
    Effect.mapError(
      () =>
        new TextGenerationError({
          operation: "generateSquireTurnSummary",
          detail: "Squire turn summary generation is unavailable.",
        }),
    ),
  );
}
