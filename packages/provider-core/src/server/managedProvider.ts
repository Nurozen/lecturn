import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  type ServerProvider,
  ServerSettingsError,
} from "@lecturn/contracts";
import { resolveServerBackgroundActivitySettings } from "@lecturn/shared/backgroundActivitySettings";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";

import * as ProviderHost from "./ProviderHost.ts";
import { DEFAULT_PROVIDER_DETECTION_TIMEOUT_MS } from "./snapshotProbe.ts";
import {
  applyUsageLimitsUpdate,
  makeUsageLimits,
  resolveUsageLimitsAfterProbe,
} from "./usageLimits.ts";
import type { ManagedServerProvider } from "./snapshot.ts";

const DETECTION_TIMED_OUT_MESSAGE =
  "Provider detection timed out. Retry or configure the executable path in Settings.";
const DETECTION_RETRY_BASE_DELAY_MS = 5_000;
const DETECTION_RETRY_MAX_DELAY_MS = 60_000;

interface ProviderSnapshotState {
  readonly snapshot: ServerProvider;
  readonly enrichmentGeneration: number;
  // null preserves an explicitly cleared plan across probes and enrichment.
  readonly usageAuthLabel: string | null | undefined;
  readonly checked: boolean;
}

interface ApplySnapshotOptions {
  readonly forceRefresh?: boolean;
  /** Set by the periodic check; its recheck, user retries and settings changes leave it unset. */
  readonly routine?: boolean;
}

/** Consecutive routine timeouts a ready provider absorbs before its failure is published. */
const ROUTINE_TIMEOUTS_BEFORE_DEMOTION = 2;
/** Periodic checks add up to this fraction of the interval so providers do not probe in lockstep. */
const REFRESH_INTERVAL_JITTER = 0.1;
const FAILED_CHECK_RECHECK_DELAY = "30 seconds";

function withUsageLimits(
  snapshot: ServerProvider,
  usageLimits: ServerProvider["usageLimits"],
): ServerProvider {
  if (snapshot.usageLimits === usageLimits) {
    return snapshot;
  }
  const { usageLimits: _previous, ...rest } = snapshot;
  return usageLimits ? { ...rest, usageLimits } : rest;
}

/**
 * True inside a `checkProvider` whose failure over a ready provider is discarded for a recheck.
 * A provider that also records check results in its own state must leave that failure out of it.
 */
export const DeferringFailedCheck = Context.Reference<boolean>(
  "lecturn/provider/DeferringFailedCheck",
  {
    defaultValue: () => false,
  },
);

export const makeManagedServerProvider = Effect.fn("makeManagedServerProvider")(function* <
  Settings,
>(input: {
  readonly resolveMaintenance: ManagedServerProvider["resolveMaintenance"];
  readonly getSettings: Effect.Effect<Settings, ServerSettingsError>;
  readonly streamSettings: Stream.Stream<Settings>;
  readonly haveSettingsChanged: (previous: Settings, next: Settings) => boolean;
  readonly initialSnapshot: (settings: Settings) => Effect.Effect<ServerProvider>;
  readonly checkProvider: Effect.Effect<ServerProvider, ServerSettingsError>;
  readonly discovery?: {
    readonly waitForShell: boolean;
    readonly refreshEnvironment: () => Effect.Effect<void>;
  };
  readonly checkUsageLimits?: Effect.Effect<ServerProvider["usageLimits"]>;
  readonly invalidateUsageCache?: Effect.Effect<void>;
  readonly enrichSnapshot?: (input: {
    readonly settings: Settings;
    readonly snapshot: ServerProvider;
    readonly getSnapshot: Effect.Effect<ServerProvider>;
    readonly publishSnapshot: (snapshot: ServerProvider) => Effect.Effect<void>;
  }) => Effect.Effect<void>;
  readonly refreshInterval?: Duration.Input;
  readonly refreshOnInterval?: boolean | ((snapshot: ServerProvider) => boolean);
  /** Upper bound on one discovery probe. Drivers with slower sequential checks raise it. */
  readonly detectionTimeout?: Duration.Input;
  readonly checkProviderOnSettingsChange?: (previous: Settings, next: Settings) => boolean;
}): Effect.fn.Return<
  ManagedServerProvider,
  ServerSettingsError,
  Scope.Scope | ProviderHost.ProviderHost
> {
  const host = yield* ProviderHost.ProviderHost;
  const refreshSemaphore = yield* Semaphore.make(1);
  const usageRefreshQueued = yield* Ref.make<symbol | null>(null);
  const changesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<ServerProvider>(),
    PubSub.shutdown,
  );
  const initialSettings = yield* input.getSettings;
  const initial = yield* input.initialSnapshot(initialSettings);
  const initialSnapshot: ServerProvider =
    input.discovery && initial.enabled
      ? {
          ...initial,
          discovery: {
            status: "detecting",
            phase:
              input.discovery.waitForShell && host.shellEnvironment.status() === "pending"
                ? "shell"
                : "provider",
          },
        }
      : initial;
  const snapshotStateRef = yield* Ref.make<ProviderSnapshotState>({
    snapshot: initialSnapshot,
    enrichmentGeneration: 0,
    usageAuthLabel: undefined,
    checked: false,
  });
  const settingsRef = yield* Ref.make(initialSettings);
  const routineTimeoutsRef = yield* Ref.make(0);
  const recheckPendingRef = yield* Ref.make(false);
  const enrichmentFiberRef = yield* Ref.make<Fiber.Fiber<void, unknown> | null>(null);
  const maintenanceStaleRef = yield* Ref.make(false);
  const scope = yield* Effect.scope;
  const detectionRetryRef = yield* Ref.make<{
    readonly attempts: number;
    readonly fiber: Fiber.Fiber<void, unknown> | null;
  }>({ attempts: 0, fiber: null });

  // Timed-out detection retries itself with backoff, so a busy host recovers
  // without the user pressing Retry. The pending fiber clears its own slot
  // before refreshing, so the refresh it runs never interrupts itself.
  const scheduleDetectionRetry = Effect.gen(function* () {
    const state = yield* Ref.get(detectionRetryRef);
    if (state.fiber !== null) return;
    const delayMs = Math.min(
      DETECTION_RETRY_BASE_DELAY_MS * 2 ** state.attempts,
      DETECTION_RETRY_MAX_DELAY_MS,
    );
    const fiber = yield* Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(Ref.update(detectionRetryRef, (current) => ({ ...current, fiber: null }))),
      Effect.andThen(
        Effect.suspend((): Effect.Effect<ServerProvider, ServerSettingsError> => refreshSnapshot()),
      ),
      Effect.asVoid,
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(scope),
    );
    yield* Ref.set(detectionRetryRef, { attempts: state.attempts + 1, fiber });
  });

  const cancelDetectionRetry = Effect.gen(function* () {
    const { fiber } = yield* Ref.getAndSet(detectionRetryRef, { attempts: 0, fiber: null });
    if (fiber) yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
  });

  const publishEnrichedSnapshot = Effect.fn("publishEnrichedSnapshot")(function* (
    generation: number,
    nextSnapshot: ServerProvider,
  ) {
    const snapshotToPublish = yield* Ref.modify(snapshotStateRef, (state) => {
      if (state.enrichmentGeneration !== generation) {
        return [null, state] as const;
      }
      // Enrichment must not revert usage updates newer than its input snapshot.
      const discovery = state.snapshot.discovery;
      if (discovery?.status === "timed-out" || discovery?.status === "error")
        return [null, state] as const;
      const discovered =
        discovery && !nextSnapshot.discovery ? { ...nextSnapshot, discovery } : nextSnapshot;
      const merged = withUsageLimits(
        state.usageAuthLabel === undefined
          ? discovered
          : {
              ...discovered,
              auth: { ...discovered.auth, label: state.usageAuthLabel ?? undefined },
            },
        state.snapshot.usageLimits,
      );
      if (Equal.equals(state.snapshot, merged)) {
        return [null, state] as const;
      }
      return [merged, { ...state, snapshot: merged }] as const;
    });
    if (snapshotToPublish === null) {
      return;
    }
    yield* PubSub.publish(changesPubSub, snapshotToPublish);
  });

  const restartSnapshotEnrichment = Effect.fn("restartSnapshotEnrichment")(function* (
    settings: Settings,
    snapshot: ServerProvider,
    generation: number,
  ) {
    const previousFiber = yield* Ref.getAndSet(enrichmentFiberRef, null);
    if (previousFiber) {
      yield* Fiber.interrupt(previousFiber).pipe(Effect.ignore);
    }

    // Enrichment and maintenance re-derivation resolve binaries and
    // package-manager state, which a disabled provider has no use for. A stale
    // maintenance owner stays pending until the provider is enabled again.
    if (!snapshot.enabled) {
      return;
    }
    if (!input.enrichSnapshot && !(yield* Ref.get(maintenanceStaleRef))) {
      return;
    }

    // Ownership resolution can spawn the package manager, so it runs here and
    // never delays the detected snapshot. It finishes before enrichment reads
    // the cached owner, and stays pending if this fiber is interrupted first.
    const rederiveMaintenance = Effect.gen(function* () {
      if (!(yield* Ref.get(maintenanceStaleRef))) return;
      yield* input.resolveMaintenance({ fresh: true });
      yield* Ref.set(maintenanceStaleRef, false);
    });
    const enrich =
      input.enrichSnapshot?.({
        settings,
        snapshot,
        getSnapshot: Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot)),
        publishSnapshot: (nextSnapshot) => publishEnrichedSnapshot(generation, nextSnapshot),
      }) ?? Effect.void;
    const fiber = yield* rederiveMaintenance.pipe(
      Effect.andThen(enrich),
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(scope),
    );

    yield* Ref.set(enrichmentFiberRef, fiber);
  });

  const applySnapshotBase = Effect.fn("applySnapshot")(function* (
    nextSettings: Settings,
    options?: ApplySnapshotOptions,
  ) {
    const previousSettings = yield* Ref.get(settingsRef);
    const settingsChanged =
      options?.forceRefresh === true || input.haveSettingsChanged(previousSettings, nextSettings);
    // Nothing watches credential files, so any settings apply rechecks a failed sign-in.
    const { snapshot: currentSnapshot } = yield* Ref.get(snapshotStateRef);
    const forceRefresh =
      options?.forceRefresh === true ||
      (currentSnapshot.enabled && currentSnapshot.auth.status === "unauthenticated");
    if (!forceRefresh && !settingsChanged) {
      yield* Ref.set(settingsRef, nextSettings);
      return yield* Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot));
    }

    if (
      !forceRefresh &&
      input.checkProviderOnSettingsChange?.(previousSettings, nextSettings) === false
    ) {
      const state = yield* Ref.get(snapshotStateRef);
      const nextGeneration = state.enrichmentGeneration + 1;
      yield* Ref.set(snapshotStateRef, {
        ...state,
        enrichmentGeneration: nextGeneration,
      });
      yield* Ref.set(settingsRef, nextSettings);
      yield* restartSnapshotEnrichment(nextSettings, state.snapshot, nextGeneration);
      return state.snapshot;
    }

    const probe = Effect.gen(function* () {
      if (!input.discovery) return yield* input.checkProvider;
      const previous = (yield* Ref.get(snapshotStateRef)).snapshot;
      if (!previous.enabled) return yield* input.checkProvider;
      const publishDetection = Effect.fn("publishDetection")(function* (
        discovery: NonNullable<ServerProvider["discovery"]>,
      ) {
        // Routine health checks must not interrupt an already usable provider.
        if (previous.discovery?.status === "ready") return;
        const snapshot = yield* Ref.modify(snapshotStateRef, (state) => {
          const snapshot = { ...state.snapshot, discovery };
          return [snapshot, { ...state, snapshot }] as const;
        });
        yield* PubSub.publish(changesPubSub, snapshot);
      });
      const failure = (
        status: "timed-out" | "error",
        phase: "shell" | "provider",
        message: string,
      ): ServerProvider => ({
        ...previous,
        status: "warning",
        message,
        discovery: { status, phase, message },
      });
      if (input.discovery.waitForShell) {
        yield* publishDetection({ status: "detecting", phase: "shell" });
        const shell = yield* host.shellEnvironment.await({
          retry:
            previous.discovery?.status === "error" || previous.discovery?.status === "timed-out",
        });
        if (shell.status !== "ready")
          return failure(
            shell.status,
            "shell",
            shell.message ??
              "Loading the shell environment failed. Retry or configure the provider executable path in Settings.",
          );
      }
      yield* input.discovery.refreshEnvironment();
      yield* publishDetection({ status: "detecting", phase: "provider" });
      return yield* input.checkProvider.pipe(
        Effect.map((snapshot): ServerProvider => ({
          ...snapshot,
          // A check may report its own inner timeout; anything else is ready or error.
          discovery:
            snapshot.discovery?.status === "timed-out"
              ? snapshot.discovery
              : {
                  // Signed out is a completed detection, not a failed CLI start.
                  status:
                    snapshot.installed &&
                    (snapshot.status !== "error" || snapshot.auth.status === "unauthenticated")
                      ? "ready"
                      : "error",
                  phase: "provider",
                  ...(snapshot.message ? { message: snapshot.message } : {}),
                },
        })),
        Effect.timeoutOrElse({
          duration: input.detectionTimeout ?? DEFAULT_PROVIDER_DETECTION_TIMEOUT_MS,
          orElse: () =>
            Effect.succeed(failure("timed-out", "provider", DETECTION_TIMED_OUT_MESSAGE)),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("Provider detection failed", cause).pipe(
            Effect.as(
              failure(
                "error",
                "provider",
                "Could not detect the provider. Retry or configure its executable path in Settings.",
              ),
            ),
          ),
        ),
      );
    });
    const beforeProbe = (yield* Ref.get(snapshotStateRef)).snapshot;
    // A probe without usage must not erase a report published while its I/O was in flight.
    const usageBeforeProbe = beforeProbe.usageLimits;
    const probedSnapshot = yield* probe.pipe(
      Effect.provideService(DeferringFailedCheck, options?.routine === true),
    );
    // The update method follows the provider's environment, which changes once
    // the login-shell PATH has loaded, so ownership is re-derived after
    // detection, in the enrichment fiber. Routine checks of a ready provider
    // keep the cached owner.
    if (input.discovery && beforeProbe.enabled && beforeProbe.discovery?.status !== "ready") {
      yield* Ref.set(maintenanceStaleRef, true);
    }
    // A busy machine can stall one routine check. Keep a ready provider usable
    // until routine checks time out repeatedly.
    if (probedSnapshot.discovery?.status === "timed-out" && options?.routine === true) {
      const current = (yield* Ref.get(snapshotStateRef)).snapshot;
      const timeouts = yield* Ref.updateAndGet(routineTimeoutsRef, (count) => count + 1);
      if (current.discovery?.status === "ready" && timeouts < ROUTINE_TIMEOUTS_BEFORE_DEMOTION) {
        yield* Effect.logWarning("Routine provider health check timed out; keeping ready status", {
          instanceId: current.instanceId,
          consecutiveTimeouts: timeouts,
        });
        yield* Ref.set(settingsRef, nextSettings);
        return current;
      }
    }
    yield* Ref.set(routineTimeoutsRef, 0);
    // One failed routine check over a ready provider is often transient; recheck before showing it.
    // A missing executable is not: detection found nothing to run, so it shows at once.
    if (
      options?.routine === true &&
      probedSnapshot.installed &&
      probedSnapshot.discovery?.status !== "timed-out" &&
      (probedSnapshot.status === "error" || probedSnapshot.discovery?.status === "error") &&
      probedSnapshot.auth.status !== "unauthenticated"
    ) {
      const { snapshot } = yield* Ref.get(snapshotStateRef);
      if (
        snapshot.enabled &&
        snapshot.status === "ready" &&
        (snapshot.discovery === undefined || snapshot.discovery.status === "ready")
      ) {
        yield* Ref.set(recheckPendingRef, true);
        return snapshot;
      }
    }
    if (probedSnapshot.discovery?.status === "timed-out") {
      yield* scheduleDetectionRetry;
    } else {
      yield* cancelDetectionRetry;
    }
    const { snapshot: nextSnapshot, generation: nextGeneration } = yield* Ref.modify(
      snapshotStateRef,
      (state) => {
        const generation = input.enrichSnapshot
          ? state.enrichmentGeneration + 1
          : state.enrichmentGeneration;
        // Failed reads retain limits only for the same account and original workspace.
        const previous = state.snapshot.auth;
        const differs = (a: string | undefined, b: string | undefined) =>
          a !== undefined && b !== undefined && a !== b;
        const switchedAccount =
          differs(probedSnapshot.auth.email?.toLowerCase(), previous.email?.toLowerCase()) ||
          (probedSnapshot.auth.workspaceId !== undefined &&
            probedSnapshot.auth.workspaceId !== previous.workspaceId);
        const usageLimits = switchedAccount
          ? probedSnapshot.usageLimits
          : probedSnapshot.usageLimits === undefined &&
              state.snapshot.usageLimits !== usageBeforeProbe
            ? state.snapshot.usageLimits
            : resolveUsageLimitsAfterProbe({
                published: state.snapshot.usageLimits,
                probed: probedSnapshot.usageLimits,
              });
        const workspaceId =
          usageLimits === probedSnapshot.usageLimits ? undefined : state.snapshot.auth.workspaceId;
        const usageAuthLabel =
          !switchedAccount && usageLimits?.checkedAt === state.snapshot.usageLimits?.checkedAt
            ? state.usageAuthLabel
            : undefined;
        const labeledProbe =
          usageAuthLabel === undefined
            ? probedSnapshot
            : {
                ...probedSnapshot,
                auth: { ...probedSnapshot.auth, label: usageAuthLabel ?? undefined },
              };
        const snapshot = withUsageLimits(
          workspaceId && !probedSnapshot.auth.workspaceId
            ? { ...labeledProbe, auth: { ...labeledProbe.auth, workspaceId } }
            : labeledProbe,
          usageLimits,
        );
        return [
          { snapshot, generation },
          { snapshot, enrichmentGeneration: generation, usageAuthLabel, checked: true },
        ] as const;
      },
    );
    yield* Ref.set(settingsRef, nextSettings);
    yield* PubSub.publish(changesPubSub, nextSnapshot);
    yield* restartSnapshotEnrichment(nextSettings, nextSnapshot, nextGeneration);
    return nextSnapshot;
  });
  const applySnapshot = (nextSettings: Settings, options?: ApplySnapshotOptions) =>
    refreshSemaphore.withPermits(1)(applySnapshotBase(nextSettings, options));

  // Providers call this on every token-usage tick, usually without changing the snapshot.
  const applyUsageLimits: ManagedServerProvider["applyUsageLimits"] = Effect.fnUntraced(
    function* (update) {
      const snapshotToPublish = yield* Ref.modify(snapshotStateRef, (state) => {
        const complete = update.complete && update.windows.length > 0;
        const usageLimits = complete
          ? makeUsageLimits(update)
          : applyUsageLimitsUpdate({
              previous: state.snapshot.usageLimits,
              update,
              checkedAt: update.checkedAt,
            });
        const { auth } = state.snapshot;
        const label = update.windows.length > 0 ? update.authLabel : undefined;
        const relabel =
          (label !== undefined || (complete && state.usageAuthLabel !== undefined)) &&
          label !== auth.label;
        if (usageLimits === state.snapshot.usageLimits && !relabel) {
          return [null, state] as const;
        }
        const snapshot = withUsageLimits(
          relabel ? { ...state.snapshot, auth: { ...auth, label } } : state.snapshot,
          usageLimits,
        );
        return [
          snapshot,
          {
            ...state,
            snapshot,
            usageAuthLabel: label ?? (complete ? null : state.usageAuthLabel),
          },
        ] as const;
      });
      if (snapshotToPublish !== null) {
        yield* PubSub.publish(changesPubSub, snapshotToPublish);
      }
    },
  );

  const refreshSnapshot = Effect.fn("refreshSnapshot")(function* (options?: {
    readonly routine?: boolean;
  }) {
    const nextSettings = yield* input.getSettings;
    return yield* applySnapshot(nextSettings, { ...options, forceRefresh: true });
  });

  const refreshUsage = Effect.fn("ManagedServerProvider.refreshUsage")(function* () {
    const { snapshot } = yield* Ref.get(snapshotStateRef);
    if (
      !snapshot.enabled ||
      !snapshot.usageLimits ||
      snapshot.usageLimits.unavailable?.reason === "unsupported"
    )
      return;
    // An in-flight refresh may have read cached usage, so one refresh waits behind it.
    const claim = Symbol();
    const release = Ref.update(usageRefreshQueued, (queued) => (queued === claim ? null : queued));
    yield* Effect.uninterruptibleMask((restore) =>
      Ref.modify(usageRefreshQueued, (queued) => [queued !== null, queued ?? claim]).pipe(
        Effect.flatMap((held) =>
          held
            ? Effect.void
            : restore(
                refreshSemaphore.withPermits(1)(
                  release.pipe(
                    Effect.andThen(input.invalidateUsageCache ?? Effect.void),
                    Effect.andThen(input.getSettings),
                    Effect.flatMap((settings) =>
                      applySnapshotBase(settings, { forceRefresh: true }),
                    ),
                  ),
                ),
              ).pipe(Effect.onInterrupt(() => release)),
        ),
      ),
    );
  });

  const needsUsageRecovery = (snapshot: ServerProvider) =>
    input.checkUsageLimits !== undefined &&
    snapshot.installed &&
    snapshot.status === "ready" &&
    snapshot.auth.status === "authenticated" &&
    snapshot.usageLimits?.unavailable?.reason === "probeFailed";

  const needsProviderRefresh = (snapshot: ServerProvider) =>
    input.refreshOnInterval !== false &&
    (typeof input.refreshOnInterval !== "function" || input.refreshOnInterval(snapshot));

  const refreshOnInterval = Effect.fn("ManagedServerProvider.refreshOnInterval")(function* (
    routine: boolean,
  ) {
    const { snapshot } = yield* Ref.get(snapshotStateRef);
    if (!snapshot.enabled) return;
    if (!needsUsageRecovery(snapshot) || !input.checkUsageLimits) {
      if (needsProviderRefresh(snapshot)) {
        yield* applySnapshotBase(yield* input.getSettings, { forceRefresh: true, routine });
      }
      return;
    }
    const probed = yield* input.checkUsageLimits;
    const next = yield* Ref.modify(snapshotStateRef, (state) => {
      const usageLimits = resolveUsageLimitsAfterProbe({
        published: state.snapshot.usageLimits,
        probed,
      });
      const snapshot = withUsageLimits(state.snapshot, usageLimits);
      return [snapshot, { ...state, snapshot }] as const;
    });
    yield* PubSub.publish(changesPubSub, next);
  });

  const shouldRefreshOnInterval = Effect.gen(function* () {
    const state = yield* Ref.get(snapshotStateRef);
    // A disabled instance has nothing to probe; a periodic check would only
    // republish a snapshot that differs in checkedAt.
    if (
      !state.snapshot.enabled ||
      (!needsUsageRecovery(state.snapshot) && !needsProviderRefresh(state.snapshot))
    ) {
      return false;
    }
    const instanceId = state.snapshot.instanceId;
    const [genericDemand, instanceDemand] = yield* Effect.all([
      host.shouldRunBackgroundWork({ type: "provider-status" }),
      host.shouldRunBackgroundWork({ type: "provider-status", instanceId }),
    ]);
    return genericDemand || instanceDemand;
  });

  const getRefreshInterval =
    input.refreshInterval !== undefined
      ? Effect.succeed(input.refreshInterval)
      : host.settings.get.pipe(
          Effect.map(
            (settings) =>
              resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
          ),
          Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
        );

  const refreshIntervalChanges = yield* Queue.sliding<void>(1);
  if (input.refreshInterval === undefined) {
    const serverSettingsChanges = yield* host.settings.subscribe;
    yield* serverSettingsChanges.pipe(
      Stream.map((settings) =>
        Duration.toMillis(
          resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
        ),
      ),
      Stream.changes,
      Stream.runForEach(() => Queue.offer(refreshIntervalChanges, undefined).pipe(Effect.asVoid)),
      Effect.forkScoped,
    );
  }

  // A failed check must not end this subscription: the next settings change
  // retries, like the periodic and initial checks below.
  yield* Stream.runForEach(input.streamSettings, (nextSettings) =>
    Effect.asVoid(applySnapshot(nextSettings)).pipe(Effect.ignoreCause({ log: true })),
  ).pipe(Effect.forkScoped);

  yield* Effect.forever(
    Effect.all([getRefreshInterval, Ref.getAndSet(recheckPendingRef, false)]).pipe(
      Effect.flatMap(([configuredInterval, recheckPending]) => {
        const refreshInterval = recheckPending ? FAILED_CHECK_RECHECK_DELAY : configuredInterval;
        return Effect.raceFirst(
          Random.next.pipe(
            Effect.flatMap((random) => {
              const intervalMillis = Duration.toMillis(Duration.fromInputUnsafe(refreshInterval));
              const jitter = recheckPending ? 0 : REFRESH_INTERVAL_JITTER * random;
              return Effect.sleep(
                intervalMillis <= 0 ? "60 seconds" : Duration.millis(intervalMillis * (1 + jitter)),
              );
            }),
            Effect.as(true),
          ),
          Queue.take(refreshIntervalChanges).pipe(Effect.as(false)),
        ).pipe(
          Effect.flatMap((intervalElapsed) =>
            intervalElapsed && Duration.toMillis(Duration.fromInputUnsafe(refreshInterval)) > 0
              ? shouldRefreshOnInterval.pipe(
                  Effect.flatMap((shouldRefresh) =>
                    shouldRefresh
                      ? refreshSemaphore.withPermits(1)(refreshOnInterval(!recheckPending))
                      : Effect.void,
                  ),
                )
              : Effect.void,
          ),
        );
      }),
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(Effect.forkScoped);

  // Probes spawn provider CLIs; starting them during server startup slows the first client load.
  yield* (host.awaitServerReady ?? Effect.void).pipe(
    Effect.andThen(
      // Read under the lock, so a settings check in flight cannot be overwritten with older settings.
      refreshSemaphore.withPermits(1)(
        Ref.get(settingsRef).pipe(
          Effect.flatMap((settings) => applySnapshotBase(settings, { forceRefresh: true })),
        ),
      ),
    ),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  return {
    resolveMaintenance: input.resolveMaintenance,
    getSnapshot: Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot)),
    isAwaitingFirstCheck: Ref.get(snapshotStateRef).pipe(Effect.map((state) => !state.checked)),
    refresh: input.resolveMaintenance({ fresh: true }).pipe(
      Effect.andThen(() => refreshSnapshot()),
      Effect.tapError(Effect.logError),
      Effect.orDie,
    ),
    applyUsageLimits,
    refreshUsage: refreshUsage(),
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
  } satisfies ManagedServerProvider;
});
