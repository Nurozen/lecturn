/**
 * Lecturn fork extension points for the V2 orchestrator: fork features register a contribution
 * (`hooks.register({ name, aroundCommand })` at layer build) instead of editing upstream V2 call
 * sites, and with none registered every call is a no-op. Registration is scoped to its layer and
 * contributions are read per call, so one may depend on OrchestratorV2 without a cycle.
 */
import type {
  MessageId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadContextualOption,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  ThreadImportOrigin,
} from "@lecturn/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type { ProjectCommand } from "../ProjectCommands.ts";

/**
 * A contribution refused the command, turn or session start. `reason` is
 * user-facing. For beforeTurnStart, `disposition: "cancelled"` means the user
 * (or a lifecycle change) withdrew the turn: the run settles as cancelled, not
 * failed, so it does not hold the thread's queue the way a provider failure does.
 */
export class LecturnHookRejectedError extends Schema.TaggedError<LecturnHookRejectedError>()(
  "LecturnHookRejectedError",
  {
    hook: Schema.String,
    contribution: Schema.String,
    reason: Schema.String,
    disposition: Schema.optional(Schema.Literals(["failed", "cancelled"])),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export type LecturnCommandAdmissionInput =
  | {
      readonly scope: "thread";
      readonly command: OrchestrationV2ServerCommand;
    }
  | {
      readonly scope: "project";
      readonly command: ProjectCommand;
    };

export interface LecturnTurnStartInput {
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  /** The run's user message as stored (before any augmentation). */
  readonly message: OrchestrationV2ConversationMessage;
  /** True for a `/compact` run; augmentation is ignored for it. */
  readonly compaction: boolean;
  /** True when a stopped turn goes on natively: no prompt is sent, so augmentation is ignored. */
  readonly nativeResume?: boolean;
}

/**
 * Not ready to start yet (Contextual: a conflict awaits review). The start
 * attempt ends without touching the run, which stays "starting", and the
 * effect worker re-schedules it, so a held turn never occupies a worker slot.
 */
export interface LecturnTurnStartDeferral {
  /** Re-attempt the start after at most this long. */
  readonly retryAfterMs: number;
  /** Logged and stored on the outbox row (last_error); not shown to users. */
  readonly reason: string;
  /**
   * Optional early wake: completes when the hold may have cleared. Run in a
   * detached fiber bounded by `retryAfterMs`; never holds a worker slot.
   */
  readonly wake?: Effect.Effect<void>;
}

export interface LecturnTurnStartDecision {
  /**
   * Provider-only context placed before the user text for this turn. Never
   * persisted as a message. Multiple contributions are joined in order.
   */
  readonly contextPrefix?: string;
  /**
   * Hold the turn: later contributions are not called for this attempt and
   * the whole chain runs again on the next attempt (be idempotent per run id).
   */
  readonly defer?: LecturnTurnStartDeferral;
}

/**
 * Fixed contribution order, whatever the registration timing (server.ts builds layers in parallel);
 * first is the outermost wrapper and first beforeTurnStart. The Squire allowlist is outermost,
 * policy refuses before Contextual prepares, and provider work admission claims foreground last so
 * a held turn never pauses the background decision writer. Unknown names run after these.
 */
export const LECTURN_HOOK_ORDER: ReadonlyArray<string> = [
  "squire",
  "team-provider-policy",
  "stave",
  "contextual",
  "provider-work-admission",
];

const hookRank = (name: string) => {
  const index = LECTURN_HOOK_ORDER.indexOf(name);
  return index < 0 ? LECTURN_HOOK_ORDER.length : index;
};

/** Inserts after every contribution of the same or lower rank (stable). */
const insertContribution = (
  all: ReadonlyArray<LecturnOrchestrationHooksContribution>,
  contribution: LecturnOrchestrationHooksContribution,
): ReadonlyArray<LecturnOrchestrationHooksContribution> => {
  const rank = hookRank(contribution.name);
  const at = all.findIndex((entry) => hookRank(entry.name) > rank);
  return at < 0 ? [...all, contribution] : [...all.slice(0, at), contribution, ...all.slice(at)];
};

export interface LecturnProviderSessionOpenInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerInstanceId: ProviderInstanceId;
  /** The instance's driver kind (codex, claudeAgent, ...). */
  readonly driverKind: string;
  /** The session working directory: thread worktree or project root. */
  readonly cwd: string | null;
}

/** A launch is about to provision a new per-thread worktree under a project. */
export interface LecturnWorktreeProvisionInput {
  readonly projectId: ProjectId;
  /** The project's workspace root (where the worktree's repository lives). */
  readonly workspaceRoot: string;
  /** Absent when a caller only checks the request before the launch. */
  readonly threadId?: ThreadId;
}

/** A checkpoint rollback is about to restore files into a thread's checkout. */
export interface LecturnCheckpointRestoreInput {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  /** The thread's project workspace root. */
  readonly workspaceRoot: string;
  /** The checkpoint scope's working directory (what the restore rewrites). */
  readonly scopeCwd: string;
}

export interface LecturnRunTerminalNotice {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly status: OrchestrationV2Run["status"];
  readonly sequence: number;
  /** True when a startup/runtime reconcile (not the provider) settled the run. */
  readonly reconciled: boolean;
}

export type LecturnThreadLifecycleNotice =
  | {
      readonly kind: "created";
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      /** The creating send's contextual (cited context) choice, when it made one. */
      readonly contextual?: OrchestrationV2ThreadContextualOption;
    }
  | {
      readonly kind: "forked";
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly sourceThreadId: ThreadId;
      readonly sourceMessageId: MessageId | null;
      /** A fork child never raises a relay alert of its own. */
      readonly relayAlert: false;
    }
  | {
      readonly kind: "imported";
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly importedFrom: ThreadImportOrigin;
    }
  | {
      readonly kind: "deleted";
      readonly threadId: ThreadId;
    }
  | {
      readonly kind: "archived" | "unarchived";
      readonly threadId: ThreadId;
    };

export interface LecturnWorkflowUseInput {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  /** The folder the thread works in, when that is not the project's own. */
  readonly folder?: string;
  /** The thread a workflow continues; absent for a new thread and for issues and pull requests. */
  readonly threadId?: ThreadId;
}

export interface LecturnOrchestrationHooksContribution {
  /** Short owner name used in logs and rejection errors. */
  readonly name: string;
  /**
   * Wraps a command's plan-and-commit. Runs inside the thread (or project)
   * lock. Reject with LecturnHookRejectedError, or wrap `commit` in fork
   * locks (Stave space/workspace locks). Must not wait for a fork lock: the
   * lock's holder may need this thread's lock to finish.
   */
  readonly aroundCommand?: <A, E, R>(
    input: LecturnCommandAdmissionInput,
    commit: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LecturnHookRejectedError, R>;
  /**
   * Wraps a thread command's dispatch before it takes any thread lock: the
   * place to wait (bounded) for a fork lock and keep it through
   * `aroundCommand` and commit.
   */
  readonly aroundThreadLock?: <A, E, R>(
    command: OrchestrationV2ServerCommand,
    dispatch: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LecturnHookRejectedError, R>;
  /**
   * Once per run start attempt, before the provider session opens and the run is marked running.
   * May do bounded work (Contextual preparation) but must not wait on a user: return `defer`, which
   * frees the effect worker slot and re-runs the chain later. A rejection fails the run (or cancels
   * it, see LecturnHookRejectedError.disposition).
   */
  readonly beforeTurnStart?: (
    input: LecturnTurnStartInput,
  ) => Effect.Effect<LecturnTurnStartDecision | void, LecturnHookRejectedError>;
  /** Wraps a provider session open (Stave runtime fence, team provider policy). */
  readonly aroundProviderSessionOpen?: <A, E, R>(
    input: LecturnProviderSessionOpenInput,
    open: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LecturnHookRejectedError, R>;
  /**
   * Before ThreadLaunchService commits a launch that will provision a new
   * worktree (Stave worktree admission). Reject to fail the launch before the
   * thread is created or any worktree exists.
   */
  readonly beforeWorktreeProvision?: (
    input: LecturnWorktreeProvisionInput,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  /**
   * Before a rollback restores checkpoint files (command admission and again in
   * CheckpointRollbackService). Reject to refuse the file restore; rewinding
   * without restoring files is unaffected.
   */
  readonly beforeCheckpointRestore?: (
    input: LecturnCheckpointRestoreInput,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  /**
   * Before a workflow starts or continues an agent thread, or reads or changes issues and pull
   * requests, in a project. Reject where workflows may not work.
   */
  readonly beforeWorkflowUse?: (
    input: LecturnWorkflowUseInput,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  /** After a run reaches a terminal status. Failures are logged and ignored. */
  readonly onRunTerminal?: (notice: LecturnRunTerminalNotice) => Effect.Effect<void>;
  /** After a thread lifecycle command commits. Failures are logged and ignored. */
  readonly onThreadLifecycle?: (notice: LecturnThreadLifecycleNotice) => Effect.Effect<void>;
}

export interface LecturnOrchestrationHooksShape {
  readonly register: (
    contribution: LecturnOrchestrationHooksContribution,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly aroundCommand: <A, E, R>(
    input: LecturnCommandAdmissionInput,
    commit: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LecturnHookRejectedError, R>;
  readonly aroundThreadLock: <A, E, R>(
    command: OrchestrationV2ServerCommand,
    dispatch: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LecturnHookRejectedError, R>;
  readonly beforeTurnStart: (
    input: LecturnTurnStartInput,
  ) => Effect.Effect<LecturnTurnStartDecision, LecturnHookRejectedError>;
  readonly aroundProviderSessionOpen: <A, E, R>(
    input: LecturnProviderSessionOpenInput,
    open: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LecturnHookRejectedError, R>;
  readonly beforeWorktreeProvision: (
    input: LecturnWorktreeProvisionInput,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  readonly beforeCheckpointRestore: (
    input: LecturnCheckpointRestoreInput,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  readonly beforeWorkflowUse: (
    input: LecturnWorkflowUseInput,
  ) => Effect.Effect<void, LecturnHookRejectedError>;
  readonly onRunTerminal: (notice: LecturnRunTerminalNotice) => Effect.Effect<void>;
  /** Derives lifecycle notices from a committed command and delivers them. */
  readonly afterCommit: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
  }) => Effect.Effect<void>;
}

export class LecturnOrchestrationHooks extends Context.Service<
  LecturnOrchestrationHooks,
  LecturnOrchestrationHooksShape
>()("lecturn/orchestration-v2/fork/LecturnOrchestrationHooks") {}

/** Lifecycle notices a committed command produced (empty for other commands). */
export function threadLifecycleNotices(input: {
  readonly command: OrchestrationV2ServerCommand;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
}): ReadonlyArray<LecturnThreadLifecycleNotice> {
  const { command } = input;
  switch (command.type) {
    case "thread.create":
      return [
        {
          kind: "created",
          threadId: command.threadId,
          projectId: command.projectId,
          ...(command.contextual === undefined ? {} : { contextual: command.contextual }),
        },
      ];
    case "thread.fork": {
      const created = input.storedEvents.find(
        (stored) =>
          stored.event.type === "thread.created" &&
          stored.event.threadId === command.targetThreadId,
      );
      const projectId =
        created?.event.type === "thread.created" ? created.event.payload.projectId : undefined;
      if (projectId === undefined) return [];
      return [
        {
          kind: "forked",
          threadId: command.targetThreadId,
          projectId,
          sourceThreadId: command.sourceThreadId,
          sourceMessageId: command.sourceMessageId ?? null,
          relayAlert: false,
        },
      ];
    }
    case "thread.import": {
      const imported = input.storedEvents.find(
        (stored) =>
          stored.event.type === "thread.imported" && stored.event.threadId === command.threadId,
      );
      const importedFrom =
        imported?.event.type === "thread.imported" ? imported.event.payload.importedFrom : null;
      if (importedFrom === null || importedFrom === undefined) return [];
      return [
        {
          kind: "imported",
          threadId: command.threadId,
          projectId: command.projectId,
          importedFrom,
        },
      ];
    }
    case "thread.delete": {
      // Side chats deleted with their parent commit under the same command.
      const cascaded = input.storedEvents.flatMap((stored) =>
        stored.event.type === "thread.deleted" && stored.event.threadId !== command.threadId
          ? [stored.event.threadId]
          : [],
      );
      return [command.threadId, ...new Set(cascaded)].map((threadId) => ({
        kind: "deleted" as const,
        threadId,
      }));
    }
    case "thread.archive":
      return [{ kind: "archived", threadId: command.threadId }];
    case "thread.unarchive":
      return [{ kind: "unarchived", threadId: command.threadId }];
    default:
      return [];
  }
}

const makeShape = (
  contributions: Ref.Ref<ReadonlyArray<LecturnOrchestrationHooksContribution>>,
): LecturnOrchestrationHooksShape => {
  const current = Ref.get(contributions);
  const notify = <N>(
    hook: string,
    select: (
      contribution: LecturnOrchestrationHooksContribution,
    ) => ((notice: N) => Effect.Effect<void>) | undefined,
    notice: N,
  ) =>
    Effect.flatMap(current, (all) =>
      Effect.forEach(
        all,
        (contribution) => {
          const handler = select(contribution);
          return handler === undefined
            ? Effect.void
            : Effect.suspend(() => handler(notice)).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Lecturn orchestration hook failed", {
                    hook,
                    contribution: contribution.name,
                    cause,
                  }),
                ),
              );
        },
        { discard: true },
      ),
    );
  return {
    register: (contribution) =>
      Effect.acquireRelease(
        Ref.updateAndGet(contributions, (all) => insertContribution(all, contribution)),
        () => Ref.update(contributions, (all) => all.filter((entry) => entry !== contribution)),
      ).pipe(
        Effect.flatMap((all) =>
          Effect.logDebug("Lecturn orchestration hook registered", {
            contribution: contribution.name,
            registered: all.map((entry) => entry.name),
          }),
        ),
      ),
    // The first registered contribution is the outermost wrapper.
    aroundCommand: <A, E, R>(input: LecturnCommandAdmissionInput, commit: Effect.Effect<A, E, R>) =>
      Effect.flatMap(current, (all) =>
        all.reduceRight<Effect.Effect<A, E | LecturnHookRejectedError, R>>(
          (inner, contribution) =>
            contribution.aroundCommand === undefined
              ? inner
              : contribution.aroundCommand(input, inner),
          commit,
        ),
      ),
    aroundThreadLock: <A, E, R>(
      command: OrchestrationV2ServerCommand,
      dispatch: Effect.Effect<A, E, R>,
    ) =>
      Effect.flatMap(current, (all) =>
        all.reduceRight<Effect.Effect<A, E | LecturnHookRejectedError, R>>(
          (inner, contribution) =>
            contribution.aroundThreadLock === undefined
              ? inner
              : contribution.aroundThreadLock(command, inner),
          dispatch,
        ),
      ),
    // Sequential in contribution order; the first deferral ends the attempt.
    beforeTurnStart: (input) =>
      Effect.flatMap(current, (all) =>
        Effect.gen(function* () {
          const prefixes: Array<string> = [];
          for (const contribution of all) {
            if (contribution.beforeTurnStart === undefined) continue;
            const decision = yield* contribution.beforeTurnStart(input);
            if (decision?.defer !== undefined) {
              return { defer: decision.defer } satisfies LecturnTurnStartDecision;
            }
            const prefix = decision?.contextPrefix;
            if (prefix !== undefined && prefix.trim() !== "") prefixes.push(prefix);
          }
          return (
            prefixes.length === 0 ? {} : { contextPrefix: prefixes.join("\n\n") }
          ) satisfies LecturnTurnStartDecision;
        }),
      ),
    aroundProviderSessionOpen: <A, E, R>(
      input: LecturnProviderSessionOpenInput,
      open: Effect.Effect<A, E, R>,
    ) =>
      Effect.flatMap(current, (all) =>
        all.reduceRight<Effect.Effect<A, E | LecturnHookRejectedError, R>>(
          (inner, contribution) =>
            contribution.aroundProviderSessionOpen === undefined
              ? inner
              : contribution.aroundProviderSessionOpen(input, inner),
          open,
        ),
      ),
    beforeWorktreeProvision: (input) =>
      Effect.flatMap(current, (all) =>
        Effect.forEach(
          all,
          (contribution) =>
            contribution.beforeWorktreeProvision === undefined
              ? Effect.void
              : contribution.beforeWorktreeProvision(input),
          { discard: true },
        ),
      ),
    beforeCheckpointRestore: (input) =>
      Effect.flatMap(current, (all) =>
        Effect.forEach(
          all,
          (contribution) =>
            contribution.beforeCheckpointRestore === undefined
              ? Effect.void
              : contribution.beforeCheckpointRestore(input),
          { discard: true },
        ),
      ),
    beforeWorkflowUse: (input) =>
      Effect.flatMap(current, (all) =>
        Effect.forEach(
          all,
          (contribution) =>
            contribution.beforeWorkflowUse === undefined
              ? Effect.void
              : contribution.beforeWorkflowUse(input),
          { discard: true },
        ),
      ),
    onRunTerminal: (notice) => notify("onRunTerminal", (entry) => entry.onRunTerminal, notice),
    afterCommit: (input) => {
      const notices = threadLifecycleNotices(input);
      return notices.length === 0
        ? Effect.void
        : Effect.forEach(
            notices,
            (notice) => notify("onThreadLifecycle", (entry) => entry.onThreadLifecycle, notice),
            { discard: true },
          );
    },
  };
};

const make = Effect.map(
  Ref.make<ReadonlyArray<LecturnOrchestrationHooksContribution>>([]),
  (contributions) => LecturnOrchestrationHooks.of(makeShape(contributions)),
);

/** The registry with no contributions: every hook is a no-op. Provided by runtimeLayer. */
export const layer: Layer.Layer<LecturnOrchestrationHooks> = Layer.effect(
  LecturnOrchestrationHooks,
  make,
);

/** Stateless no-op used where the service is absent (focused upstream tests). */
export const noop: LecturnOrchestrationHooksShape = {
  register: () => Effect.void,
  aroundCommand: (_input, commit) => commit,
  aroundThreadLock: (_command, dispatch) => dispatch,
  beforeTurnStart: () => Effect.succeed({}),
  aroundProviderSessionOpen: (_input, open) => open,
  beforeWorktreeProvision: () => Effect.void,
  beforeCheckpointRestore: () => Effect.void,
  beforeWorkflowUse: () => Effect.void,
  onRunTerminal: () => Effect.void,
  afterCommit: () => Effect.void,
};

/** Resolve the hooks at layer construction; falls back to `noop` when not provided. */
export const resolve: Effect.Effect<LecturnOrchestrationHooksShape> = Effect.flatMap(
  Effect.serviceOption(LecturnOrchestrationHooks),
  Option.match({
    onNone: () =>
      Effect.logDebug("Lecturn orchestration hooks not provided; using no-op hooks").pipe(
        Effect.as(noop),
      ),
    onSome: Effect.succeed,
  }),
);
