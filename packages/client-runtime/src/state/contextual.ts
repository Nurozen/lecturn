import { FetchHttpClient } from "effect/http";
import {
  ContextualError,
  ExtensionFeatureId,
  type ContextualCaptureStatusResult,
  type ContextualDisclosure,
  type ContextualPreparation,
  type ExtensionFundingStatusResult,
  type ExtensionFundingChallengeResult,
} from "@lecturn/contracts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import {
  environmentDownloadFailure,
  openConnectedEnvironmentDownload,
} from "./environmentHttpAuth.ts";
import { WS_METHODS, type EnvironmentId, type ContextualEffectiveState } from "@lecturn/contracts";
import { Effect, Option, Stream, SubscriptionRef } from "effect";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { withI18nMessage } from "../errors/translatable.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { request, requestGuarded } from "../rpc/client.ts";

/** Without this list the server folds features an older client cannot decode out of allowances. */
const readableFeatures = ExtensionFeatureId.literals;

/** A newer confirmed funding revision makes a local challenge obsolete, without proving who approved it. */
export function fundingSupersedesChallenge(
  challenge: ExtensionFundingChallengeResult,
  status: ExtensionFundingStatusResult | null | undefined,
): boolean {
  return (
    !!status &&
    status.state !== "unavailable" &&
    status.environmentId === challenge.environmentId &&
    status.featureId === challenge.featureId &&
    status.generation > challenge.generation
  );
}

const CONTEXTUAL_STATE_LABELS: Readonly<Record<ContextualEffectiveState["reason"], string>> = {
  ready: msg("Ready for your next message"),
  off: msg("Off for this thread"),
  "funding-required": msg("Membership funding required"),
  "allowance-exhausted": msg("Shared allowance exhausted"),
  "helper-unavailable": msg("Local collection unavailable on this host"),
  "source-unavailable": msg("No permitted sources available"),
  "unsupported-provider": msg("This provider does not support Contextual"),
  unavailable: msg("Contextual is temporarily unavailable"),
};

export function contextualStateLabel(
  state: ContextualEffectiveState,
  resolve: MFunctionType,
): string {
  return resolve(CONTEXTUAL_STATE_LABELS[state.reason]);
}

const CAPTURE_REASONS: Readonly<Record<ContextualCaptureStatusResult["reason"], string>> = {
  requested: msg("Collection is paused. Start collection when you’re ready."),
  ready: msg("Collecting from selected Slack desktop caches on this host."),
  "funding-required": msg("Approve Contextual membership access before starting collection."),
  "eligibility-expired": msg("Refresh membership status before resuming collection."),
  revoked: msg("Contextual membership access was revoked. New collection is paused."),
  "unsupported-format": msg(
    "This Slack cache format is not supported. Saved Decisions remain available independently.",
  ),
  "storage-limit": msg(
    "Collection reached a local storage limit. Export or forget unused archive data before resuming.",
  ),
  "source-unavailable": msg(
    "No selected Slack desktop cache is available on this host. Review the selected sources below.",
  ),
  "helper-unavailable": msg(
    "Local collection is unavailable on this host. Reconnect the host and refresh status. Saved Decisions remain available independently.",
  ),
};

interface ContextualCollectionInput {
  capture: Pick<ContextualCaptureStatusResult, "state" | "reason"> | null | undefined;
  funding: Pick<ExtensionFundingStatusResult, "state" | "eligible" | "reason"> | null | undefined;
  captureFailed?: boolean;
  fundingFailed?: boolean;
}

/** Explains the same prerequisites that disable starting collection on every client. */
export function contextualCollectionPresentation(
  input: ContextualCollectionInput,
  resolve: MFunctionType,
): { canStart: boolean; message: string } {
  const { capture, funding } = input;
  if (!capture)
    return {
      canStart: false,
      message: input.captureFailed
        ? resolve(
            msg("Collection status could not be checked. Reconnect this host and refresh status."),
          )
        : resolve(msg("Checking this host’s collection status…")),
    };
  if (capture.state === "running")
    return {
      canStart: true,
      message: resolve(msg("Collecting from selected Slack desktop caches on this host.")),
    };
  if (
    input.fundingFailed ||
    funding?.state === "unavailable" ||
    funding?.reason === "unavailable" ||
    funding?.reason === "stale-billing"
  )
    return {
      canStart: false,
      message: resolve(
        msg(
          "Collection cannot start because membership access could not be verified. Check this host’s connection and refresh status.",
        ),
      ),
    };
  if (!funding)
    return {
      canStart: false,
      message: resolve(msg("Checking membership access before collection can start…")),
    };
  if (funding.state === "pending")
    return {
      canStart: false,
      message: resolve(
        msg("Complete membership approval below, then refresh status to start collection."),
      ),
    };
  if (funding.reason === "disabled" || funding.reason === "cohort")
    return {
      canStart: false,
      message: resolve(
        msg(
          "Contextual is not currently available for this membership. Review membership access below.",
        ),
      ),
    };
  if (funding.state !== "active" || !funding.eligible)
    return {
      canStart: false,
      message: resolve(
        msg("Link an eligible membership for Contextual below before starting collection."),
      ),
    };
  return {
    canStart: capture.state !== "unavailable",
    message: resolve(CAPTURE_REASONS[capture.reason]),
  };
}

/** Historical preparations only explain causes recorded when that turn ran. */
export function contextualPreparationOutcome(
  preparation: Pick<ContextualPreparation, "state" | "skipReason"> | null | undefined,
  resolve: MFunctionType,
): string | null {
  if (!preparation) return null;
  if (preparation.state === "skipped") {
    switch (preparation.skipReason) {
      case "evaluation-incomplete":
        return resolve(
          msg(
            "Contextual could not finish checking this context within the message’s limit. Your message was sent without it.",
          ),
        );
      case "user-requested":
        return resolve(msg("Sent without context at your request."));
      case "funding-required":
        return resolve(
          msg(
            "No context added: membership access is required. Review Contextual settings before your next message.",
          ),
        );
      case "allowance-exhausted":
        return resolve(
          msg(
            "No context added: the shared allowance is exhausted. Check membership usage in Contextual settings.",
          ),
        );
      case "source-unavailable":
        return resolve(
          msg(
            "No context added: selected sources were unavailable. Check Contextual sources before your next message.",
          ),
        );
      case "unavailable":
        return resolve(
          msg(
            "Context was unavailable for this message. Check this host’s connection and Contextual settings before trying again.",
          ),
        );
      default:
        return resolve(
          msg(
            "No context was added to this message. The reason was not recorded. Check Contextual settings before your next message.",
          ),
        );
    }
  }
  switch (preparation.state) {
    case "no-useful-context":
      return resolve(msg("No useful context found for this message."));
    case "already-supplied":
      return resolve(msg("Useful context was already supplied."));
    case "failed":
      return resolve(
        msg("Context preparation failed. Check Contextual settings before your next message."),
      );
    case "canceled":
      return resolve(msg("Context preparation canceled."));
    case "delivery-unknown":
      return resolve(msg("Context delivery could not be confirmed."));
    default:
      return null;
  }
}

/** Routine empty or previously supplied results belong in settings, not repeated transcript cards. */
export function contextualTranscriptOutcome(
  preparation: Pick<ContextualPreparation, "state" | "skipReason"> | null | undefined,
  resolve: MFunctionType,
): string | null {
  return preparation?.state === "no-useful-context" || preparation?.state === "already-supplied"
    ? null
    : contextualPreparationOutcome(preparation, resolve);
}

/** Display copy never substitutes for the exact packet delivered to the agent. */
export function contextualDisclosurePreview(
  disclosure: ContextualDisclosure,
  resolve: MFunctionType,
): string | null {
  if (
    disclosure.retention !== "available" ||
    disclosure.receipt.acceptance !== "accepted" ||
    !disclosure.receipt.evidenceIncluded ||
    !disclosure.packet
  )
    return null;
  const supplied = new Set(disclosure.receipt.suppliedEvidenceIds);
  const evidence = disclosure.packet.groups.flatMap((group) =>
    group.evidence.filter((item) => supplied.has(item.id)),
  );
  if (!evidence.length) return null;
  if (disclosure.displaySummary?.state === "ready") return disclosure.displaySummary.text;
  const quotes = [...new Set(evidence.map((item) => item.quote))].join("\n\n");
  const sourceCount = new Set(evidence.map((item) => item.sourceId)).size;
  return quotes.length <= 700
    ? quotes
    : resolve(
        msg(
          "{count, plural, one {Relevant context from {count} source was added.} other {Relevant context from {count} sources was added.}} Expand the original sources to read the full context.",
          { count: sourceCount },
        ),
      );
}

const contextualFailure = (code: ContextualError["code"], message: string) =>
  withI18nMessage(new ContextualError({ code, message }), message);

const EXPORT_FAILURES = {
  "not-found": msg("This export expired or was forgotten. Create a new export."),
  refused: msg("The export could not be downloaded with this connection."),
  unreachable: msg("Could not download the export."),
} as const;

/** Query identities include the environment and full RPC payload. Mutations are serialized per host. */
export function createContextualEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  /** An embedded chat may not follow the host-wide change stream, so it refreshes on its own writes only. */
  config: { readonly followChanges?: boolean } = {},
) {
  const followChanges = config.followChanges ?? true;
  const changes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "contextual:changes",
    tag: WS_METHODS.contextualSubscribe,
    transform: (stream) => stream.pipe(Stream.map((event) => event.sequence)),
  });
  const manual = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`contextual:refresh:${environmentId}`)),
  );
  const refresh = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const sequence = followChanges
        ? Option.getOrNull(
            AsyncResult.value(get(changes({ environmentId, input: { afterSequence: 0 } }))),
          )
        : null;
      return `${get(manual(environmentId))}:${sequence ?? 0}`;
    }),
  );
  const refreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    refresh(environmentId);
  const options = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial",
      key: ({ environmentId }: { environmentId: EnvironmentId }) => environmentId,
    },
    onSuccess: (
      { environmentId }: { environmentId: EnvironmentId },
      registry: AtomRegistry.AtomRegistry,
    ) => Effect.sync(() => registry.update(manual(environmentId), (value) => value + 1)),
  } as const;
  return {
    changes,
    downloadExport: createEnvironmentCommand(runtime, {
      label: "contextual:download-export",
      execute: Effect.fn("ContextualCommands.downloadExport")(function* ({
        artifactId,
      }: {
        artifactId: string;
      }) {
        if (!/^[a-zA-Z0-9_-]{1,240}(?:\.jsonl)?$/.test(artifactId))
          return yield* contextualFailure("invalid", msg("Invalid export artifact"));
        const supervisor = yield* EnvironmentSupervisor;
        if (Option.isNone(yield* SubscriptionRef.get(supervisor.prepared)))
          return yield* contextualFailure(
            "unavailable",
            msg("Reconnect this environment to download the export."),
          );
        const request = Effect.gen(function* () {
          const response = yield* openConnectedEnvironmentDownload({
            path: `/api/contextual/exports/${encodeURIComponent(artifactId)}`,
            timeoutMs: 60_000,
          }).pipe(
            Effect.mapError((error) => {
              const failure = environmentDownloadFailure(error);
              return contextualFailure(
                failure === "not-found" ? "not-found" : "unavailable",
                EXPORT_FAILURES[failure],
              );
            }),
          );
          const content = yield* response.stream.pipe(
            Stream.runFoldEffect(
              () => ({ chunks: [] as Uint8Array[], length: 0 }),
              (state, chunk) => {
                if (state.length + chunk.length > 64 * 1024 * 1024)
                  return Effect.fail(
                    contextualFailure(
                      "unavailable",
                      msg("This export exceeds the download limit. Export fewer sources."),
                    ),
                  );
                state.chunks.push(chunk);
                state.length += chunk.length;
                return Effect.succeed(state);
              },
            ),
          );
          const result = new Uint8Array(content.length);
          let offset = 0;
          for (const chunk of content.chunks) {
            result.set(chunk, offset);
            offset += chunk.length;
          }
          return result.buffer;
        }).pipe(Effect.provide(FetchHttpClient.layer));
        return yield* request.pipe(
          Effect.mapError((error) =>
            error._tag === "ContextualError"
              ? error
              : contextualFailure("unavailable", EXPORT_FAILURES.unreachable),
          ),
        );
      }, Effect.timeout("60 seconds")),
    }),
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:status",
      tag: WS_METHODS.contextualStatus,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    projectSettings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:projectSettings",
      tag: WS_METHODS.contextualProjectSettings,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    disclosures: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:disclosures",
      tag: WS_METHODS.contextualDisclosures,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    conflicts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:conflicts",
      tag: WS_METHODS.contextualConflicts,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    group: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:group",
      tag: WS_METHODS.contextualGroup,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    sources: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:sources",
      tag: WS_METHODS.contextualSources,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    captureStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:captureStatus",
      tag: WS_METHODS.contextualCaptureStatus,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    inspect: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:inspect",
      tag: WS_METHODS.contextualInspect,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    evidence: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:evidence",
      tag: WS_METHODS.contextualEvidence,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    fundingStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "contextual:fundingStatus",
      tag: WS_METHODS.extensionsFundingStatus,
      execute: (input) =>
        request(WS_METHODS.extensionsFundingStatus, { ...input, features: readableFeatures }),
      staleTimeMs: 0,
      refreshTrigger,
    }),
    updateProjectSettings: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:updateProjectSettings",
      tag: WS_METHODS.contextualUpdateProjectSettings,
    }),
    updateThreadSettings: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:updateThreadSettings",
      tag: WS_METHODS.contextualUpdateThreadSettings,
    }),
    refresh: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:refresh",
      tag: WS_METHODS.contextualRefresh,
    }),
    exclude: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:exclude",
      tag: WS_METHODS.contextualExclude,
    }),
    preparationAction: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:preparationAction",
      tag: WS_METHODS.contextualPreparationAction,
    }),
    resolveConflict: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:resolveConflict",
      tag: WS_METHODS.contextualResolveConflict,
    }),
    mutateGroup: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:mutateGroup",
      tag: WS_METHODS.contextualMutateGroup,
    }),
    undoGroup: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:undoGroup",
      tag: WS_METHODS.contextualUndoGroup,
    }),
    configureSources: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:configureSources",
      tag: WS_METHODS.contextualConfigureSources,
    }),
    setCapture: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:setCapture",
      tag: WS_METHODS.contextualSetCapture,
    }),
    export: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:export",
      tag: WS_METHODS.contextualExport,
    }),
    forget: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:forget",
      tag: WS_METHODS.contextualForget,
    }),
    funding: createEnvironmentRpcCommand(runtime, {
      ...options,
      label: "contextual:funding",
      tag: WS_METHODS.extensionsFunding,
      execute: (input) =>
        requestGuarded(WS_METHODS.extensionsFunding, { ...input, features: readableFeatures }),
    }),
  };
}
