import {
  UnknownUnionMember,
  WS_METHODS,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type Squire,
  type SquireCardKind,
  type SquireCardPayload,
  type SquireCardResolution,
  type SquireCardRow,
  type SquireGrantInput,
  type SquireId,
  type SquireParticipant,
  type SquirePermissions,
  type SquirePullRequestSnapshot,
  type SquireRoom,
  type SquireRoomId,
  type SquireRoomPost,
  type SquireRoomPostId,
  type SquireRoomRow,
  type SquireRouting,
  type SquireRule,
  type SquireRuleOffer,
  type SquireSnapshot,
  type SquireSubscribeEvent,
  SQUIRE_SPEAKING_TOOLS,
} from "@lecturn/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request, requestGuarded, type EnvironmentUnaryRpcTag } from "../rpc/client.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "./runtime.ts";
import {
  squireGestureEvents,
  squireIndicatorState,
  type SquireGestureTrigger,
  type SquireIndicatorState,
} from "./squireIndicator.ts";

export {
  squireFigureState,
  type SquireFigureState,
  type SquireGesture,
  type SquireIndicatorState,
  type SquireIndicatorStateName,
} from "./squireIndicator.ts";

// ── Snapshot state ────────────────────────────────────────────

export interface SquireSnapshotEntry extends SquireSnapshot {
  /** Local clock time this entry arrived; holds count down from here, never from server time. */
  readonly receivedAt: number;
}

export interface SquireEnvironmentState {
  readonly lead: SquireId | null;
  readonly squires: ReadonlyArray<SquireSnapshotEntry>;
  readonly rooms: ReadonlyArray<SquireRoomRow>;
}

const upsert = <A>(
  values: ReadonlyArray<A>,
  value: A,
  sameId: (existing: A) => boolean,
): ReadonlyArray<A> => {
  const index = values.findIndex(sameId);
  if (index === -1) return [...values, value];
  const next = values.slice();
  next[index] = value;
  return next;
};

/** Updates before the first `snapshot` and update types this build does not know are skipped. */
export function applySquireSubscribeEvent(
  state: SquireEnvironmentState | null,
  event: SquireSubscribeEvent,
  now: number,
): SquireEnvironmentState | null {
  if (event instanceof UnknownUnionMember) return state;
  if (event.type === "snapshot") {
    return {
      lead: event.snapshot.lead,
      squires: event.snapshot.squires.map((entry) => ({ ...entry, receivedAt: now })),
      rooms: event.snapshot.rooms,
    };
  }
  if (state === null) return null;
  switch (event.type) {
    case "squire":
      return {
        ...state,
        squires: upsert(
          state.squires,
          { ...event.entry, receivedAt: now },
          (existing) => existing.squire.id === event.entry.squire.id,
        ),
      };
    case "squire-removed":
      return {
        ...state,
        squires: state.squires.filter((entry) => entry.squire.id !== event.squireId),
      };
    case "lead":
      return { ...state, lead: event.lead };
    case "room":
      return {
        ...state,
        rooms: upsert(state.rooms, event.row, (existing) => existing.id === event.row.id),
      };
  }
}

/** Only a client that may operate calls ensure, and only once there is a project to home it. */
function shouldEnsureSquireLead(
  state: SquireEnvironmentState | null,
  canEnsure: boolean,
  hasProject: boolean,
): boolean {
  return state !== null && state.lead === null && canEnsure && hasProject;
}

// ── Atoms ─────────────────────────────────────────────────────

const pairKey = (environmentId: EnvironmentId, id: string) => JSON.stringify([environmentId, id]);
const parsePairKey = (key: string) => JSON.parse(key) as [EnvironmentId, string];

function clientTimezone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && zone.trim() !== "" ? zone : undefined;
  } catch {
    return undefined;
  }
}

export function createSquireEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    /** Whether the environment has a project to home the Lead in. */
    readonly hasProjectAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  },
) {
  const snapshot = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "squire:snapshot",
    tag: WS_METHODS.squireSubscribe,
    transform: (stream) =>
      stream.pipe(
        Stream.mapEffect((event) => Effect.map(Clock.currentTimeMillis, (now) => ({ event, now }))),
        Stream.scan(
          (): SquireEnvironmentState | null => null,
          (state, { event, now }) => applySquireSubscribeEvent(state, event, now),
        ),
      ),
  });

  const state = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): SquireEnvironmentState | null =>
        Option.getOrNull(AsyncResult.value(get(snapshot({ environmentId, input: {} })))) ?? null,
    ).pipe(Atom.withLabel(`squire:state:${environmentId}`)),
  );

  const entry = Atom.family((key: string) => {
    const [environmentId, squireId] = parsePairKey(key);
    return Atom.make(
      (get) => get(state(environmentId))?.squires.find((e) => e.squire.id === squireId) ?? null,
    ).pipe(Atom.withLabel(`squire:entry:${key}`));
  });

  // Signals compare by value, so a snapshot that leaves this Squire's revision alone
  // refreshes nothing. The Lead's combined queue follows every Squire's revision.
  const revisionSignal = (field: "itemsRevision" | "decisionRevision") =>
    Atom.family((key: string) => {
      const [environmentId, squireId] = parsePairKey(key);
      return Atom.make((get): string => {
        const current = get(state(environmentId));
        if (current === null) return "";
        if (current.lead === squireId) {
          return current.squires.map((e) => `${e.squire.id}:${e[field]}`).join(",");
        }
        return String(get(entry(key))?.[field] ?? "");
      }).pipe(Atom.withLabel(`squire:${field}:${key}`));
    });
  const itemsSignal = revisionSignal("itemsRevision");
  const decisionSignal = revisionSignal("decisionRevision");

  const activitySignal = Atom.family((key: string) =>
    Atom.make((get) => {
      const current = get(entry(key));
      const latest = current?.recentActivity.reduce((max, a) => Math.max(max, a.sequence), -1);
      return `${get(itemsSignal(key))}|${latest ?? ""}`;
    }).pipe(Atom.withLabel(`squire:activity:${key}`)),
  );

  // Any edit bumps the record's revision, so the full record refetches only then.
  const detailSignal = Atom.family((key: string) =>
    Atom.make((get) => String(get(entry(key))?.squire.revision ?? "")).pipe(
      Atom.withLabel(`squire:detail-signal:${key}`),
    ),
  );

  const roomSignal = Atom.family((key: string) => {
    const [environmentId, roomId] = parsePairKey(key);
    return Atom.make((get) => {
      const row = get(state(environmentId))?.rooms.find((r) => r.id === roomId);
      return `${get(roomsRefresh(environmentId))}|${row?.lastPostAt ?? ""}|${row?.status ?? ""}|${row?.muted ?? ""}`;
    }).pipe(Atom.withLabel(`squire:room-signal:${key}`));
  });

  const counter = (label: string) =>
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make(0).pipe(Atom.withLabel(`squire:${label}:${environmentId}`)),
    );
  const rulesRefresh = counter("rules-refresh");
  const triggersRefresh = counter("triggers-refresh");
  const roomsRefresh = counter("rooms-refresh");
  const bump =
    (family: (environmentId: EnvironmentId) => Atom.Writable<number>) =>
    ({ environmentId }: { environmentId: EnvironmentId }, registry: AtomRegistry.AtomRegistry) =>
      Effect.sync(() => registry.update(family(environmentId), (n) => n + 1));

  const scopedSignal = Atom.family((key: string) => {
    const [environmentId, squireId, kind] = JSON.parse(key) as [EnvironmentId, SquireId, string];
    const manual = kind === "rules" ? rulesRefresh : triggersRefresh;
    return Atom.make(
      (get) =>
        `${get(manual(environmentId))}|${get(itemsSignal(pairKey(environmentId, squireId)))}`,
    ).pipe(Atom.withLabel(`squire:${kind}-signal:${key}`));
  });

  const decisionQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "squire:decision-items",
    tag: WS_METHODS.squireItemsList,
    staleTimeMs: 30_000,
    refreshTrigger: ({ environmentId, input }) =>
      decisionSignal(pairKey(environmentId, input.squireId)),
  });
  const DECISION_KINDS: ReadonlyArray<SquireCardKind> = [
    "steer",
    "question",
    "overlap",
    "proposal",
  ];

  const command = <T extends EnvironmentUnaryRpcTag>(
    label: string,
    tag: T,
    onSuccess?: (
      target: { environmentId: EnvironmentId },
      registry: AtomRegistry.AtomRegistry,
    ) => Effect.Effect<void>,
  ) =>
    createEnvironmentRpcCommand(runtime, {
      label: `squire:${label}`,
      tag,
      ...(onSuccess === undefined ? {} : { onSuccess }),
    });

  const commands = {
    create: command("create", WS_METHODS.squireCreate),
    update: command("update", WS_METHODS.squireUpdate),
    setStatus: command("set-status", WS_METHODS.squireSetStatus),
    delete: command("delete", WS_METHODS.squireDelete),
    track: command("track", WS_METHODS.squireTrack),
    untrack: command("untrack", WS_METHODS.squireUntrack),
    itemsAct: command("items-act", WS_METHODS.squireItemsAct),
    voiceNote: command("voice-note", WS_METHODS.squireVoiceNote),
    leadEnsure: command("lead-ensure", WS_METHODS.squireLeadEnsure),
    // The Lead's digest and daily triggers run in the zone of the client that opened it.
    leadOpen: createEnvironmentRpcCommand(runtime, {
      label: "squire:lead-open",
      tag: WS_METHODS.squireLeadOpen,
      execute: (input) => {
        const timezone = input.timezone ?? clientTimezone();
        return requestGuarded(WS_METHODS.squireLeadOpen, {
          ...input,
          ...(timezone === undefined ? {} : { timezone }),
        });
      },
    }),
    controlRevert: command("control-revert", WS_METHODS.squireControlRevert),
    itemsMarkOpened: command("items-mark-opened", WS_METHODS.squireItemsMarkOpened),
    notificationAlerted: command("notification-alerted", WS_METHODS.squireNotificationAlerted),
    ruleCreate: command("rule-create", WS_METHODS.squireRuleCreate, bump(rulesRefresh)),
    ruleRemove: command("rule-remove", WS_METHODS.squireRuleRemove, bump(rulesRefresh)),
    triggerCreate: command("trigger-create", WS_METHODS.squireTriggerCreate, bump(triggersRefresh)),
    triggerUpdate: command("trigger-update", WS_METHODS.squireTriggerUpdate, bump(triggersRefresh)),
    triggerRotate: command("trigger-rotate", WS_METHODS.squireTriggerRotate, bump(triggersRefresh)),
    triggerRevoke: command("trigger-revoke", WS_METHODS.squireTriggerRevoke, bump(triggersRefresh)),
    triggerTest: command("trigger-test", WS_METHODS.squireTriggerTest, bump(triggersRefresh)),
    automationResume: command(
      "automation-resume",
      WS_METHODS.squireAutomationResume,
      bump(triggersRefresh),
    ),
    leadSweep: command("lead-sweep", WS_METHODS.squireLeadSweep),
    roomCreate: command("room-create", WS_METHODS.squireRoomCreate, bump(roomsRefresh)),
    roomUpdate: command("room-update", WS_METHODS.squireRoomUpdate, bump(roomsRefresh)),
    roomClose: command("room-close", WS_METHODS.squireRoomClose, bump(roomsRefresh)),
    roomReopen: command("room-reopen", WS_METHODS.squireRoomReopen, bump(roomsRefresh)),
    roomPost: command("room-post", WS_METHODS.squireRoomPost, bump(roomsRefresh)),
    roomReroute: command("room-reroute", WS_METHODS.squireRoomReroute, bump(roomsRefresh)),
    // The snapshot's room row carries `unread`, so no refresh is needed.
    roomMarkRead: command("room-mark-read", WS_METHODS.squireRoomMarkRead),
  };

  const ensuredLeads = new WeakMap<AtomRegistry.AtomRegistry, Set<EnvironmentId>>();
  /** Mount while the environment is shown; it calls `squire.lead.ensure` at most once per session. */
  const ensureLead = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const ready = shouldEnsureSquireLead(
        get(state(environmentId)),
        get(commands.leadEnsure.permissionAtom(environmentId)),
        get(options.hasProjectAtom(environmentId)),
      );
      if (!ready) return false;
      const registry = get.registry;
      const ensured = ensuredLeads.get(registry) ?? new Set<EnvironmentId>();
      ensuredLeads.set(registry, ensured);
      if (ensured.has(environmentId)) return true;
      ensured.add(environmentId);
      // @effect-diagnostics-next-line globalDate:off
      const requestId = `squire-lead-ensure:${environmentId}:${Date.now()}`;
      // Out of the read, so the command's own atom writes do not land mid-compute.
      void Promise.resolve().then(() =>
        runAtomCommand(registry, commands.leadEnsure, { environmentId, input: { requestId } }),
      );
      return true;
    }).pipe(Atom.withLabel(`squire:ensure-lead:${environmentId}`)),
  );

  return {
    snapshot,
    state,
    entry: (environmentId: EnvironmentId, squireId: SquireId) =>
      entry(pairKey(environmentId, squireId)),
    rooms: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => get(state(environmentId))?.rooms ?? []).pipe(
        Atom.withLabel(`squire:rooms:${environmentId}`),
      ),
    ),
    ensureLead,
    /** The full record, brief included, which the snapshot leaves out. */
    detail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:detail",
      tag: WS_METHODS.squireGet,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        detailSignal(pairKey(environmentId, input.squireId)),
    }),
    providerSupport: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:provider-support",
      tag: WS_METHODS.squireProviderSupport,
      staleTimeMs: 30_000,
    }),
    items: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:items",
      tag: WS_METHODS.squireItemsList,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        itemsSignal(pairKey(environmentId, input.squireId)),
    }),
    /** Open decision rows only, which FYI writes never refresh. */
    decisionItems: (target: { environmentId: EnvironmentId; squireId: SquireId }) =>
      decisionQuery({
        environmentId: target.environmentId,
        input: { squireId: target.squireId, scope: "open", kinds: DECISION_KINDS },
      }),
    // Keyed by the owning Squire as well, so only its revision refetches the card.
    item: createEnvironmentQueryAtomFamily(runtime, {
      label: "squire:item",
      staleTimeMs: 30_000,
      execute: (input: { readonly squireId: SquireId; readonly cardId: SquireCardRow["id"] }) =>
        request(WS_METHODS.squireItemGet, { cardId: input.cardId }),
      refreshTrigger: ({ environmentId, input }) =>
        itemsSignal(pairKey(environmentId, input.squireId)),
    }),
    actionLog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:action-log",
      tag: WS_METHODS.squireActionLogList,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        activitySignal(pairKey(environmentId, input.squireId)),
    }),
    summary: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:summary",
      tag: WS_METHODS.squireSummaryGet,
      staleTimeMs: 15_000,
    }),
    vocabulary: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:vocabulary",
      tag: WS_METHODS.squireVocabulary,
      staleTimeMs: 60_000,
    }),
    rules: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:rules",
      tag: WS_METHODS.squireRuleList,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        scopedSignal(JSON.stringify([environmentId, input.squireId, "rules"])),
    }),
    triggers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:triggers",
      tag: WS_METHODS.squireTriggerList,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        scopedSignal(JSON.stringify([environmentId, input.squireId, "triggers"])),
    }),
    triggerRuns: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:trigger-runs",
      tag: WS_METHODS.squireTriggerRuns,
      staleTimeMs: 15_000,
      refreshTrigger: ({ environmentId }) => triggersRefresh(environmentId),
    }),
    roomPosts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "squire:room-posts",
      tag: WS_METHODS.squireRoomPosts,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        roomSignal(pairKey(environmentId, input.roomId)),
    }),
    ...commands,
  };
}

export type SquireEnvironmentAtoms = ReturnType<typeof createSquireEnvironmentAtoms>;

// ── Indicator and gestures ────────────────────────────────────

type HomeThreadShell = Parameters<typeof squireIndicatorState>[0];

/** The read model already counts only what the Lead raised, so the Lead needs no special case. */
export function squireEntryIndicator(
  entry: Pick<SquireSnapshot, "squire" | "openDecisionCount" | "held">,
  homeShell: HomeThreadShell,
): SquireIndicatorState {
  const lifecycle = entry.squire.lifecycle;
  return squireIndicatorState(
    homeShell,
    entry.openDecisionCount,
    entry.held.length,
    lifecycle === "unknown" ? undefined : lifecycle,
  );
}

const TRIGGER_BY_GESTURE: Readonly<Record<string, SquireGestureTrigger>> = {
  greet: "squire_created",
  ponder: "batch_started",
  listen: "voice_note_received",
  nod: "item_accepted",
  flourish: "proposed_thread_created",
  glance: "hold_started",
};

// Only for servers that predate the entry's `gesture`; one log kind covers several gestures,
// so only the unambiguous one is guessed.
const TRIGGER_BY_LOG_KIND: Readonly<Record<string, SquireGestureTrigger>> = {
  "action.held": "hold_started",
};

/** Gestures for a mounted full figure from the snapshot's recent activity. */
export function squireSnapshotGestures(
  lastSeenSequence: number | null,
  recentActivity: SquireSnapshot["recentActivity"],
  sessionFirstOpen: boolean,
) {
  return squireGestureEvents(
    lastSeenSequence,
    recentActivity.map((activity) => ({
      sequence: activity.sequence,
      kind:
        (activity.gesture === undefined
          ? TRIGGER_BY_LOG_KIND[activity.kind]
          : TRIGGER_BY_GESTURE[activity.gesture]) ?? "none",
    })),
    sessionFirstOpen,
  );
}

// ── Header lines ──────────────────────────────────────────────

export function squireStateLine(
  input: {
    readonly squire: Pick<SquireSnapshot["squire"], "role" | "status" | "lifecycle">;
    readonly indicator: SquireIndicatorState;
    readonly openDecisionCount: number;
    readonly heldCount: number;
    /** False when no provider instance supports Squires at all. */
    readonly hasSupportedProvider?: boolean;
  },
  resolve: MFunctionType,
): string {
  const { squire, indicator } = input;
  if (squire.lifecycle === "needs_provider") {
    if (input.hasSupportedProvider === false) return resolve(msg("No supported provider"));
    return squire.role === "lead"
      ? resolve(msg("Choose a provider for the Lead"))
      : resolve(msg("Choose a provider"));
  }
  if (squire.lifecycle === "creating")
    return resolve(msg("Setting up", { $context: "Squire status" }));
  if (squire.lifecycle === "rehoming")
    return resolve(msg("Moving to a new home", { $context: "Squire status" }));
  if (squire.lifecycle === "deleting")
    return resolve(msg("Deleting", { $context: "Squire status" }));
  if (indicator.state === "working") return resolve(msg("Working", { $context: "Squire status" }));
  const waiting =
    input.openDecisionCount > 0
      ? resolve(
          msg(
            "{count, plural, one {Waiting on you · {count} needs a decision} other {Waiting on you · {count} need a decision}}",
            { count: input.openDecisionCount },
          ),
        )
      : input.heldCount > 0
        ? resolve(
            msg(
              "{count, plural, one {Waiting on you · {count} action held} other {Waiting on you · {count} actions held}}",
              { count: input.heldCount },
            ),
          )
        : null;
  if (squire.status === "paused") {
    const paused = resolve(msg("Paused", { $context: "Squire status" }));
    return waiting === null ? paused : `${paused} · ${waiting}`;
  }
  return waiting ?? resolve(msg("Idle", { $context: "Squire status" }));
}

/**
 * The header's scope line. A Squire's is the threads it watches and its containers. The Lead
 * watches nothing itself, so its line describes its team; while its onboarding shows proposals
 * it says so, so it never reads "No Squires yet" beside a count of decisions waiting.
 */
export function squireScopeLine(
  entry: {
    readonly squire: Pick<SquireSnapshot["squire"], "role">;
    readonly trackedCount: number;
    readonly containerNames: ReadonlyArray<string>;
  },
  team: ReadonlyArray<{ readonly trackedCount: number }>,
  resolve: MFunctionType,
  onboardingProposals = 0,
): string {
  if (entry.squire.role === "lead") {
    const proposals =
      onboardingProposals > 0
        ? resolve(
            msg("{count, plural, one {{count} proposal} other {{count} proposals}}", {
              count: onboardingProposals,
            }),
          )
        : null;
    if (team.length === 0) {
      return proposals === null
        ? resolve(msg("No Squires yet"))
        : `${resolve(msg("Setting up your Squires"))} · ${proposals}`;
    }
    const watched = team.reduce((sum, member) => sum + member.trackedCount, 0);
    const leading = resolve(
      msg("{count, plural, one {Leading {count} Squire} other {Leading {count} Squires}}", {
        count: team.length,
      }),
    );
    const threads = resolve(
      msg("{count, plural, one {{count} thread watched} other {{count} threads watched}}", {
        count: watched,
      }),
    );
    const line = `${leading} · ${threads}`;
    return proposals === null ? line : `${line} · ${proposals}`;
  }
  const watching =
    entry.trackedCount === 0
      ? resolve(msg("Watching no threads yet"))
      : resolve(
          msg("{count, plural, one {Watching {count} thread} other {Watching {count} threads}}", {
            count: entry.trackedCount,
          }),
        );
  return entry.containerNames.length === 0
    ? watching
    : `${watching} · ${entry.containerNames.join(", ")}`;
}

/** The card caption, or "3 of 10 steers left today" for the budget the card spends. */
export function squireBudgetCaption(
  card: Pick<SquireCardRow, "kind" | "caption">,
  entry: Pick<SquireSnapshot, "budget"> & {
    readonly squire: { readonly budgets: { steersPerDay: number; threadsPerDay: number } };
  },
  formatTime: (iso: string) => string,
  resolve: MFunctionType,
): string | null {
  if (card.caption !== null) return card.caption;
  const budget =
    card.kind === "steer"
      ? { left: entry.budget.steersLeft, total: entry.squire.budgets.steersPerDay }
      : card.kind === "proposal"
        ? {
            left: entry.budget.threadsLeft,
            total: entry.squire.budgets.threadsPerDay,
          }
        : null;
  if (budget === null) return null;
  if (budget.left === 0 && entry.budget.recommendingUntil !== undefined) {
    return resolve(
      msg("budget reached, recommending only until {time}", {
        time: formatTime(entry.budget.recommendingUntil),
      }),
    );
  }
  return card.kind === "steer"
    ? resolve(msg("{left} of {total} steers left today", budget))
    : resolve(msg("{left} of {total} threads left today", budget));
}

/**
 * Remaining hold time in ms. The server sends what remains rather than a deadline because no
 * client corrects its clock skew, so this counts from when the snapshot arrived locally.
 */
export function holdRemaining(receivedAt: number, executesInMs: number, now: number): number {
  return Math.min(executesInMs, Math.max(0, receivedAt + executesInMs - now));
}

/** The open card's mark while a newer action of its kind waits out its hold. */
export function squireSupersededNote(kind: SquireCardKind, resolve: MFunctionType): string {
  if (kind === "steer") return resolve(msg("A newer steer is about to send"));
  if (kind === "proposal") return resolve(msg("A newer thread is about to start"));
  return resolve(msg("A newer action is about to run"));
}

/** The paired hold's name, "Newer steer held", ahead of its countdown. */
export function squireHeldLabel(kind: SquireCardKind, resolve: MFunctionType): string {
  if (kind === "steer") return resolve(msg("Newer steer held"));
  if (kind === "proposal") return resolve(msg("Newer thread held"));
  return resolve(msg("Newer action held"));
}

/**
 * A question's suggested answer or next step, shown above its options. One that only
 * repeats the question or the title adds nothing.
 */
export function squireQuestionRecommendation(
  payload: Exclude<SquireCardPayload, UnknownUnionMember>,
  title: string,
): string | null {
  if (payload.type !== "question") return null;
  const text = payload.recommendation?.trim() ?? "";
  if (text === "" || text === payload.question?.trim() || text === title.trim()) return null;
  return text;
}

/** Why the agent asks for an approval, shown under its operation unless the card already says it. */
export function squireQuestionReason(
  payload: Extract<SquireCardPayload, { readonly type: "question" }>,
  title: string,
): string | null {
  const text = payload.reason?.trim() ?? "";
  return text === "" || text === payload.question.trim() || text === title.trim() ? null : text;
}

const MAX_VOCABULARY_HINTS = 100;

/** Transcription hints: "Squire" first, then the server's terms, each once. */
export function squireVocabularyHints(
  serverTerms: ReadonlyArray<string>,
  squireNames: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const hints: string[] = [];
  for (const raw of ["Squire", ...squireNames, ...serverTerms]) {
    const term = raw.trim();
    const key = term.toLowerCase();
    if (term === "" || seen.has(key)) continue;
    seen.add(key);
    hints.push(term);
    if (hints.length === MAX_VOCABULARY_HINTS) break;
  }
  return hints;
}

// ── Overlaps ──────────────────────────────────────────────────

type SquireOverlapPayload = Extract<SquireCardPayload, { readonly type: "overlap" }>;

/** Shared files an overlap card lists before folding the rest into "+N more". */
const SQUIRE_OVERLAP_PATHS_SHOWN = 5;

/** Overlap card: the shared files capped with "+N more", and the recommended order. */
export function squireOverlapView(
  payload: Pick<SquireOverlapPayload, "paths" | "recommendation">,
  resolve: MFunctionType,
  options: { readonly showAllPaths?: boolean } = {},
) {
  const shownPaths =
    options.showAllPaths === true
      ? payload.paths
      : payload.paths.slice(0, SQUIRE_OVERLAP_PATHS_SHOWN);
  const moreCount = payload.paths.length - shownPaths.length;
  return {
    shownPaths,
    moreLabel: moreCount > 0 ? resolve(msg("+{count} more", { count: moreCount })) : null,
    recommendation: payload.recommendation.trim() === "" ? null : payload.recommendation.trim(),
  };
}

/**
 * One thread of an overlap, named as its row would name it: title, provider, branch. The
 * provider is the thread's live instance name when the client has it, else the driver's.
 */
export function squireOverlapThreadLine(
  thread: Pick<SquireOverlapPayload["threads"][number], "provider" | "branch" | "pullRequest">,
  names: {
    readonly title: string | null;
    readonly instanceName: string | null;
    readonly driverName: (driver: string) => string | undefined;
  },
  resolve: MFunctionType,
) {
  const title = names.title?.trim() ?? "";
  const branch = thread.branch?.trim() ?? "";
  return {
    label: title === "" ? resolve(msg("Untitled thread")) : title,
    provider: names.instanceName ?? names.driverName(thread.provider) ?? thread.provider,
    branch: branch === "" ? null : branch,
    pullRequest: thread.pullRequest === undefined ? null : `#${thread.pullRequest}`,
  };
}

// ── Rules and origin labels ───────────────────────────────────

/** Mirrors the server's rule text so in English a saved rule reads exactly as its offer did. */
export function squireRuleText(
  rule: Pick<SquireRule, "effect" | "steerKind" | "targetKind">,
  names: { readonly squireName: string; readonly targetName: string },
  resolve: MFunctionType,
): string {
  const onThread = rule.targetKind === "thread";
  const { squireName: squire, targetName: target } = names;
  if (rule.steerKind === null) {
    if (rule.effect === "allow") {
      return onThread
        ? resolve(msg('{squire} may auto-create threads on "{target}"', { squire, target }))
        : resolve(msg("{squire} may auto-create threads in {target}", { squire, target }));
    }
    return onThread
      ? resolve(
          msg('{squire} asks first before creating threads on "{target}"', { squire, target }),
        )
      : resolve(msg("{squire} asks first before creating threads in {target}", { squire, target }));
  }
  const values = { squire, target, kind: rule.steerKind.replaceAll("-", "_") };
  if (rule.effect === "allow") {
    return onThread
      ? resolve(
          msg(
            '{squire} may auto-send {kind, select, rebase {rebase} rerun_checks {rerun checks} fix_failing_check {fix failing check} address_review {address review} continue {continue} other {other}} steers on "{target}"',
            values,
          ),
        )
      : resolve(
          msg(
            "{squire} may auto-send {kind, select, rebase {rebase} rerun_checks {rerun checks} fix_failing_check {fix failing check} address_review {address review} continue {continue} other {other}} steers on threads in {target}",
            values,
          ),
        );
  }
  return onThread
    ? resolve(
        msg(
          '{squire} asks first before sending {kind, select, rebase {rebase} rerun_checks {rerun checks} fix_failing_check {fix failing check} address_review {address review} continue {continue} other {other}} steers on "{target}"',
          values,
        ),
      )
    : resolve(
        msg(
          "{squire} asks first before sending {kind, select, rebase {rebase} rerun_checks {rerun checks} fix_failing_check {fix failing check} address_review {address review} continue {continue} other {other}} steers on threads in {target}",
          values,
        ),
      );
}

/** Origin labels, in the order the card shows them. */
/**
 * The voice note's speaker flag is client-asserted, so a card a voice turn raised
 * says so; "speaker not verified" only on an explicit `false`, since older rows omit the flag.
 */
type SquireOriginCard = Pick<SquireCardRow, "origin" | "routedTaskId" | "ruleId"> & {
  readonly speakerVerified?: boolean | null | undefined;
};

export function squireCardOriginLabels(
  card: SquireOriginCard,
  ruleFor: (ruleId: NonNullable<SquireCardRow["ruleId"]>) => {
    readonly effect: SquireRule["effect"];
    readonly text: string;
  } | null,
  resolve: MFunctionType,
): ReadonlyArray<string> {
  const labels: string[] = [];
  if (card.origin === "voice") {
    labels.push(
      card.speakerVerified === false
        ? resolve(msg("Voice note · speaker not verified"))
        : resolve(msg("Voice note")),
    );
  }
  if (card.origin === "sweep") labels.push(resolve(msg("Found by Lead")));
  if (card.routedTaskId !== null) labels.push(resolve(msg("Routed from Lead")));
  if (card.origin === "test")
    labels.push(resolve(msg("Test", { $context: "origin of a Squire card" })));
  const rule = card.ruleId === null ? null : ruleFor(card.ruleId);
  if (rule !== null) {
    labels.push(
      rule.effect === "allow"
        ? resolve(msg("Auto by rule: {rule}", { rule: rule.text }))
        : resolve(msg("Asked first by rule: {rule}", { rule: rule.text })),
    );
  }
  return labels;
}

/** The rule offer after an accept or an Undo; at the cap it reads the limit and cannot be saved. */
export function squireRuleOfferPrompt(offer: SquireRuleOffer, resolve: MFunctionType) {
  return {
    action:
      offer.effect === "allow"
        ? resolve(msg("Always allow this"))
        : resolve(msg("Always ask first for this")),
    text: offer.capReached ? resolve(msg("Rule limit reached; remove one in setup")) : offer.text,
    canSave: !offer.capReached,
    alternative: offer.capReached ? null : (offer.alternative ?? null),
  };
}

// ── Queue cards (shared by web and mobile) ────────────────────

/** A payload this build knows; the card shows only its row fields for a newer one. */
export type SquireKnownPayload = Exclude<SquireCardPayload, UnknownUnionMember>;

export const SQUIRE_ITEMS_PAGE_SIZE = 50;

export const SQUIRE_KIND_LABEL: Readonly<Record<SquireCardKind, string>> = {
  steer: msg("Action", { $context: "kind of a Squire card" }),
  question: msg("Question", { $context: "kind of a Squire card" }),
  overlap: msg("Overlap", { $context: "kind of a Squire card" }),
  proposal: msg("Proposal", { $context: "kind of a Squire card" }),
  fyi: msg("FYI"),
};

const RESOLUTION_LABEL: Readonly<Partial<Record<SquireCardResolution, string>>> = {
  accepted: msg("Accepted", { $context: "how a Squire card ended" }),
  answered: msg("Answered", { $context: "how a Squire card ended" }),
  declined: msg("Declined", { $context: "how a Squire card ended" }),
  cancelled: msg("Cancelled", { $context: "how a Squire card ended" }),
  dismissed: msg("Dismissed", { $context: "how a Squire card ended" }),
  undone: msg("Undone", { $context: "how a Squire card ended" }),
  executed: msg("Sent", { $context: "how a Squire card ended" }),
  outdated: msg("Outdated", { $context: "how a Squire card ended" }),
  expired: msg("Expired", { $context: "how a Squire card ended" }),
  denied: msg("Denied", { $context: "how a Squire card ended" }),
  failed: msg("Failed", { $context: "how a Squire card ended" }),
};

/** How a card that left the queue ended, for the one-line confirmation where it was. */
export function squireSettledLabel(
  card: Pick<SquireCardRow, "status"> & {
    readonly resolution?: SquireCardResolution | null | undefined;
  },
  resolve: MFunctionType,
): string {
  const byResolution = card.resolution == null ? undefined : RESOLUTION_LABEL[card.resolution];
  if (byResolution !== undefined) return resolve(byResolution);
  if (card.status === "dismissed")
    return resolve(msg("Dismissed", { $context: "how a Squire card ended" }));
  if (card.status === "outdated")
    return resolve(msg("Outdated", { $context: "how a Squire card ended" }));
  return resolve(msg("Done", { $context: "how a Squire card ended" }));
}

/** Only an open card takes a decision; a held one belongs to the hold banner. */
function squireCardActionable(row: Pick<SquireCardRow, "status">): boolean {
  return row.status === "open";
}

export type SquireRowAction =
  | { readonly type: "accept"; readonly label: string }
  | { readonly type: "expand"; readonly label: string }
  | { readonly type: "dismiss"; readonly label: string }
  | { readonly type: "inactivity" }
  | null;

/**
 * The inline primary on a compact row. A row has no payload, so anything whose answer needs
 * the card (a question's options, an overlap's order) expands instead of guessing.
 */
export function squireRowAction(
  row: Pick<SquireCardRow, "kind" | "status" | "fyiSource">,
  resolve: MFunctionType,
): SquireRowAction {
  if (!squireCardActionable(row)) return null;
  switch (row.kind) {
    case "steer":
      return { type: "accept", label: resolve(msg("Send steer")) };
    case "proposal":
      return {
        type: "accept",
        label: resolve(msg("Accept", { $context: "verb, accepts a proposal" })),
      };
    case "question":
      return {
        type: "expand",
        label: resolve(msg("Answer", { $context: "verb, answers a question" })),
      };
    case "overlap":
      return {
        type: "expand",
        label: resolve(msg("Review", { $context: "verb, opens the card" })),
      };
    case "fyi":
      // The inactivity check's accept is Keep and its dismiss pauses triggers, so it gets
      // both by name and never a plain Dismiss.
      return row.fyiSource === "inactivity"
        ? { type: "inactivity" }
        : { type: "dismiss", label: resolve(msg("Dismiss")) };
  }
}

/**
 * Whether a card offers "Follow up in thread". A question whose runtime request is still pending
 * (the card carries its live `request` copy) owns the thread's composer, so a follow-up draft
 * would stay hidden behind it; Answer is the action there.
 */
export function squireOffersFollowUp(payload: SquireKnownPayload): boolean {
  return payload.type === "question" && payload.request === undefined;
}

/** "Follow up in thread": a draft that quotes the question above what was already typed. */
export function squireFollowUpDraft(question: string, existing: string): string {
  const quoted = question
    .trim()
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const rest = existing.trim();
  if (quoted === ">") return existing;
  if (rest.startsWith(quoted)) return existing;
  return rest === "" ? `${quoted}\n\n` : `${quoted}\n\n${rest}`;
}

export interface SquireRuleNames {
  readonly squireName: (squireId: SquireId) => string;
  readonly targetName: (rule: Pick<SquireRule, "targetKind" | "targetId">) => string;
}

/** Origin labels, with a rule's exact text read from the raiser's rules once they load. */
export function squireCardOrigins(
  card: SquireOriginCard,
  rules: ReadonlyArray<SquireRule>,
  names: SquireRuleNames,
  resolve: MFunctionType,
): ReadonlyArray<string> {
  return squireCardOriginLabels(
    card,
    (ruleId) => {
      const rule = rules.find((candidate) => candidate.id === ruleId);
      if (rule === undefined) return null;
      return {
        effect: rule.effect,
        text: squireRuleText(
          rule,
          { squireName: names.squireName(rule.squireId), targetName: names.targetName(rule) },
          resolve,
        ),
      };
    },
    resolve,
  );
}

const OFFER_EXCLUDED_ORIGINS: ReadonlySet<string> = new Set([
  "voice",
  "webhook",
  "test",
  "sweep",
  "message",
]);

/**
 * "Always allow this" after accepting a steer or proposal, never for voice, webhook,
 * test, sweep, or message cards or an `other` steer. The server decides; this keeps a stray
 * offer off a card no rule could match.
 */
export function squireAcceptOffer(
  card: Pick<SquireCardRow, "kind" | "origin" | "steerKind">,
  offer: SquireRuleOffer | undefined,
  resolve: MFunctionType,
) {
  if (offer === undefined || offer.effect !== "allow") return null;
  if (card.kind !== "steer" && card.kind !== "proposal") return null;
  if (OFFER_EXCLUDED_ORIGINS.has(card.origin)) return null;
  if (card.kind === "steer" && (card.steerKind === null || card.steerKind === "other")) {
    return null;
  }
  return squireRuleOfferPrompt(offer, resolve);
}

/**
 * "Always ask first for this" after an Undo. The hold carries no origin, so this trusts
 * the server, which attaches the offer only to a card a rule could match.
 */
export function squireUndoOffer(offer: SquireRuleOffer | undefined, resolve: MFunctionType) {
  return offer === undefined || offer.effect !== "ask-first"
    ? null
    : squireRuleOfferPrompt(offer, resolve);
}

/** The button that swaps the offer's target for its wider alternative, or back. */
export function squireRuleOfferSwitchLabel(
  offer: SquireRuleOffer,
  target: "offer" | "alternative",
  resolve: MFunctionType,
): string {
  return target === "offer"
    ? resolve(
        msg(
          "{kind, select, project {Widen to the project} staveSpace {Widen to the space} staveSaga {Widen to the saga} other {Widen}}",
          { kind: offer.alternative?.targetKind ?? "other" },
        ),
      )
    : resolve(
        msg(
          "{kind, select, thread {Only this thread} project {Only this project} staveSpace {Only this space} other {Only this saga}}",
          { kind: offer.targetKind },
        ),
      );
}

/** The fields `squire.rule.create` takes for the offer or its one alternative target. */
export function squireOfferRuleInput(
  offer: SquireRuleOffer,
  target: "offer" | "alternative",
  card: Pick<SquireCardRow, "id" | "squireId">,
) {
  const where =
    target === "alternative" && offer.alternative !== undefined ? offer.alternative : offer;
  return {
    squireId: card.squireId,
    effect: offer.effect,
    actionClass: offer.actionClass,
    targetKind: where.targetKind,
    targetId: where.targetId,
    ...(offer.steerKind === undefined ? {} : { steerKind: offer.steerKind }),
    fromCardId: card.id,
  };
}

export function squireApprovalAnswer(decision: ProviderApprovalDecision): {
  readonly decision: ProviderApprovalDecision;
} {
  return { decision };
}

/**
 * The question shows once: the card's header already reads the title, which the server takes
 * from the question's first line. A body line or a panel question that only repeats it is
 * dropped; a longer question keeps its full text.
 */
export function squireQuestionRepeatsTitle(question: string, title: string): boolean {
  return question.trim() === title.trim();
}

/**
 * The panel's questions with the one the header already shows left blank. Answers key by
 * question id, so blanking the text changes nothing sent.
 */
export function squireQuestionPanelQuestions<Question extends { readonly question: string }>(
  questions: ReadonlyArray<Question>,
  title: string,
): ReadonlyArray<Question> {
  if (questions.length !== 1) return questions;
  const [only] = questions;
  return only !== undefined && squireQuestionRepeatsTitle(only.question, title)
    ? [{ ...only, question: "" }]
    : questions;
}

// ── Rooms ─────────────────────────────────────────────────────

const formatConfidence = (confidence: number) => confidence.toFixed(2);

/** Why a rule woke the recipients, in words; the server's `match` is detail, not the label. */
function squireRuleReason(rule: string, match: string, resolve: MFunctionType): string {
  const rules = resolve(msg("rules", { $context: "why a Squire got a room message" }));
  switch (rule) {
    case "mention":
      // A reroute records its own reason in `match`; a typed mention records the `@names`.
      return match === "" || match.startsWith("@")
        ? resolve(msg("mentioned", { $context: "why a Squire got a room message" }))
        : match;
    case "reply":
      return resolve(msg("reply", { $context: "why a Squire got a room message" }));
    case "scope": {
      const covered = match.replace(/^named\s+/, "");
      return covered === ""
        ? rules
        : resolve(
            msg("covers {scope}", { scope: covered, $context: "why a Squire got a room message" }),
          );
    }
    case "recent":
      return resolve(msg("recent reply", { $context: "why a Squire got a room message" }));
    default:
      return rules;
  }
}

/** The chip under a delivered post, e.g. "Routed to Research · Jev 0.72 · shown to Lead". */
export function squireRoutingChip(
  routing: SquireRouting,
  nameOf: (squireId: SquireId) => string,
  resolve: MFunctionType,
): string {
  const via = routing.via;
  if (via instanceof UnknownUnionMember)
    return resolve(msg("Routed", { $context: "a room message was delivered" }));
  if (via.kind === "pending") return resolve(msg("Routing…"));
  if (via.kind === "jev" && via.noReplyNeeded) {
    return resolve(
      msg("No reply needed · Jev {confidence}", { confidence: formatConfidence(via.confidence) }),
    );
  }
  if (routing.recipients.length === 0) {
    const nobody = resolve(msg("Nobody woken"));
    return via.kind === "rule" && via.rule === "none" && via.match.trim() !== ""
      ? `${nobody} · ${via.match}`
      : nobody;
  }
  const to = resolve(
    msg("Routed to {names}", { names: routing.recipients.map(nameOf).join(", ") }),
  );
  switch (via.kind) {
    case "rule":
      return `${to} · ${squireRuleReason(via.rule, via.match.trim(), resolve)}`;
    case "jev": {
      const jev = resolve(
        msg("Jev {confidence}", { confidence: formatConfidence(via.confidence) }),
      );
      return via.shownToLead
        ? `${to} · ${jev} · ${resolve(msg("shown to Lead"))}`
        : `${to} · ${jev}`;
    }
    case "fallback":
      return `${to} · ${resolve(msg("rules", { $context: "why a Squire got a room message" }))}`;
  }
}

/**
 * The unread dot. The server clears `unread` once the user's seen cursor moves; `seenLastPostAt`
 * is the room's `lastPostAt` when this client last showed the room, so the dot clears at once
 * and returns only for a newer post.
 */
export function squireRoomUnread(
  row: Pick<SquireRoomRow, "unread" | "muted" | "lastPostAt">,
  seenLastPostAt?: string | null,
): boolean {
  if (row.muted || !row.unread) return false;
  if (seenLastPostAt == null || row.lastPostAt === null) return true;
  return Date.parse(row.lastPostAt) > Date.parse(seenLastPostAt);
}

export interface SquireMentionCandidate {
  readonly squireId: SquireId;
  readonly name: string;
  readonly isLead: boolean;
}

/** The `@` token being typed at the cursor, if any. */
export function squireMentionQuery(
  text: string,
  cursor: number,
): { readonly start: number; readonly query: string } | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(before[at - 1]!)) return null;
  const query = before.slice(at + 1);
  return /\s/.test(query) ? null : { start: at, query };
}

/** Composer completion over the room's members and the Lead. */
export function squireMentionCompletions(
  query: string,
  members: ReadonlyArray<{ readonly squireId: SquireId; readonly name: string }>,
  lead: { readonly squireId: SquireId; readonly name: string } | null,
  limit = 8,
): ReadonlyArray<SquireMentionCandidate> {
  const needle = query.toLowerCase();
  const candidates: SquireMentionCandidate[] = members.map((member) => ({
    ...member,
    isLead: member.squireId === lead?.squireId,
  }));
  if (lead !== null && !candidates.some((c) => c.squireId === lead.squireId)) {
    candidates.push({ ...lead, isLead: true });
  }
  const rank = (name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith(needle)) return 0;
    return lower.split(/\s+/).some((word) => word.startsWith(needle)) ? 1 : -1;
  };
  return candidates
    .map((candidate) => ({ candidate, rank: rank(candidate.name) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.candidate.name.localeCompare(b.candidate.name))
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

export function applySquireMention(
  text: string,
  mention: { readonly start: number; readonly query: string },
  name: string,
): { readonly text: string; readonly cursor: number } {
  const end = mention.start + 1 + mention.query.length;
  const rest = text.slice(end);
  // Reuse a space already after the token, so the caret lands past it without doubling it.
  const spaced = /^\s/.test(rest);
  const inserted = spaced ? `@${name}` : `@${name} `;
  return {
    text: `${text.slice(0, mention.start)}${inserted}${rest}`,
    cursor: mention.start + inserted.length + (spaced ? 1 : 0),
  };
}

export const SQUIRE_ROOM_PORTRAIT_CAP = 3;
/** One page of the log, small enough to render without virtualizing. */
const SQUIRE_ROOM_PAGE_SIZE = 50;

/** The `squire.room.posts` input for the newest page (`before` null) or the page before a post. */
export function squireRoomPostsInput(roomId: SquireRoomId, before: SquireRoomPostId | null) {
  return before === null
    ? { roomId, limit: SQUIRE_ROOM_PAGE_SIZE }
    : { roomId, before, limit: SQUIRE_ROOM_PAGE_SIZE };
}

/** Names for every Squire in the environment; a Squire deleted since it posted reads as removed. */
export function squireRoomNameOf(
  squires: ReadonlyArray<Pick<SquireSnapshotEntry, "squire">>,
  resolve: MFunctionType,
): (squireId: SquireId) => string {
  const names = new Map(squires.map((entry) => [entry.squire.id, entry.squire.name]));
  return (squireId) => names.get(squireId) ?? resolve(msg("Removed Squire"));
}

export function squireRoomAuthorLabel(
  author: SquireParticipant,
  nameOf: (squireId: SquireId) => string,
  resolve: MFunctionType,
): string {
  switch (author.kind) {
    case "user":
      return resolve(msg("You", { $context: "author of the user's own message" }));
    case "system":
      return "Lecturn";
    case "lead":
    case "squire":
      return nameOf(author.squireId);
  }
}

export type SquireRoomLogRow =
  | { readonly kind: "system"; readonly post: SquireRoomPost }
  /** A bot post that woke another bot, shown as "Release → Research: ...". */
  | {
      readonly kind: "handoff";
      readonly post: SquireRoomPost;
      readonly from: SquireId;
      readonly to: ReadonlyArray<SquireId>;
    }
  | { readonly kind: "post"; readonly post: SquireRoomPost };

/** Server pages are newest first; the log reads oldest to newest. */
export function squireRoomLogRows(
  newestFirst: ReadonlyArray<SquireRoomPost>,
): ReadonlyArray<SquireRoomLogRow> {
  // `toReversed` is missing on Hermes, and lint rejects the mutating `reverse`.
  return newestFirst.reduceRight<SquireRoomLogRow[]>((rows, post) => {
    rows.push(squireRoomLogRow(post));
    return rows;
  }, []);
}

function squireRoomLogRow(post: SquireRoomPost): SquireRoomLogRow {
  const author = post.author;
  if (author.kind === "system") return { kind: "system", post };
  if (author.kind === "user" || post.routing.recipients.length === 0) {
    return { kind: "post", post };
  }
  return { kind: "handoff", post, from: author.squireId, to: post.routing.recipients };
}

/**
 * Members plus the Lead, less the author and whoever the post already reached. A post still
 * being routed has no recipients to correct yet.
 */
export function squireRoomRerouteTargets(
  room: Pick<SquireRoom, "members">,
  leadId: SquireId | null,
  post: Pick<SquireRoomPost, "author" | "routing">,
): ReadonlyArray<SquireId> {
  const via = post.routing.via;
  if (!(via instanceof UnknownUnionMember) && via.kind === "pending") return [];
  const authorId =
    post.author.kind === "squire" || post.author.kind === "lead" ? post.author.squireId : null;
  const reached = new Set(post.routing.recipients);
  const candidates = leadId === null ? room.members : [...room.members, leadId];
  return [...new Set(candidates)].filter((id) => id !== authorId && !reached.has(id));
}

export function squireRoomTtlLabel(hours: number, resolve: MFunctionType): string {
  if (hours % 24 === 0) {
    return resolve(
      msg("{count, plural, one {{count} day} other {{count} days}}", { count: hours / 24 }),
    );
  }
  return resolve(
    msg("{count, plural, one {{count} hour} other {{count} hours}}", { count: hours }),
  );
}

export const squireRoomTtlHours = (room: Pick<SquireRoom, "idleTtlSeconds">) =>
  Math.max(1, Math.round(room.idleTtlSeconds / 3600));

/** The open `@` completion at the cursor: the members and the Lead whose names match. */
export function squireRoomMentionState(
  text: string,
  cursor: number,
  members: ReadonlyArray<{ readonly squireId: SquireId; readonly name: string }>,
  lead: { readonly squireId: SquireId; readonly name: string } | null,
): {
  readonly mention: { readonly start: number; readonly query: string };
  readonly candidates: ReadonlyArray<SquireMentionCandidate>;
} | null {
  const mention = squireMentionQuery(text, cursor);
  if (mention === null) return null;
  const candidates = squireMentionCompletions(mention.query, members, lead);
  return candidates.length === 0 ? null : { mention, candidates };
}

/** Arrow keys wrap through the completion list. */
export function squireMentionStep(index: number, count: number, delta: 1 | -1): number {
  if (count === 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/**
 * The post to mark read now, or null: only while the newest post is on screen (the view is
 * focused and showing the end of the log), once per newest post.
 */
export function squireRoomMarkReadTarget(input: {
  readonly newestPostId: SquireRoomPostId | null;
  readonly lastMarkedPostId: SquireRoomPostId | null;
  readonly showingNewest: boolean;
  readonly canMarkRead: boolean;
}): SquireRoomPostId | null {
  const { newestPostId } = input;
  if (newestPostId === null || !input.showingNewest || !input.canMarkRead) return null;
  return newestPostId === input.lastMarkedPostId ? null : newestPostId;
}

// ── Card evidence, timelines, and Lead items (shared by web and mobile) ──

/** Text that reads the same to the user: spacing and case aside. */
export function squireSameText(a: string, b: string): boolean {
  const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
  return normalize(a) === normalize(b);
}

/** Who raised an item, as rows and timelines name it: the Lead's own items read "Lead". */
export function squireRaiserLabel(
  raiser: Pick<Squire, "name" | "role">,
  resolve: MFunctionType,
): string {
  return raiser.role === "lead"
    ? resolve(msg("Lead", { $context: "the Squire that leads the others" }))
    : raiser.name;
}

/**
 * What a row points at, by name: its thread; for a thread proposal the project it would start
 * in; for a Squire proposal the project it would watch first (only thread proposals carry a
 * provider, and room and control proposals no project); otherwise the row's project.
 */
export function squireRowTargetName(
  row: Pick<SquireCardRow, "kind" | "targetThreadId" | "proposalProvider">,
  names: {
    readonly threadTitle: string | null;
    readonly projectTitle: string | null;
    /** Overlap rows: how many threads it names, once its card loads. Its title names them. */
    readonly overlapThreads?: number | null;
  },
  resolve: MFunctionType,
): string | null {
  if (row.targetThreadId !== null) return names.threadTitle;
  const project = names.projectTitle;
  if (row.kind === "overlap" && names.overlapThreads != null) {
    const threads = resolve(
      msg("{count, plural, one {{count} thread} other {{count} threads}}", {
        count: names.overlapThreads,
      }),
    );
    return project === null ? threads : `${threads} · ${project}`;
  }
  if (project === null) return null;
  if (row.kind !== "proposal") return project;
  return row.proposalProvider === undefined
    ? `${resolve(msg("New Squire"))} · ${project}`
    : `${resolve(msg("New thread"))} · ${project}`;
}

/** The budget a card would spend; only an open card is still deciding. */
export function squireCardCaption(
  card: Pick<SquireCardRow, "kind" | "caption" | "status">,
  entry: Parameters<typeof squireBudgetCaption>[1] | null,
  formatTime: (iso: string) => string,
  resolve: MFunctionType,
): string | null {
  if (card.status !== "open") return null;
  return entry === null ? card.caption : squireBudgetCaption(card, entry, formatTime, resolve);
}

export type SquireChipTone = "failing" | "passing" | "pending" | "neutral";

export interface SquireChip {
  readonly key: string;
  readonly label: string;
  readonly tone: SquireChipTone;
}

const MERGEABLE_LABEL: Readonly<
  Record<NonNullable<SquirePullRequestSnapshot["mergeable"]>, string>
> = {
  mergeable: msg("mergeable", { $context: "pull request state" }),
  "blocked-by-checks": msg("blocked by checks"),
  "blocked-by-review": msg("blocked by review"),
  conflicts: msg("conflicts", { $context: "pull request state" }),
};

/** PR chips: "2/14 failing", "review approved", "mergeable". */
export function squirePullRequestChips(
  pr: SquirePullRequestSnapshot,
  resolve: MFunctionType,
): ReadonlyArray<SquireChip> {
  const chips: SquireChip[] = [];
  const total = pr.checks.passed + pr.checks.failed;
  if (total > 0) {
    chips.push(
      pr.checks.failed > 0
        ? {
            key: "checks",
            label: resolve(msg("{failed}/{total} failing", { failed: pr.checks.failed, total })),
            tone: "failing",
          }
        : {
            key: "checks",
            label: resolve(msg("{passed}/{total} passing", { passed: total, total })),
            tone: "passing",
          },
    );
  }
  switch (pr.review) {
    case "approved":
      chips.push({ key: "review", label: resolve(msg("review approved")), tone: "passing" });
      break;
    case "changes-requested":
      chips.push({ key: "review", label: resolve(msg("changes requested")), tone: "failing" });
      break;
    case "review-required":
      chips.push({ key: "review", label: resolve(msg("review required")), tone: "pending" });
      break;
    default:
      break;
  }
  if (pr.merged)
    chips.push({
      key: "state",
      label: resolve(msg("merged", { $context: "pull request state" })),
      tone: "neutral",
    });
  else if (pr.closed)
    chips.push({
      key: "state",
      label: resolve(msg("closed", { $context: "pull request state" })),
      tone: "neutral",
    });
  else if (pr.mergeable !== null) {
    chips.push({
      key: "mergeable",
      label: resolve(MERGEABLE_LABEL[pr.mergeable]),
      tone: pr.mergeable === "mergeable" ? "passing" : "failing",
    });
  }
  return chips;
}

export function squireDiffStatsLabel(
  stats: { readonly files: number },
  resolve: MFunctionType,
): string {
  return resolve(
    msg("{count, plural, one {{count} file} other {{count} files}}", { count: stats.files }),
  );
}

/**
 * "waiting <age>": a question waits from when its thread asked, which can be long before
 * the card was raised; every other item, and a question raised before the ask was recorded,
 * from the card itself.
 */
export function squireWaitingSince(row: Pick<SquireCardRow, "createdAt" | "requestedAt">): string {
  return row.requestedAt ?? row.createdAt;
}

/**
 * Why on a question card, when the Squire left no note and the trigger no quote:
 * how long the thread has been waiting. `age` is the row's own age text, "now" for one that
 * just started, or null when unknown.
 */
export function squireQuestionWhyFallback(
  threadTitle: string | null,
  age: "now" | { readonly text: string } | null,
  resolve: MFunctionType,
): string {
  const thread = threadTitle?.trim() ?? "";
  if (thread === "") {
    if (age === null) return resolve(msg("This thread is waiting on you"));
    if (age === "now") return resolve(msg("This thread just started waiting on you"));
    return resolve(msg("This thread has been waiting on you for {time}", { time: age.text }));
  }
  if (age === null) return resolve(msg("{thread} is waiting on you", { thread }));
  if (age === "now") return resolve(msg("{thread} just started waiting on you", { thread }));
  return resolve(msg("{thread} has been waiting on you for {time}", { thread, time: age.text }));
}

/**
 * Why text, or "" when it only repeats the card's title or its thread's title: a Why that
 * names the thread says nothing, so the card falls back to how long it has waited.
 */
export function squireWhyText(
  why: string,
  titles: { readonly title: string; readonly threadTitle: string | null },
): string {
  const text = why.trim();
  if (text === "" || squireSameText(text, titles.title)) return "";
  return titles.threadTitle !== null && squireSameText(text, titles.threadTitle) ? "" : text;
}

type SquireControlPayload = Extract<SquireKnownPayload, { readonly type: "control" }>;

/** A control proposal as one readable line: "Pause Research: <reason>". */
export function squireControlText(
  payload: Pick<SquireControlPayload, "action" | "squireId" | "cardIds" | "toSquireId">,
  nameOf: (squireId: SquireId) => string,
  reason: string,
  resolve: MFunctionType,
): string {
  const name = payload.squireId === null ? null : nameOf(payload.squireId);
  const count = payload.cardIds?.length ?? 0;
  let text: string;
  switch (payload.action) {
    case "pause":
      text =
        name === null ? resolve(msg("Pause a Squire")) : resolve(msg("Pause {name}", { name }));
      break;
    case "resume":
      text =
        name === null ? resolve(msg("Resume a Squire")) : resolve(msg("Resume {name}", { name }));
      break;
    case "rescope":
      text =
        name === null
          ? resolve(msg("Change a Squire's scope"))
          : resolve(msg("Change {name}'s scope", { name }));
      break;
    case "forward":
      text =
        payload.toSquireId === undefined
          ? resolve(
              msg(
                "{count, plural, =0 {Forward an item to another Squire} one {Forward {count} item to another Squire} other {Forward {count} items to another Squire}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, =0 {Forward an item to {name}} one {Forward {count} item to {name}} other {Forward {count} items to {name}}}",
                { count, name: nameOf(payload.toSquireId) },
              ),
            );
      break;
    case "merge":
      text = resolve(
        msg(
          "{count, plural, =0 {Merge duplicate items} one {Merge {count} item into one} other {Merge {count} items into one}}",
          { count },
        ),
      );
      break;
  }
  const why = reason.trim();
  return why === "" ? text : resolve(msg("{proposal}: {reason}", { proposal: text, reason: why }));
}

type SquireProposalCardPayload = Extract<SquireKnownPayload, { readonly type: "squire-proposal" }>;

/** Scope as names: whole projects, Stave spaces and sagas, threads; exclusions counted. */
export function squireProposalScopeLabels(
  grants: ReadonlyArray<SquireGrantInput>,
  names: {
    readonly project: (projectId: string) => string | null;
    readonly thread: (threadId: string) => string | null;
  },
  resolve: MFunctionType,
): ReadonlyArray<string> {
  const labels: string[] = [];
  let excluded = 0;
  for (const grant of grants) {
    switch (grant.kind) {
      case "project":
        labels.push(names.project(grant.targetId) ?? resolve(msg("A project")));
        break;
      case "staveSpace":
        labels.push(resolve(msg("Space {id}", { id: grant.targetId })));
        break;
      case "staveSaga":
        labels.push(resolve(msg("Saga {id}", { id: grant.targetId })));
        break;
      case "thread":
        labels.push(names.thread(grant.targetId) ?? resolve(msg("A thread")));
        break;
      case "exclusion":
        excluded++;
        break;
    }
  }
  if (excluded > 0)
    labels.push(
      resolve(
        msg("{count, plural, one {{count} thread excluded} other {{count} threads excluded}}", {
          count: excluded,
        }),
      ),
    );
  return labels;
}

/**
 * What a proposal card reads: the name and scope in full, each on its own line, and
 * the permissions apart from them, so a long scope never squeezes the name.
 */
export function squireProposalCardText(
  proposal: Pick<SquireProposalCardPayload, "name" | "brief" | "grants" | "permissions">,
  names: Parameters<typeof squireProposalScopeLabels>[1],
  resolve: MFunctionType,
) {
  const scope = squireProposalScopeLabels(proposal.grants, names, resolve);
  const brief = proposal.brief.trim();
  return {
    name: proposal.name.trim(),
    scope: scope.length === 0 ? resolve(msg("No scope yet")) : scope.join(" · "),
    permissions: squireProposalPermissionsLabel(proposal.permissions, resolve),
    brief: brief === "" ? null : brief,
  };
}

const PALETTE_LABEL: Readonly<Record<SquireProposalCardPayload["companion"]["palette"], string>> = {
  brass: msg("Brass", { $context: "colour name" }),
  moonstone: msg("Moonstone", { $context: "colour name" }),
  sage: msg("Sage", { $context: "colour name" }),
  rose: msg("Rose", { $context: "colour name" }),
  gold: msg("Gold", { $context: "colour name" }),
};

/**
 * The palette's name beside its swatch on a proposal card: the still bust's cloth tint is
 * subtle at card size and its halo stays warm on every palette, so the name tells proposals
 * apart.
 */
export function squireProposalPaletteLabel(
  palette: SquireProposalCardPayload["companion"]["palette"],
  resolve: MFunctionType,
): string {
  return resolve(PALETTE_LABEL[palette]);
}

/** "Recommend only" for a Lead-proposed Squire's default; otherwise each class that differs from it. */
export function squireProposalPermissionsLabel(
  permissions: SquirePermissions,
  resolve: MFunctionType,
): string {
  const parts: string[] = [];
  if (permissions.steer === "off") parts.push(resolve(msg("Steer Off")));
  if (permissions.steer === "auto") parts.push(resolve(msg("Steer Auto")));
  if (permissions.createThread === "off") parts.push(resolve(msg("Create thread Off")));
  if (permissions.createThread === "auto") parts.push(resolve(msg("Create thread Auto")));
  const notify = permissions.notify === "on" ? null : resolve(msg("Notify off"));
  if (parts.length === 0) parts.push(resolve(msg("Recommend only")));
  return [...parts, ...(notify === null ? [] : [notify])].join(" · ");
}

// ── Lead intro ────────────────────────────────────────────────

/** The name a new Lead is created with; a Lead still called this introduces itself as "your Lead". */
const SQUIRE_LEAD_DEFAULT_NAME = "Lead";

/** "Hi, I'm your Lead.", or under the name the user gave it. */
export function squireLeadHello(name: string, resolve: MFunctionType): string {
  const trimmed = name.trim();
  return trimmed === "" || trimmed.toLowerCase() === SQUIRE_LEAD_DEFAULT_NAME.toLowerCase()
    ? resolve(msg("Hi, I'm your Lead."))
    : resolve(msg("Hi, I'm {name}, your Lead.", { name: trimmed }));
}

/** Starts the paid onboarding turn from the intro. */
export const SQUIRE_LEAD_INTRO_START_LABEL = msg("Look over my threads");

/**
 * The Lead's fixed first message, so meeting it costs no provider turn. Mobile has no New
 * Squire or composer of its own on the Lead's screen, so it points elsewhere.
 */
export function squireLeadIntro(
  surface: "desktop" | "mobile",
  resolve: MFunctionType,
): ReadonlyArray<string> {
  const label = resolve(SQUIRE_LEAD_INTRO_START_LABEL);
  return [
    resolve(
      msg(
        "Squires keep watch over your threads. When one finishes, stalls, or waits on you, its Squire stays quiet, asks you to decide, or acts within the permissions you set.",
      ),
    ),
    surface === "mobile"
      ? resolve(
          msg(
            "I can propose Squires that fit your work, or you can add one with New Squire on desktop or web.",
          ),
        )
      : resolve(
          msg("I can propose Squires that fit your work, or you can add one with New Squire."),
        ),
    surface === "mobile"
      ? resolve(
          msg(
            "Each Squire's rules are at the bottom of its screen. Accepting a recommendation can save one with Always allow this.",
          ),
        )
      : resolve(
          msg(
            "Each Squire's rules are in its settings. Accepting a recommendation can save one with Always allow this.",
          ),
        ),
    surface === "mobile"
      ? resolve(
          msg(
            "Open Chat to ask me anything, or tap {label} and I'll suggest a few. That runs one turn on my provider.",
            { label },
          ),
        )
      : resolve(
          msg(
            "Ask me anything below, or choose {label} and I'll suggest a few. That runs one turn on my provider.",
            { label },
          ),
        ),
  ];
}

/**
 * The intro shows until onboarding has run and while the Lead's home thread is still empty, so
 * a question asked below or a look-over started anywhere ends it. A Lead that cannot run (no
 * provider, paused) has nothing to offer here. `homeVisibleItemCount` is null until the home
 * thread loads, which keeps the intro from flashing over an existing conversation.
 */
export function squireLeadShowsIntro(input: {
  readonly lead: Pick<Squire, "onboardedAt" | "lifecycle" | "status">;
  readonly homeVisibleItemCount: number | null;
}): boolean {
  return (
    input.lead.onboardedAt === null &&
    input.lead.lifecycle === "ready" &&
    input.lead.status === "active" &&
    input.homeVisibleItemCount === 0
  );
}

// ── Approvals in a Squire's chat ──────────────────────────────

export type SquireApprovalPhase = "open" | "sending" | "closed";

const SQUIRE_APPROVAL_PHASE: Readonly<
  Partial<Record<SquireCardRow["status"], SquireApprovalPhase>>
> = {
  open: "open",
  accepting: "sending",
  executing: "sending",
  resolved: "closed",
  executed: "closed",
  dismissed: "closed",
  outdated: "closed",
};

export interface SquireApprovalEntry<Row> {
  readonly row: Row;
  readonly createdAt: string;
  readonly phase: SquireApprovalPhase;
  /** A closed row's outcome: "Sent", "Denied", "Expired"; null until it closes. */
  readonly outcome: string | null;
  readonly expired: boolean;
}

/**
 * What a Squire's chat shows inline, oldest first, at the time each was raised. Holds keep their
 * banner; FYIs no longer render, save an open inactivity check. On a chat-first server a row lives
 * in its raiser's chat. Older servers list the Lead's combined queue, so the Lead keeps its own.
 */
export function squireApprovalEntries<
  Row extends Pick<
    SquireCardRow,
    "kind" | "status" | "squireId" | "createdAt" | "resolution" | "fyiSource"
  >,
>(
  rows: ReadonlyArray<Row>,
  chat: {
    readonly squireId: SquireId;
    readonly isLead: boolean;
    readonly chatFirst: boolean;
  },
  resolve: MFunctionType,
): ReadonlyArray<SquireApprovalEntry<Row>> {
  const entries: Array<SquireApprovalEntry<Row>> = [];
  for (const row of rows) {
    // The inactivity check is an FYI only in name: unanswered, automation pauses.
    if (row.kind === "fyi") {
      // Without chat-first a server's `squire_notify` text has no other surface.
      if (row.status !== "open" || (chat.chatFirst && row.fyiSource !== "inactivity")) continue;
    }
    if (row.status === "held") continue;
    const phase = SQUIRE_APPROVAL_PHASE[row.status];
    if (phase === undefined) continue;
    if ((chat.chatFirst || chat.isLead) && row.squireId !== chat.squireId) continue;
    entries.push({
      row,
      createdAt: row.createdAt,
      phase,
      outcome: phase === "closed" ? squireSettledLabel(row, resolve) : null,
      expired: row.resolution === "expired",
    });
  }
  return [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

type SquireAllowRuleRow = Pick<SquireCardRow, "id" | "squireId" | "allowRuleOffer">;

/**
 * The rule "Always allow" and "Always allow next time" would save, or null where the row offers
 * none: the server leaves `allowRuleOffer` off cards no rule could apply to, and a Squire at its
 * rule cap cannot save another.
 */
export function squireAllowRuleInput(row: SquireAllowRuleRow) {
  const offer = row.allowRuleOffer;
  if (offer === undefined || offer.effect !== "allow" || offer.capReached) return null;
  return squireOfferRuleInput(offer, "offer", row);
}

export interface SquireApprovalControls {
  /** "Allow once", or a proposal's own verb; null where a row takes no accept. */
  readonly allow: string | null;
  readonly alwaysAllow: boolean;
  /** "Deny" on an approval, "Dismiss" on a question or overlap; null once closed. */
  readonly deny: string | null;
  /** The inactivity check's Keep and Pause. */
  readonly inactivity: boolean;
  /** "Always allow next time" on an expired approval a rule could have covered. */
  readonly allowNextTime: boolean;
}

const SQUIRE_PROPOSAL_ALLOW_LABEL: Readonly<Record<string, string>> = {
  "squire-proposal": msg("Accept", { $context: "verb, accepts a proposal" }),
  "room-proposal": msg("Open room"),
};

/** The buttons a chat row offers. `payload` is null while the card loads; labels fall back. */
export function squireApprovalControls(
  entry: SquireApprovalEntry<SquireAllowRuleRow & Pick<SquireCardRow, "kind" | "fyiSource">>,
  payload: SquireKnownPayload | null,
  resolve: MFunctionType,
): SquireApprovalControls {
  const { row } = entry;
  const closed = {
    allow: null,
    alwaysAllow: false,
    deny: null,
    inactivity: false,
    allowNextTime: false,
  };
  if (entry.phase !== "open") {
    return {
      ...closed,
      allowNextTime: entry.expired && squireAllowRuleInput(row) !== null,
    };
  }
  switch (row.kind) {
    case "fyi":
      return row.fyiSource === "inactivity"
        ? { ...closed, inactivity: true }
        : { ...closed, deny: resolve(msg("Dismiss")) };
    case "question":
    case "overlap":
      return { ...closed, deny: resolve(msg("Dismiss")) };
    case "steer":
    case "proposal":
      return {
        ...closed,
        allow: resolve(SQUIRE_PROPOSAL_ALLOW_LABEL[payload?.type ?? ""] ?? msg("Allow once")),
        alwaysAllow: squireAllowRuleInput(row) !== null,
        deny: resolve(msg("Deny")),
      };
  }
}

/**
 * Where the chat's jump pill goes: the oldest row still waiting on the user, which may have
 * scrolled far above, and how many are waiting.
 */
export function squireOpenApprovalJump(
  entries: ReadonlyArray<SquireApprovalEntry<Pick<SquireCardRow, "id" | "kind" | "fyiSource">>>,
  resolve: MFunctionType,
): { readonly cardId: SquireCardRow["id"]; readonly label: string } | null {
  const waiting = entries.filter(
    (entry) =>
      entry.phase === "open" && (entry.row.kind !== "fyi" || entry.row.fyiSource === "inactivity"),
  );
  const oldest = waiting[0];
  if (oldest === undefined) return null;
  return {
    cardId: oldest.row.id,
    label: resolve(
      msg("{count, plural, one {{count} needs you} other {{count} need you}}", {
        count: waiting.length,
      }),
    ),
  };
}

/**
 * One `squire.items.markOpened` per card per session: the first open cancels the card's phone
 * escalation, and a card some surface already opened needs none. A failed send releases it.
 */
export function createSquireOpenedTracker() {
  const sent = new Set<string>();
  const key = (environmentId: EnvironmentId, cardId: SquireCardRow["id"]) =>
    JSON.stringify([environmentId, cardId]);
  return {
    /** True when this open should be sent, and records it as sent. */
    take(
      environmentId: EnvironmentId,
      cardId: SquireCardRow["id"],
      openedAt: string | null | undefined,
    ): boolean {
      const id = key(environmentId, cardId);
      if (sent.has(id)) return false;
      sent.add(id);
      return openedAt == null;
    },
    release(environmentId: EnvironmentId, cardId: SquireCardRow["id"]): void {
      sent.delete(key(environmentId, cardId));
    },
  };
}

export type SquireApprovalResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

/**
 * "Always allow": runs it, then saves the rule. A rule is saved only once the accept went
 * through, so a refused or outdated approval never leaves a rule behind.
 */
export async function runSquireAlwaysAllow(
  row: SquireAllowRuleRow,
  deps: {
    readonly accept: () => Promise<SquireApprovalResult>;
    readonly saveRule: (
      input: NonNullable<ReturnType<typeof squireAllowRuleInput>>,
    ) => Promise<SquireApprovalResult>;
  },
  resolve: MFunctionType,
): Promise<SquireApprovalResult> {
  const input = squireAllowRuleInput(row);
  if (input === null)
    return { ok: false, error: resolve(msg("This approval cannot become a rule.")) };
  const accepted = await deps.accept();
  if (!accepted.ok) return accepted;
  return deps.saveRule(input);
}

// ── Sidebar state ─────────────────────────────────────────────

export type SquireSidebarState = "needs-you" | "working" | "unread" | "none";

/**
 * One state per Squire. An open decision is the one thing that waits on the user, ahead of a
 * working Squire, whose messages count as unread only once they settle.
 */
export function squireSidebarState(
  entry: Pick<SquireSnapshot, "squire" | "openDecisionCount" | "held" | "lastMessageAt">,
  homeShell: (HomeThreadShell & { readonly lastVisitedAt?: string | null | undefined }) | null,
): SquireSidebarState {
  if (entry.openDecisionCount > 0) return "needs-you";
  if (squireEntryIndicator(entry, homeShell).state === "working") return "working";
  const lastMessageAt = entry.lastMessageAt;
  if (lastMessageAt === undefined || homeShell === null) return "none";
  const lastVisitedAt = homeShell.lastVisitedAt;
  // Older servers omit the watermark; they also never send `lastMessageAt`.
  if (lastVisitedAt == null) return "unread";
  return Date.parse(lastMessageAt) > Date.parse(lastVisitedAt) ? "unread" : "none";
}

/** A Squire tool's bare name, however the provider namespaces it. */
function squireToolName(toolName: string | null | undefined): string | null {
  if (toolName == null) return null;
  return (
    /(?:^|[._:/\s-])(squire_[a-z_]+|send_to_user)$/i.exec(toolName.trim())?.[1]?.toLowerCase() ??
    null
  );
}

export function isSquireStayQuietTool(toolName: string | null | undefined): boolean {
  return squireToolName(toolName) === "squire_stay_quiet";
}

/** One timeline item as the quiet rule reads it; null for anything else. */
export interface SquireQuietRunSignal {
  readonly runId: string | null | undefined;
  readonly toolName?: string | null | undefined;
  /** A message the user wrote themselves. */
  readonly userMessage?: boolean;
}

/**
 * Runs whose text stays out of the chat. One batch can cover many events, so stay-quiet on one
 * thread does not silence a notify on another: a run is quiet only if it called stay-quiet, raised
 * nothing, and the user did not start it.
 */
export function squireQuietRunIds<T, RunId extends string>(
  items: ReadonlyArray<T>,
  read: (item: T) => (SquireQuietRunSignal & { readonly runId: RunId | null | undefined }) | null,
): ReadonlySet<RunId> {
  const quiet = new Set<RunId>();
  const spoke = new Set<RunId>();
  for (const item of items) {
    const signal = read(item);
    if (signal === null || signal.runId == null) continue;
    if (signal.userMessage === true) spoke.add(signal.runId);
    const name = squireToolName(signal.toolName);
    if (name === "squire_stay_quiet") quiet.add(signal.runId);
    else if (name !== null && SQUIRE_SPEAKING_TOOLS.has(name)) spoke.add(signal.runId);
  }
  for (const runId of spoke) quiet.delete(runId);
  return quiet;
}

// ── Squire updates in a home thread ───────────────────────────

/**
 * How a timeline item takes part in a Squire home thread's update groups. A `wake` is a
 * delivered event batch and opens an update; `update` is what that wake's turn produced; a
 * `user` message ends a run of updates; `keep` stays visible and also ends it (a turn still
 * running, a card or question waiting on the user).
 */
export type SquireUpdateItemRole = "wake" | "update" | "user" | "keep";

export interface SquireUpdateGroup {
  /** Index of the first item, the first wake. */
  readonly start: number;
  /** Exclusive. */
  readonly end: number;
}

/**
 * Spans of Squire wakes and what their turns did short of speaking. A home thread reads as its
 * messages: such a span shows nothing, even one wake. Assistant text is a `keep` for the caller,
 * so it ends a span and never hides inside one, and a text-free span has nothing to show.
 */
export function squireUpdateGroups<T>(
  items: ReadonlyArray<T>,
  roleOf: (item: T) => SquireUpdateItemRole,
): ReadonlyArray<SquireUpdateGroup> {
  const groups: SquireUpdateGroup[] = [];
  let start: number | null = null;
  const close = (end: number) => {
    if (start !== null) groups.push({ start, end });
    start = null;
  };
  items.forEach((item, index) => {
    const role = roleOf(item);
    if (role === "wake") start ??= index;
    else if (role !== "update") close(index);
  });
  close(items.length);
  return groups;
}
