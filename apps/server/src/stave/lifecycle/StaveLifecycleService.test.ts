import {
  type ApplicationStoredEvent,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type OrchestrationProjectShell,
  EventId,
  MessageId,
  type ServerSettings,
  type StaveLifecycleSettings,
} from "@lecturn/contracts";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Logger,
  Option,
  PubSub,
  Queue,
  Ref,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerConfig, layerTest as configLayerTest } from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as StaveLifecycle from "../../persistence/StaveLifecycleRepository.ts";
import {
  StaveLifecycleRepository,
  type StaveLifecyclePatch,
} from "../../persistence/StaveLifecycleRepository.ts";
import { ServerActivation } from "../../serverActivation.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { StaveBinary, StaveBinaryNotFound } from "../StaveBinary.ts";
import { StaveCli } from "../StaveCli.ts";
import { StaveOperations, StaveRefusalError } from "../StaveOperations.ts";
import {
  StaveOrchestration,
  StaveOrchestrationError,
  type StaveThreadLifecycleAnchor,
} from "../StaveOrchestration.ts";
import { StaveSpaceLock } from "../StaveSpaceLock.ts";
import { StaveWorkspaceReader } from "../StaveWorkspaceReader.ts";
import { applyLifecycleEvent, changesLifecycleEligibility, make } from "./StaveLifecycleService.ts";
import * as StaveLifecycleTail from "./StaveLifecycleTail.ts";

const NOW = "2026-09-01T00:00:00.000Z";
const OLD = "2026-08-01T00:00:00.000Z";
const ID = ProjectId.make("lifecycle-project");
const PROJECT: OrchestrationProjectShell = {
  id: ID,
  title: "Space",
  workspaceRoot: "/space",
  defaultModelSelection: null,
  scripts: [],
  createdAt: OLD,
  updatedAt: OLD,
  stave: {
    spaceId: "space",
    createdAt: OLD,
    isSaga: false,
    state: "live",
    repos: [],
    memories: [],
  },
};
const ANCHOR: StaveThreadLifecycleAnchor = {
  threadId: ThreadId.make("thread"),
  createdAt: OLD,
  updatedAt: OLD,
  settledAt: OLD,
  unsettledAt: null,
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
};
const persistence = StaveLifecycle.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const harness = Effect.fn(function* (
  options: {
    serverEnabled?: boolean;
    enabled?: boolean;
    binaryAvailable?: boolean;
    deleted?: boolean;
    saga?: boolean;
    policy?: Partial<StaveLifecycleSettings>;
    domainEvents?: Stream.Stream<ApplicationStoredEvent>;
  } = {},
) {
  yield* TestClock.setTime(Date.parse(NOW));
  const config = yield* ServerConfig.pipe(
    Effect.provide(
      configLayerTest("/space", { prefix: "lecturn-lifecycle-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );
  const repo = yield* StaveLifecycleRepository;
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Ref.make<ServerSettings>({
    ...DEFAULT_SERVER_SETTINGS,
    stave: {
      ...DEFAULT_SERVER_SETTINGS.stave,
      enabled: options.enabled ?? true,
      lifecycle: {
        ...DEFAULT_SERVER_SETTINGS.stave.lifecycle,
        onAllThreadsSettled: "archive-after-grace",
        archiveGraceDays: 7,
        ...options.policy,
      },
    },
  });
  const settingsChanges = yield* PubSub.unbounded<ServerSettings>();
  const events = yield* PubSub.unbounded<ApplicationStoredEvent>();
  const activation = yield* Deferred.make<void>();
  const reads = yield* Queue.unbounded<void>();
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const storageCalls = yield* Ref.make<ReadonlyArray<string>>([]);
  const metadataCommands = yield* Ref.make<ReadonlyArray<string>>([]);
  const anchors = yield* Ref.make<ReadonlyArray<StaveThreadLifecycleAnchor>>([ANCHOR]);
  const sideChatRunning = yield* Ref.make(false);
  const projects = yield* Ref.make<ReadonlyArray<OrchestrationProjectShell>>(
    options.deleted
      ? []
      : [options.saga ? { ...PROJECT, stave: { ...PROJECT.stave!, isSaga: true } } : PROJECT],
  );
  const binaryAvailable = yield* Ref.make(options.binaryAvailable ?? true);
  const reconciliation = yield* Ref.make<Effect.Effect<void, StaveRefusalError>>(Effect.void);
  const beforeValidate = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const onDrain = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const stamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at) VALUES (${ID}, 'Space', '/space', '[]', ${OLD}, ${OLD}, ${options.deleted ? NOW : null})`;
  yield* repo.ensure({
    projectId: ID,
    workspaceRoot: "/space",
    spaceId: "space",
    manifestCreatedAt: OLD,
    now: NOW,
  });
  const patch = (value: StaveLifecyclePatch) =>
    Effect.gen(function* () {
      const row = Option.getOrThrow(yield* repo.getByProjectId(ID));
      const now = yield* stamp;
      const held = Option.getOrThrow(
        yield* repo.acquireLease({
          projectId: ID,
          expectedEpoch: row.leaseEpoch,
          ownerToken: "test",
          now,
          leaseUntil: DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { minutes: 1 })),
        }),
      );
      const lease = { projectId: ID, leaseEpoch: held.leaseEpoch, ownerToken: "test", now };
      yield* repo.updateDisposition({ ...lease, patch: value });
      yield* repo.releaseLease(lease);
    });
  if (options.deleted)
    yield* patch({
      disposition: "pending_evaluation",
      deleteIntentSequence: 42,
      sagaRemoveConfirmed: true,
    });
  // Event pruning reads whether the tail is live.
  const tail = StaveLifecycleTail.StaveLifecycleTail.of({ live: yield* Ref.make(false) });
  const dependencies = Layer.mergeAll(
    Layer.succeed(StaveLifecycleTail.StaveLifecycleTail, tail),
    Layer.succeed(ServerConfig, { ...config, staveEnabled: options.serverEnabled ?? true }),
    Layer.succeed(StaveLifecycleRepository, {
      ...repo,
      observePolicy: (input) =>
        Ref.update(storageCalls, (all) => [...all, "observe-policy"]).pipe(
          Effect.andThen(repo.observePolicy(input)),
        ),
      releaseExpiredLeases: (now) =>
        Ref.update(storageCalls, (all) => [...all, "release-leases"]).pipe(
          Effect.andThen(repo.releaseExpiredLeases(now)),
        ),
    }),
    Layer.mock(ServerSettingsService)({
      getSettings: Ref.get(settings),
      subscribeChanges: PubSub.subscribe(settingsChanges).pipe(Effect.map(Stream.fromSubscription)),
    }),
    Layer.mock(StaveCli)({
      spaceStatus: () =>
        Effect.succeed({
          spaceId: "space",
          spacePath: "/space",
          repos: [],
          memories: [],
          manifest: {
            id: "space",
            createdAt: OLD,
            repos: [],
            memories: [],
            saga: { members: [{ id: "member", after: [], createdAt: OLD, prs: [] }] },
          },
        }),
    }),
    Layer.mock(StaveBinary)({
      resolve: Ref.update(calls, (all) => [...all, "resolve"]).pipe(
        Effect.andThen(Ref.get(binaryAvailable)),
        Effect.flatMap((available) =>
          !available
            ? Effect.fail(new StaveBinaryNotFound({ candidates: ["/configured/missing"] }))
            : Effect.succeed({
                path: "/stave",
                source: "settings" as const,
                version: "0.4.0",
                commit: null,
              }),
        ),
      ),
    }),
    Layer.mock(StaveWorkspaceReader)({
      invalidate: () => Effect.void,
      load: () =>
        Ref.update(calls, (all) => [...all, "manifest"]).pipe(
          Effect.as(Option.some(PROJECT.stave!)),
        ),
    }),
    Layer.mock(StaveOrchestration)({
      getShellSnapshot: () =>
        Ref.get(projects).pipe(
          Effect.tap(() => Queue.offer(reads, undefined)),
          Effect.map((value) => ({
            snapshotSequence: 42,
            projects: value,
            threads: [],
          })),
        ),
      getProjectShellById: (id) =>
        Ref.get(projects).pipe(
          Effect.map((value) => Option.fromNullishOr(value.find((project) => project.id === id))),
        ),
      listThreadLifecycleAnchorsByProjectId: () => Ref.get(anchors),
      hasLiveSideChatRunByProjectId: () => Ref.get(sideChatRunning),
      dispatch: (command) =>
        Ref.update(metadataCommands, (all) => [...all, command.type]).pipe(
          Effect.as({ sequence: 43 }),
        ),
      // The durable cursor starts at the migration baseline; tests feed live events only.
      streamEvents: () => options.domainEvents ?? Stream.fromPubSub(events),
      drainThreadCleanup: ({ throughSequence }) =>
        Ref.update(calls, (all) => [...all, `drain:${throughSequence}`]).pipe(
          Effect.andThen(Ref.get(onDrain)),
          Effect.flatten,
        ),
    }),
    Layer.mock(StaveOperations)({
      reconcileIncomplete: Ref.update(calls, (all) => [...all, "reconcile"]).pipe(
        Effect.andThen(Ref.get(reconciliation)),
        Effect.flatten,
      ),
      executeLifecycle: (operation, validate, validateParticipant) =>
        Effect.gen(function* () {
          yield* Ref.update(calls, (all) => [...all, "operation"]);
          yield* yield* Ref.get(beforeValidate);
          yield* validate ?? Effect.die("Missing under-lease validation");
          if (options.saga && validateParticipant)
            for (const project of yield* Ref.get(projects)) yield* validateParticipant(project.id);
          yield* Ref.update(calls, (all) => [
            ...all,
            `disk:${operation.target}:${operation.force}:${operation.sagaRemoveConfirmed}`,
          ]);
          yield* patch({
            disposition: operation.target === "destroy" ? "destroyed" : "archived",
            deleteIntentSequence: null,
          }).pipe(Effect.orDie);
          yield* Ref.set(projects, []);
        }),
    }),
    Layer.succeed(StaveSpaceLock, {
      withSpaceLock: (_root, effect) => effect,
      withSharedSpaceLock: (_root, effect) => Effect.asSome(effect),
      tryWithWorkspaceLocks: (_roots, effect) => Effect.asSome(effect),
    }),
    FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
    Layer.succeed(ServerActivation, Deferred.await(activation)),
  );
  const service = yield* make.pipe(Effect.provide(dependencies));
  return {
    repo,
    service,
    tail,
    projects,
    calls,
    storageCalls,
    metadataCommands,
    anchors,
    sideChatRunning,
    beforeValidate,
    binaryAvailable,
    reconciliation,
    onDrain,
    patch,
    reads,
    activation,
    events,
    freshService: make.pipe(Effect.provide(dependencies)),
    row: repo.getByProjectId(ID).pipe(Effect.map(Option.getOrThrow)),
    updateSettings: (enabled: boolean, policy: Partial<StaveLifecycleSettings> = {}) =>
      Ref.updateAndGet(settings, (current) => ({
        ...current,
        stave: { ...current.stave, enabled, lifecycle: { ...current.stave.lifecycle, ...policy } },
      })).pipe(Effect.tap((value) => PubSub.publish(settingsChanges, value))),
  };
});

type LifecycleTestBody<E> = Effect.Effect<
  void,
  E,
  StaveLifecycleRepository | SqlClient.SqlClient | import("effect/Scope").Scope
>;
const provideLifecycleTest = <E>(body: LifecycleTestBody<E>) =>
  body.pipe(Effect.provide(persistence), Effect.scoped);
const test = Object.assign(
  <E>(name: string, body: LifecycleTestBody<E>) =>
    it.effect(name, () => provideLifecycleTest(body)),
  {
    each:
      <T>(cases: ReadonlyArray<T>) =>
      <E>(name: string, body: (testCase: T) => LifecycleTestBody<E>) =>
        it.effect.each(cases)(name, (testCase) => provideLifecycleTest(body(testCase))),
  },
);

/** A finished (non-streaming) V2 message: user-visible thread activity. */
const messageEvent = (sequence: number, streaming: boolean): ApplicationStoredEvent => ({
  sequence,
  commandId: null,
  event: {
    id: EventId.make(`activity-${sequence}`),
    threadId: ANCHOR.threadId,
    occurredAt: DateTime.makeUnsafe(NOW),
    type: "message.updated",
    payload: {
      createdBy: "agent",
      creationSource: "provider",
      id: MessageId.make(streaming ? "streaming-message" : `message-${sequence}`),
      threadId: ANCHOR.threadId,
      runId: null,
      nodeId: null,
      role: "assistant",
      text: streaming ? "delta" : "done",
      attachments: [],
      streaming,
      createdAt: DateTime.makeUnsafe(NOW),
      updatedAt: DateTime.makeUnsafe(NOW),
    },
  },
});
const activityEvent = (sequence: number) => messageEvent(sequence, false);
const assistantDelta = (sequence: number) => messageEvent(sequence, true);
const projectDeleted = (
  sequence: number,
  payload: Partial<{ workspaceRoot: string; staveSpaceId: string; staveCreatedAt: string }>,
): Extract<ApplicationStoredEvent, { readonly type: "project.deleted" }> => ({
  sequence,
  eventId: EventId.make(`project-deleted-${sequence}`),
  aggregateKind: "project",
  aggregateId: ID,
  occurredAt: NOW,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
  type: "project.deleted",
  payload: { projectId: ID, deletedAt: NOW, ...payload },
});
const eventBatch = (
  events: ReadonlyArray<ApplicationStoredEvent>,
  ready: Deferred.Deferred<void>,
  consumed: Deferred.Deferred<void>,
) =>
  Stream.fromEffect(Deferred.await(ready)).pipe(
    Stream.flatMap(() => Stream.fromIterable(events)),
    Stream.ensuring(Deferred.succeed(consumed, undefined)),
  );

describe("StaveLifecycle event journal", () => {
  test(
    "folds a bound project.deleted into a delete intent once and ignores replays",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repo = yield* StaveLifecycleRepository;
      yield* sql`UPDATE stave_lifecycle_cursor SET last_applied_sequence = 10 WHERE singleton = 1`;
      yield* applyLifecycleEvent(
        projectDeleted(11, { workspaceRoot: "/space", staveSpaceId: "space", staveCreatedAt: OLD }),
      );
      const row = Option.getOrThrow(yield* repo.getByProjectId(ID));
      assert.equal(row.disposition, "pending_evaluation");
      assert.equal(row.deleteIntentSequence, 11);
      assert.equal(row.spaceId, "space");
      assert.equal(row.manifestCreatedAt, OLD);
      // A replay at or below the cursor never resurrects an intent.
      yield* sql`UPDATE stave_project_lifecycle SET delete_intent_sequence = NULL, disposition = 'kept'`;
      yield* applyLifecycleEvent(projectDeleted(11, { workspaceRoot: "/space" }));
      assert.equal(Option.getOrThrow(yield* repo.getByProjectId(ID)).disposition, "kept");
      const cursor = yield* sql<{
        readonly last_applied_sequence: number;
      }>`SELECT last_applied_sequence FROM stave_lifecycle_cursor WHERE singleton = 1`;
      assert.equal(cursor[0]?.last_applied_sequence, 11);
    }),
  );
  test(
    "ignores unbound deletes (migration baselines) but advances the cursor",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repo = yield* StaveLifecycleRepository;
      yield* sql`UPDATE stave_lifecycle_cursor SET last_applied_sequence = 0 WHERE singleton = 1`;
      yield* applyLifecycleEvent(projectDeleted(5, {}));
      assert.isTrue(Option.isNone(yield* repo.getByProjectId(ID)));
      yield* applyLifecycleEvent(activityEvent(6));
      const cursor = yield* sql<{
        readonly last_applied_sequence: number;
      }>`SELECT last_applied_sequence FROM stave_lifecycle_cursor WHERE singleton = 1`;
      assert.equal(cursor[0]?.last_applied_sequence, 6);
    }),
  );
  test(
    "root edits invalidate old lifecycle identity and schedules while operation-owned moves keep their lease",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE stave_lifecycle_cursor SET last_applied_sequence = 0 WHERE singleton = 1`;
      let sequence = 0;
      for (const disposition of ["pending_archive", "archiving"] as const) {
        const id = `rebind-${disposition}`;
        yield* sql`INSERT INTO stave_project_lifecycle (project_id,workspace_root,space_id,manifest_created_at,disposition,scheduled_at,anchor_at,archive_deadline_at,owner_token,lease_epoch,lease_until,updated_at)
          VALUES (${id}, '/old', 'old', ${NOW}, ${disposition}, ${NOW}, ${NOW}, ${NOW}, ${disposition === "archiving" ? "operation" : null}, 3, ${disposition === "archiving" ? "2026-09-02T00:00:00.000Z" : null}, ${NOW})`;
        const { type: _type, payload: _payload, ...base } = projectDeleted((sequence += 1), {});
        yield* applyLifecycleEvent({
          ...base,
          aggregateId: ProjectId.make(id),
          type: "project.meta-updated",
          payload: { projectId: ProjectId.make(id), workspaceRoot: "/new", updatedAt: NOW },
        });
        const [row] = yield* sql<{
          readonly workspace_root: string;
          readonly space_id: string | null;
          readonly scheduled_at: string | null;
          readonly disposition: string;
          readonly owner_token: string | null;
          readonly lease_epoch: number;
        }>`SELECT * FROM stave_project_lifecycle WHERE project_id = ${id}`;
        if (disposition === "archiving") {
          assert.equal(row?.workspace_root, "/old");
          assert.equal(row?.owner_token, "operation");
          assert.equal(row?.lease_epoch, 3);
        } else {
          assert.equal(row?.workspace_root, "/new");
          assert.isNull(row?.space_id);
          assert.isNull(row?.scheduled_at);
          assert.equal(row?.disposition, "pending_evaluation");
          assert.equal(row?.lease_epoch, 4);
        }
      }
    }),
  );
  test(
    "a new delete rearms Keep and refused episodes, preserves terminal rows, and keeps incarnation",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE stave_lifecycle_cursor SET last_applied_sequence = 0 WHERE singleton = 1`;
      let sequence = 0;
      for (const disposition of [
        "kept",
        "refused",
        "live",
        "pending_archive",
        "destroying",
        "archived",
        "destroyed",
      ] as const) {
        yield* sql`INSERT INTO stave_project_lifecycle (project_id,workspace_root,space_id,manifest_created_at,disposition,refusal_code,updated_at)
          VALUES (${disposition}, ${`/space/${disposition}`}, ${disposition}, ${OLD}, ${disposition}, 'dirty_worktrees', ${OLD})`;
        // A delete bound without Stave identity keeps the durable incarnation.
        yield* applyLifecycleEvent({
          ...projectDeleted((sequence += 1), { workspaceRoot: `/space/${disposition}` }),
          aggregateId: ProjectId.make(disposition),
          payload: {
            projectId: ProjectId.make(disposition),
            deletedAt: NOW,
            workspaceRoot: `/space/${disposition}`,
            staveSagaRemoveConfirmed: true,
            staveSagaTeardown: {
              expectedSagaReview: "review-fingerprint",
              target: "destroy",
              force: false,
              memory: "keep",
            },
          },
        });
        const [row] = yield* sql<{
          readonly disposition: string;
          readonly space_id: string;
          readonly manifest_created_at: string;
          readonly refusal_code: string | null;
          readonly saga_remove_confirmed: number;
          readonly saga_teardown_json: string | null;
          readonly delete_intent_sequence: number | null;
        }>`SELECT * FROM stave_project_lifecycle WHERE project_id = ${disposition}`;
        const terminal = ["destroying", "archived", "destroyed"].includes(disposition);
        assert.equal(row?.disposition, terminal ? disposition : "pending_evaluation");
        assert.equal(row?.space_id, disposition);
        assert.equal(row?.manifest_created_at, OLD);
        assert.equal(row?.delete_intent_sequence, sequence);
        assert.equal(row?.saga_remove_confirmed, 1);
        assert.include(row?.saga_teardown_json ?? "", "review-fingerprint");
        if (!terminal) assert.isNull(row?.refusal_code);
      }
    }),
  );
  it.effect("wakes on settled activity, not on streaming deltas or its own refreshes", () =>
    Effect.sync(() => {
      assert.isTrue(changesLifecycleEligibility(activityEvent(1)));
      assert.isFalse(changesLifecycleEligibility(assistantDelta(2)));
      assert.isTrue(changesLifecycleEligibility(projectDeleted(3, {})));
      assert.isFalse(
        changesLifecycleEligibility({
          ...projectDeleted(4, {}),
          type: "project.refreshed",
          payload: { projectId: ID },
        }),
      );
    }),
  );
});

describe("StaveLifecycle tail liveness for event pruning", () => {
  test(
    "is live from start and after each recorded event, and not live while a read fails",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE stave_lifecycle_cursor SET last_applied_sequence = 10 WHERE singleton = 1`;
      const reads = yield* Ref.make(0);
      const failed = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();
      const failureHandled = yield* Deferred.make<void>();
      // The tail logs a failure after clearing liveness, right before its retry rests.
      const logger = Logger.make(({ message }) => {
        if (Array.isArray(message) && String(message[0]).startsWith("Stave lifecycle event tail")) {
          Deferred.doneUnsafe(failureHandled, Effect.void);
        }
      });
      const failure = new StaveOrchestrationError({ operation: "streamEvents", cause: "gone" });
      const h = yield* harness({
        // The first read fails; the retry records one event, then stays open.
        domainEvents: Stream.unwrap(
          Ref.updateAndGet(reads, (n) => n + 1).pipe(
            Effect.map((n) =>
              n === 1
                ? Stream.fromEffect(Deferred.succeed(failed, undefined)).pipe(
                    // The harness types the stream infallible; the service retries failures.
                    Stream.flatMap(() => Stream.fail(failure) as unknown as Stream.Stream<never>),
                  )
                : Stream.concat(
                    Stream.make(activityEvent(11)),
                    Stream.fromEffect(Deferred.succeed(recorded, undefined)).pipe(
                      Stream.flatMap(() => Stream.never),
                    ),
                  ),
            ),
          ),
        ),
      });
      const live = Ref.get(h.tail.live);
      const floor = StaveLifecycleTail.compactionFloor(Option.some(h.tail));
      assert.isFalse(yield* live);
      assert.deepEqual(yield* floor, Option.none());
      yield* h.service
        .start()
        .pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
      assert.isTrue(yield* live);
      yield* Deferred.succeed(h.activation, undefined);
      yield* Deferred.await(failed);
      yield* Deferred.await(failureHandled);
      assert.isFalse(yield* live);
      assert.deepEqual(yield* floor, Option.none());
      yield* TestClock.adjust("5 seconds");
      yield* Deferred.await(recorded);
      assert.isTrue(yield* live);
      assert.deepEqual(yield* floor, Option.some(11));
      // A server without the tail keeps nothing for it; doctor keeps the cursor.
      assert.deepEqual(yield* StaveLifecycleTail.compactionFloor(Option.none()), Option.none());
      assert.deepEqual(yield* StaveLifecycleTail.offlineCompactionFloor, Option.some(11));
    }),
  );
});

describe("StaveLifecycleService", () => {
  test.each([{ serverEnabled: false }, { enabled: false }])(
    "disabled startup and event bursts leave lifecycle journals untouched for %j",
    (disabled) =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const consumed = yield* Deferred.make<void>();
        const h = yield* harness({
          ...disabled,
          domainEvents: eventBatch(
            Array.from({ length: 1000 }, (_, i) => activityEvent(i + 100)),
            ready,
            consumed,
          ),
        });
        yield* h.patch({ disposition: "archiving" });
        const row = yield* h.row;
        yield* h.repo.acquireLease({
          projectId: ID,
          expectedEpoch: row.leaseEpoch,
          ownerToken: "crashed",
          now: NOW,
          leaseUntil: "2026-09-01T00:01:00.000Z",
        });
        yield* TestClock.adjust("2 minutes");
        const before = yield* h.row;
        yield* h.service.start();
        yield* Deferred.succeed(h.activation, undefined);
        yield* Deferred.succeed(ready, undefined);
        yield* Deferred.await(consumed);
        yield* h.service.drain;
        yield* TestClock.adjust("2 minutes");
        yield* h.service.drain;
        assert.deepEqual(yield* Ref.get(h.calls), []);
        assert.deepEqual(yield* Ref.get(h.metadataCommands), []);
        assert.deepEqual(yield* Ref.get(h.storageCalls), ["observe-policy"]);
        assert.deepEqual(yield* h.row, before);
      }),
  );
  test(
    "streaming assistant deltas do not request lifecycle sweeps",
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const consumed = yield* Deferred.make<void>();
      const h = yield* harness({
        domainEvents: eventBatch(
          Array.from({ length: 2000 }, (_, i) => assistantDelta(i + 100)),
          ready,
          consumed,
        ),
      });
      yield* h.service.start();
      yield* Deferred.succeed(h.activation, undefined);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      const beforeStorage = yield* Ref.get(h.storageCalls);
      yield* Deferred.succeed(ready, undefined);
      yield* Deferred.await(consumed);
      yield* h.service.drain;
      assert.equal((yield* Ref.get(h.calls)).filter((call) => call === "reconcile").length, 1);
      assert.deepEqual(yield* Ref.get(h.storageCalls), beforeStorage);
    }),
  );
  test(
    "coalesces a high-volume event burst into one follow-up while a sweep is in flight",
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const consumed = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const h = yield* harness({
        domainEvents: eventBatch(
          Array.from({ length: 2000 }, (_, i) => activityEvent(i + 100)),
          ready,
          consumed,
        ),
      });
      yield* Ref.set(
        h.reconciliation,
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      yield* h.service.start();
      yield* Deferred.succeed(h.activation, undefined);
      yield* Deferred.await(started);
      yield* Deferred.succeed(ready, undefined);
      yield* Deferred.await(consumed);
      yield* Deferred.succeed(release, undefined);
      yield* h.service.drain;
      assert.equal((yield* Ref.get(h.calls)).filter((call) => call === "reconcile").length, 2);
      assert.equal(
        (yield* Ref.get(h.storageCalls)).filter((call) => call === "release-leases").length,
        2,
      );
    }),
  );
  test(
    "retains re-enable episode resets across a restart while the binary is unavailable",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.sweep;
      yield* h.updateSettings(false);
      yield* h.service.sweep;
      yield* TestClock.adjust("8 days");
      yield* Ref.set(h.binaryAvailable, false);
      yield* h.updateSettings(true);
      yield* h.service.sweep;
      assert.isTrue(yield* h.repo.isScheduleResetRequested(ID));
      assert.equal((yield* h.row).scheduledAt, NOW);
      yield* Ref.set(h.binaryAvailable, true);
      const restarted = yield* h.freshService;
      yield* restarted.sweep;
      assert.equal((yield* h.row).scheduledAt, "2026-09-09T00:00:00.000Z");
      assert.equal((yield* h.row).archiveDeadlineAt, "2026-09-16T00:00:00.000Z");
      assert.isFalse(yield* h.repo.isScheduleResetRequested(ID));
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
    }),
  );
  test(
    "retries incomplete recovery after execution configuration becomes available",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.patch({ disposition: "archiving" });
      yield* Ref.set(
        h.reconciliation,
        Effect.fail(
          new StaveRefusalError({
            code: "unreadable",
            message: "Selected config unavailable",
            details: null,
          }),
        ),
      );
      yield* h.service.sweep;
      assert.equal((yield* h.row).disposition, "archiving");
      yield* Ref.set(h.reconciliation, h.patch({ disposition: "archived" }).pipe(Effect.orDie));
      yield* Ref.set(h.projects, []);
      yield* h.service.sweep;
      assert.equal((yield* h.row).disposition, "archived");
      assert.equal((yield* Ref.get(h.calls)).filter((call) => call === "reconcile").length, 2);
    }),
  );
  test.each([
    { activeAnchors: [], label: "no" },
    { activeAnchors: [{ ...ANCHOR, settledOverride: "active" as const }], label: "active" },
  ])("releases abandoned nontransitional leases with $label threads", ({ activeAnchors }) =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* Ref.set(h.anchors, activeAnchors);
      yield* h.repo.acquireLease({
        projectId: ID,
        expectedEpoch: 0,
        ownerToken: "crashed",
        now: NOW,
        leaseUntil: "2026-09-01T00:01:00.000Z",
      });
      yield* TestClock.adjust("2 minutes");
      yield* h.service.sweep;
      assert.isNull((yield* h.row).ownerToken);
      assert.isNull((yield* h.row).leaseUntil);
    }),
  );

  test.each([{ serverEnabled: false }, { enabled: false }, { binaryAvailable: false }])(
    "is inert for %j",
    (options) =>
      Effect.gen(function* () {
        const h = yield* harness({ ...options, deleted: true });
        const before = yield* h.row;
        yield* h.service.sweep;
        assert.deepEqual(yield* h.row, before);
        assert.deepEqual(
          yield* Ref.get(h.calls),
          options.binaryAvailable === false ? ["resolve"] : [],
        );
      }),
  );
  test(
    "recovers a durable delete intent after reprovision and drains deleted threads before cleanup",
    Effect.gen(function* () {
      const h = yield* harness({ deleted: true });
      const restarted = yield* h.freshService;
      yield* restarted.sweep;
      const calls = yield* Ref.get(h.calls);
      assert.isBelow(calls.indexOf("drain:42"), calls.indexOf("operation"));
      assert.include(calls, "disk:destroy:false:true");
      assert.equal((yield* h.row).disposition, "destroyed");
      yield* restarted.sweep;
      assert.equal((yield* Ref.get(h.calls)).filter((call) => call.startsWith("disk:")).length, 1);
    }),
  );
  test(
    "starts old settlements at a fresh grace period and preserves the deadline across restart",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.sweep;
      const first = yield* h.row;
      assert.equal(first.scheduledAt, NOW);
      assert.equal(first.archiveDeadlineAt, "2026-09-08T00:00:00.000Z");
      yield* TestClock.adjust("1 day");
      const restarted = yield* h.freshService;
      yield* restarted.sweep;
      assert.equal((yield* h.row).archiveDeadlineAt, first.archiveDeadlineAt);
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
    }),
  );
  test.each([
    { anchors: [], label: "no threads" },
    { anchors: [{ ...ANCHOR, settledOverride: "active" as const }], label: "active threads" },
  ])("cancels pending archives for $label", ({ anchors }) =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.sweep;
      yield* Ref.set(h.anchors, anchors);
      yield* h.service.sweep;
      const row = yield* h.row;
      assert.equal(row.disposition, "live");
      assert.equal(row.scheduledAt, null);
      assert.equal(row.archiveDeadlineAt, null);
    }),
  );
  test(
    "suggests without automatic disk work even at zero grace",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "suggest", archiveGraceDays: 0 } });
      yield* h.service.sweep;
      assert.equal((yield* h.row).disposition, "pending_archive");
      assert.equal((yield* h.row).archiveDeadlineAt, null);
      assert.isFalse((yield* Ref.get(h.calls)).includes("operation"));
    }),
  );
  test(
    "archive mode acts immediately without Force",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "archive" } });
      yield* h.service.sweep;
      assert.include(yield* Ref.get(h.calls), "disk:archive:false:false");
    }),
  );
  test(
    "archive mode waits for a running side chat but not an idle one",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "archive" } });
      yield* Ref.set(h.sideChatRunning, true);
      yield* h.service.sweep;
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
      assert.isNull((yield* h.row).archiveDeadlineAt);
      yield* Ref.set(h.sideChatRunning, false);
      yield* h.service.sweep;
      assert.include(yield* Ref.get(h.calls), "disk:archive:false:false");
    }),
  );
  test(
    "Keep suppresses the current episode until its activity anchor moves",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.sweep;
      yield* h.patch({ disposition: "kept" });
      yield* TestClock.adjust("8 days");
      yield* h.service.sweep;
      assert.equal((yield* h.row).disposition, "kept");
      yield* Ref.set(h.anchors, [
        { ...ANCHOR, settledAt: "2026-09-09T00:00:00.000Z", updatedAt: "2026-09-09T00:00:00.000Z" },
      ]);
      yield* h.service.sweep;
      assert.equal((yield* h.row).disposition, "pending_archive");
      assert.equal((yield* h.row).scheduledAt, "2026-09-09T00:00:00.000Z");
    }),
  );
  test(
    "a side-chat run seen only by archive validation defers instead of refusing",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "archive" } });
      yield* Ref.set(h.beforeValidate, Ref.set(h.sideChatRunning, true));
      yield* Effect.exit(h.service.sweep);
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
      assert.notEqual((yield* h.row).disposition, "refused");
      yield* Ref.set(h.beforeValidate, Effect.void);
      yield* Ref.set(h.sideChatRunning, false);
      yield* h.service.sweep;
      assert.include(yield* Ref.get(h.calls), "disk:archive:false:false");
    }),
  );
  test(
    "a side-chat run defers the schedule without clearing Keep",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "archive" } });
      yield* Ref.set(h.sideChatRunning, true);
      yield* h.service.sweep;
      yield* h.patch({ disposition: "kept", anchorAt: NOW, scheduledAt: NOW });
      const kept = yield* h.row;
      yield* h.service.sweep;
      yield* Ref.set(h.sideChatRunning, false);
      yield* h.service.sweep;
      const row = yield* h.row;
      assert.equal(row.disposition, "kept");
      assert.equal(row.scheduledAt, kept.scheduledAt);
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
    }),
  );
  test.each([
    { legacyAnchor: false, label: "activity" },
    { legacyAnchor: true, label: "legacy" },
  ])(
    "passive session shutdown preserves durable Keep across restart with $label anchor",
    ({ legacyAnchor }) =>
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.service.sweep;
        yield* h.patch({ disposition: "kept", ...(legacyAnchor ? { anchorAt: NOW } : {}) });
        const kept = yield* h.row;
        yield* TestClock.adjust("8 days");
        // session.exited changes projection updatedAt without an unsettled event.
        yield* Ref.set(h.anchors, [{ ...ANCHOR, updatedAt: "2026-09-09T00:00:00.000Z" }]);
        const restarted = yield* h.freshService;
        yield* restarted.sweep;
        const retained = yield* h.row;
        assert.equal(retained.disposition, "kept");
        assert.equal(retained.anchorAt, kept.anchorAt);
        assert.equal(retained.scheduledAt, kept.scheduledAt);
        assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
        // Real user work clears inactivity, even if an older metadata baseline was later.
        yield* Ref.set(h.anchors, [{ ...ANCHOR, settledAt: null, unsettledAt: OLD }]);
        yield* restarted.sweep;
        assert.equal((yield* h.row).disposition, "live");
        assert.isNull((yield* h.row).scheduledAt);
        yield* Ref.set(h.anchors, [
          {
            ...ANCHOR,
            settledAt: "2026-09-09T00:00:00.000Z",
            updatedAt: "2026-09-09T00:00:00.000Z",
          },
        ]);
        yield* restarted.sweep;
        assert.equal((yield* h.row).disposition, "pending_archive");
        assert.equal((yield* h.row).scheduledAt, "2026-09-09T00:00:00.000Z");
      }),
  );
  test.each([
    { legacyAnchor: false, label: "activity" },
    { legacyAnchor: true, label: "legacy" },
  ])(
    "automatic archive survives provider shutdown during quiescence with $label anchor",
    ({ legacyAnchor }) =>
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.service.sweep;
        if (legacyAnchor) yield* h.patch({ anchorAt: NOW });
        yield* TestClock.adjust("8 days");
        yield* Ref.set(
          h.beforeValidate,
          Ref.set(h.anchors, [{ ...ANCHOR, updatedAt: "2026-09-09T00:00:00.000Z" }]),
        );
        yield* h.service.sweep;
        assert.include(yield* Ref.get(h.calls), "disk:archive:false:false");
        assert.equal((yield* h.row).disposition, "archived");
        assert.isNull((yield* h.row).refusalCode);
      }),
  );
  test(
    "revalidates activity under the operation lease before touching disk",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "archive" } });
      yield* Ref.set(h.beforeValidate, Ref.set(h.anchors, [{ ...ANCHOR, unsettledAt: NOW }]));
      yield* h.service.sweep;
      assert.include(yield* Ref.get(h.calls), "operation");
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
      assert.equal((yield* h.row).refusalCode, "space_transitioning");
    }),
  );
  test(
    "periodic sweeps run after activation and settings re-enable starts a fresh countdown",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.start();
      assert.equal((yield* h.row).scheduledAt, null);
      yield* Deferred.succeed(h.activation, undefined);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      assert.equal((yield* h.row).scheduledAt, NOW);
      yield* h.updateSettings(false);
      yield* TestClock.adjust("1 minute");
      yield* h.service.drain;
      yield* h.updateSettings(true);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      assert.equal((yield* h.row).scheduledAt, "2026-09-01T00:01:00.000Z");
      yield* TestClock.adjust("1 minute");
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      assert.equal((yield* h.row).archiveDeadlineAt, "2026-09-08T00:01:00.000Z");
    }),
  );
  test(
    "does not resurrect cleanup when Keep wins during deleted-thread draining",
    Effect.gen(function* () {
      const h = yield* harness({ deleted: true });
      yield* Ref.set(
        h.onDrain,
        h.patch({ disposition: "kept", deleteIntentSequence: null }).pipe(Effect.orDie),
      );
      yield* h.service.sweep;
      assert.equal((yield* h.row).disposition, "kept");
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
    }),
  );
  test(
    "domain activity wakes the worker and cancels the schedule before the timer",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.start();
      yield* Deferred.succeed(h.activation, undefined);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      yield* Ref.set(h.anchors, [{ ...ANCHOR, unsettledAt: NOW }]);
      yield* PubSub.publish(h.events, activityEvent(1_000_043));
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      assert.equal((yield* h.row).scheduledAt, null);
    }),
  );
  test(
    "re-enable retains its reset for a leased project until the lease expires",
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.service.start();
      yield* Deferred.succeed(h.activation, undefined);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      const row = yield* h.row;
      yield* h.repo.acquireLease({
        projectId: ID,
        expectedEpoch: row.leaseEpoch,
        ownerToken: "other-operation",
        now: NOW,
        leaseUntil: "2026-09-01T00:03:00.000Z",
      });
      yield* h.updateSettings(false);
      yield* TestClock.adjust("1 minute");
      yield* h.service.drain;
      yield* h.updateSettings(true);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      assert.equal((yield* h.row).scheduledAt, NOW);
      yield* TestClock.adjust("2 minutes");
      yield* h.service.drain;
      yield* h.service.sweep;
      assert.equal((yield* h.row).scheduledAt, "2026-09-01T00:03:00.000Z");
    }),
  );
  test(
    "switching suggestions to automatic cleanup starts a fresh grace window",
    Effect.gen(function* () {
      const h = yield* harness({ policy: { onAllThreadsSettled: "suggest" } });
      yield* h.service.start();
      yield* Deferred.succeed(h.activation, undefined);
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      yield* TestClock.adjust("8 days");
      yield* h.service.drain;
      yield* h.updateSettings(true, { onAllThreadsSettled: "archive-after-grace" });
      yield* Queue.take(h.reads);
      yield* h.service.drain;
      assert.equal((yield* h.row).scheduledAt, "2026-09-09T00:00:00.000Z");
      assert.equal((yield* h.row).archiveDeadlineAt, "2026-09-16T00:00:00.000Z");
      assert.isFalse((yield* Ref.get(h.calls)).some((call) => call.startsWith("disk:")));
    }),
  );
});

test(
  "automatic saga archive waits for each member schedule, Keep, and grace",
  Effect.gen(function* () {
    const h = yield* harness({ saga: true });
    const memberId = ProjectId.make("member");
    yield* Ref.update(h.projects, (projects) => [
      ...projects,
      {
        ...PROJECT,
        id: memberId,
        workspaceRoot: "/member",
        stave: { ...PROJECT.stave!, spaceId: "member" },
      },
    ]);
    yield* h.repo.ensure({
      projectId: memberId,
      workspaceRoot: "/member",
      spaceId: "member",
      manifestCreatedAt: OLD,
      now: NOW,
    });
    yield* h.service.sweep;
    yield* TestClock.adjust("7 days");
    let row = Option.getOrThrow(yield* h.repo.getByProjectId(memberId));
    const now = DateTime.formatIso(yield* DateTime.now);
    const lease = Option.getOrThrow(
      yield* h.repo.acquireLease({
        projectId: memberId,
        expectedEpoch: row.leaseEpoch,
        ownerToken: "member-keep",
        now,
        leaseUntil: DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { minutes: 1 })),
      }),
    );
    yield* h.repo.updateDisposition({
      projectId: memberId,
      leaseEpoch: lease.leaseEpoch,
      ownerToken: "member-keep",
      now,
      patch: { disposition: "kept" },
    });
    yield* h.repo.releaseLease({
      projectId: memberId,
      leaseEpoch: lease.leaseEpoch,
      ownerToken: "member-keep",
      now,
    });
    yield* h.service.sweep;
    assert.equal((yield* h.row).disposition, "pending_archive");
    assert.isFalse((yield* Ref.get(h.calls)).includes("operation"));
    row = Option.getOrThrow(yield* h.repo.getByProjectId(memberId));
    const nextLease = Option.getOrThrow(
      yield* h.repo.acquireLease({
        projectId: memberId,
        expectedEpoch: row.leaseEpoch,
        ownerToken: "member-reset",
        now,
        leaseUntil: DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { minutes: 1 })),
      }),
    );
    yield* h.repo.resetScheduleEpisode({
      projectId: memberId,
      leaseEpoch: nextLease.leaseEpoch,
      ownerToken: "member-reset",
      now,
      disposition: "pending_archive",
      anchorAt: OLD,
      scheduledAt: now,
      archiveDeadlineAt: DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { days: 7 })),
    });
    yield* h.repo.releaseLease({
      projectId: memberId,
      leaseEpoch: nextLease.leaseEpoch,
      ownerToken: "member-reset",
      now,
    });
    yield* h.service.sweep;
    assert.equal((yield* h.row).disposition, "pending_archive");
    assert.isFalse((yield* Ref.get(h.calls)).includes("operation"));
  }),
);
