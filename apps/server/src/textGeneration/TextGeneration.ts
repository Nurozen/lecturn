import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ModelSelection, ProjectId, ProviderInstanceId } from "@lecturn/contracts";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  resolveProjectProviderInstanceEnabled,
} from "@lecturn/contracts";
import * as DateTime from "effect/DateTime";
import { exhaustedUsageWindow } from "@lecturn/shared/usageLimits";
import { fallbackTextGenerationModelSelection } from "@lecturn/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderTextGeneration } from "@lecturn/provider-core/server/textGeneration";
import { TextGenerationError } from "@lecturn/contracts";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@lecturn/provider-core/server/driver";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@lecturn/provider-core/server/textGenerationOperations";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  ContextualSummaryGenerationInput,
  DecisionNotesGenerationInput,
  DecisionWriterCapability,
  DecisionWriterCheckInput,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  SquireTurnSummaryGenerationInput,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
  WorkflowSummaryGenerationInput,
  WorkflowSummaryGenerationResult,
} from "@lecturn/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "lecturn/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateWorkflowSummary"
  | "generateContextualSummary"
  | "generateSquireTurnSummary"
  | "generateDecisionNotes"
  | "checkDecisionWriter"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing";

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance?.enabled
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No enabled provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

export type RoutedTextGeneration = TextGeneration["Service"] &
  Required<
    Pick<
      TextGeneration["Service"],
      | "checkDecisionWriter"
      | "generateDecisionNotes"
      | "generateContextualSummary"
      | "generateSquireTurnSummary"
    >
  >;

// Review guides investigate the checkout read-only; the other drivers reject that request.
const INVESTIGATING_DRIVERS = new Set(["codex", "claudeAgent"]);

/** Without `serverSettings` an exhausted provider is used as selected, with no fallback. */
export const makeTextGenerationFromRegistry = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  sourceControl: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"],
  serverSettings?: ServerSettings.ServerSettingsService["Service"],
  textGenerators?: Pick<TextGenerators.TextGenerators["Service"], "runner">,
  installationGate?: ProviderInstallationGate.ProviderInstallationGate["Service"],
): RoutedTextGeneration => {
  /** Runs a coding agent for text once no update of its installation is in progress. */
  const runOnAgent = <A>(
    operation: TextGenerationOp,
    instanceId: ProviderInstanceId,
    invoke: (service: ProviderTextGeneration) => Effect.Effect<A, TextGenerationError>,
  ) => {
    const run = resolveInstance(registry, operation, instanceId).pipe(Effect.flatMap(invoke));
    return installationGate === undefined ? run : installationGate.execute(instanceId, run);
  };
  const generatorFor = Effect.fn("TextGeneration.generatorFor")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const runner = yield* textGenerators?.runner(instanceId) ?? Effect.undefined;
    if (runner === undefined) return undefined;
    // A model API sees only the prompt, so it also qualifies for the isolated summaries.
    return {
      ...TextGenerationOperations.fromRunner("TextGenerator", runner),
      generateContextualSummary: TextGenerationOperations.contextualSummaryFromRunner(
        "TextGenerator",
        runner,
      ),
      generateSquireTurnSummary: TextGenerationOperations.squireTurnSummaryFromRunner(
        "TextGenerator",
        runner,
      ),
    } satisfies ProviderTextGeneration;
  });
  /** Runs an operation without a provider fallback on the selected generator or agent. */
  const runSelected = Effect.fn("TextGeneration.runSelected")(function* <A>(
    operation: TextGenerationOp,
    instanceId: ProviderInstanceId,
    invoke: (service: ProviderTextGeneration) => Effect.Effect<A, TextGenerationError>,
  ) {
    const generator = yield* generatorFor(instanceId);
    return yield* generator === undefined
      ? runOnAgent(operation, instanceId, invoke)
      : invoke(generator);
  });
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    selection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    // A review guide reaches a text generator only through a fallback; it needs an agent instead.
    const textGeneratorId = selection.instanceId;
    const textGenerator = yield* generatorFor(textGeneratorId);
    const textGeneratorCannotRun =
      textGenerator !== undefined && operation === "generateReviewGuide";
    if (textGenerator !== undefined && !textGeneratorCannotRun) {
      return yield* invoke(textGenerator, selection);
    }
    let selectedDisabled = false;
    if (serverSettings !== undefined) {
      const snapshots = yield* registry.listInstances.pipe(
        Effect.flatMap((instances) =>
          Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot),
        ),
      );
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
      selectedDisabled = selected?.enabled === false;
      // Only a failed probe counts: a pending one is also not installed yet.
      const unusable =
        textGeneratorCannotRun ||
        selectedDisabled ||
        (selected?.enabled === true &&
          (!isProviderTextGenerationCapable(selected) ||
            selected.models.find((model) => model.slug === selection.model)
              ?.supportsTextGeneration === false ||
            (selected.status === "error" &&
              (!selected.installed || selected.auth.status === "unauthenticated"))));
      if (unusable || exhaustedUsageWindow(selected, now, selection.model)) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Could not read fallback model settings.",
                cause,
              }),
          ),
        );
        const rejected = selection;
        const fallbackWhere = (sameInstance: boolean) =>
          fallbackTextGenerationModelSelection(
            settings.providerInstances,
            (instanceId, driver, model) => {
              const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
              return (
                (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
                provider?.enabled === true &&
                resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) &&
                provider.installed &&
                provider.auth.status !== "unauthenticated" &&
                provider.status !== "error" &&
                isProviderAvailable(provider) &&
                isProviderTextGenerationCapable(provider) &&
                provider.models.find((candidate) => candidate.slug === model)
                  ?.supportsTextGeneration !== false &&
                (operation !== "generateReviewGuide" || INVESTIGATING_DRIVERS.has(driver)) &&
                !exhaustedUsageWindow(provider, now, model)
              );
            },
            { defaultModelSelection: settings.defaultModelSelection },
          );
        // Another instance first; the rejected instance's other models only when none qualifies.
        selection = fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
        selectedDisabled = selectedDisabled && selection.instanceId === rejected.instanceId;
      }
    }
    if (textGeneratorCannotRun && selection.instanceId === textGeneratorId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "Review guides need a coding agent that can read the checkout. None is ready. Pick Codex or Claude as the review guide model in Settings → Source control & issues.",
      });
    }
    if (selectedDisabled) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "No text generation provider is available. Enable a provider that can generate text in Settings → Providers.",
      });
    }
    return yield* runOnAgent(operation, selection.instanceId, (service) =>
      invoke(service, selection),
    );
  });
  return {
    checkDecisionWriter: Effect.fn("TextGeneration.checkDecisionWriter")(function (input) {
      return runOnAgent(
        "checkDecisionWriter",
        input.modelSelection.instanceId,
        (textGeneration) =>
          textGeneration.checkDecisionWriter?.(input) ??
          Effect.succeed({
            supported: false,
            reason: "This provider does not support isolated Decisions writing.",
          }),
      );
    }),
    generateDecisionNotes: Effect.fn("TextGeneration.generateDecisionNotes")(function (input) {
      return runOnAgent(
        "generateDecisionNotes",
        input.modelSelection.instanceId,
        (textGeneration) =>
          textGeneration.generateDecisionNotes?.(input) ??
          Effect.fail(
            new TextGenerationError({
              operation: "generateDecisionNotes",
              detail: "This provider does not support isolated Decisions writing.",
            }),
          ),
      );
    }),
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function (input) {
      return generate(
        "generateBranchName",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateBranchName({ ...input, modelSelection }),
      );
    }),
    generateContextualSummary: Effect.fn("TextGeneration.generateContextualSummary")(
      function (input) {
        return runSelected(
          "generateContextualSummary",
          input.modelSelection.instanceId,
          (generation) =>
            generation.generateContextualSummary?.(input) ??
            Effect.fail(
              new TextGenerationError({
                operation: "generateContextualSummary",
                detail: "This provider does not support isolated Contextual summaries.",
              }),
            ),
        );
      },
    ),
    // Fails rather than falling back, so callers can treat this error as "unsupported" and keep
    // the deterministic summary.
    generateSquireTurnSummary: Effect.fn("TextGeneration.generateSquireTurnSummary")(
      function (input) {
        return runSelected(
          "generateSquireTurnSummary",
          input.modelSelection.instanceId,
          (generation) =>
            generation.generateSquireTurnSummary?.(input) ??
            Effect.fail(
              new TextGenerationError({
                operation: "generateSquireTurnSummary",
                detail: "This provider does not support isolated Squire summaries.",
              }),
            ),
        );
      },
    ),
    generateWorkflowSummary: Effect.fn("TextGeneration.generateWorkflowSummary")(function (input) {
      return runSelected(
        "generateWorkflowSummary",
        input.modelSelection.instanceId,
        (textGeneration) => textGeneration.generateWorkflowSummary(input),
      );
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        (service, modelSelection) =>
          service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate(
        "generateThreadTitle",
        input.modelSelection,
        input.projectId,
        (textGeneration, modelSelection) =>
          Effect.gen(function* () {
            const linkedContext =
              input.linkedContext ??
              (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                Effect.provideService(
                  SourceControlProviderRegistry.SourceControlProviderRegistry,
                  sourceControl,
                ),
              ));
            return yield* textGeneration.generateThreadTitle({
              ...input,
              linkedContext,
              modelSelection,
            });
          }),
      );
    }),
  };
};

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  return makeTextGenerationFromRegistry(
    registry,
    sourceControl,
    serverSettings,
    textGenerators,
    installationGate,
  );
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
