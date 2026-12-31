# Architecture

Lecturn keeps execution in the environment that owns the workspace. Web, desktop, and mobile
clients control it over authenticated RPC. A remote client must never substitute its own filesystem,
provider credentials, or machine state for the environment's. The desktop app bundles a server,
but its renderer follows the same boundary.

## Ownership boundaries

- **Server (`apps/server`).** Owns provider processes, terminals, Git, checkpoints, durable state,
  and project files.
- **Client runtime (`packages/client-runtime`).** Owns shared connection management and domain
  state across web, desktop, and mobile so reconnect and multi-environment behavior do not diverge.
  Clients supply platform services and UI. See [connection runtime](./09_connection-runtime.md) and
  [remote environments](./05_remote.md).
- **Contracts (`packages/contracts`).** The typed wire boundary between independently versioned
  clients and servers. Subscriptions send only the state a client needs. Authentication of a socket
  does not authorize every method on it; see [environment auth](./04_environment-auth.md).
- **Providers (`packages/provider-*`).** Provider-specific protocols and quirks stay behind an
  adapter. Orchestration and clients read capabilities, never provider names. See
  [providers](./03_providers.md).

## Settings ownership

Client preferences live in the current client; environment defaults and project overrides live on
their owning server. An unavailable settings target must never fall back to another environment.
**All environments** is an explicit bulk edit of currently connected servers, not a durable global
default or sync promise.

## Durable intent and side effects

Orchestration state is decided as events, and persisted projections are the source of truth once
applied. The [orchestrator](../../apps/server/src/orchestration-v2/Orchestrator.ts) serializes
commands and decides events without doing I/O.
[EventSink](../../apps/server/src/orchestration-v2/EventSink.ts) commits events, persisted
projections, command receipts, and outbox effects in one database transaction, then notifies
subscribers.

The [effect worker](../../apps/server/src/orchestration-v2/EffectWorker.ts) runs side effects after
commit and feeds results back as commands. A command acknowledgement therefore means intent
committed, not that provider, checkpoint, or follow-up work finished. Never put external I/O in
command decisions or the database transaction. Effects tied to a lost provider process are retired
on recovery rather than replayed.

[Projection maintenance](../../apps/server/src/orchestration-v2/ProjectionMaintenance.ts) deletes only
events that a newer one supersedes by default, so a replay from any cursor reaches the same state.
With `LECTURN_PRUNE_COVERED_EVENTS` on, the event log retains only a bounded replay window and
projections cannot be rebuilt from it. Pruning never passes the cursor of a durable consumer: decision
ingestion, an active Squire, or a live Stave lifecycle tail. Retained events must remain decodable across upgrades: schema changes affect stored
history at startup, not just live RPC traffic.

Stave lifecycle work and Squires react to committed events beside the orchestrator and write only
through ordinary commands, never inside command decisions. See [Stave integration](./stave-integration.md)
and [Squires](./squire.md).

## Migration ledger and fork data

Lecturn's ledger used ids 1-69 before it took upstream's V2 schema, so every later upstream migration
runs under a new id above the fork's latest: upstream 55 is id 70 here. The comments in
[`Migrations.ts`](../../apps/server/src/persistence/Migrations.ts) record each upstream id. A migration
that upstream may already have run on a shared database must be safe to run again. Never reuse or
reorder an id: a recorded higher id hides a lower one forever.

Both products published ids 48-54 under different names. Compatibility migrations 64-69 replay both
sides' changes, and a known-divergence map accepts upstream's names there. The V2 preview repair acts
only on preview ledgers, which no Lecturn database has.

The V1 to V2 importer copies the whole database, so fork-owned tables (`thread_notes`, `decision_*`,
`contextual_*`, `stave_*`, `saga_workbench*`, `pull_request_watch*`) travel with it. Fork readers must
use V2 projections and events, because V2 stops writing the V1 projection tables after cutover. The
import carries fork lineage (`forked_from_json`) and import origin (`imported_from_json`) but not the V1
resume cursors: migrated threads continue through the legacy handoff. Message ids are preserved, so
thread note anchors survive.

## Turn completion and checkpoints

A provider turn ending and follow-up work settling (checkpoints, diffs, PR sync) are separate
milestones. Late finalization must not keep the client showing provider work as active or extend
recorded provider duration.

A run is `completed` when its provider turn ends; the turn-end checkpoint is captured afterwards as
an outbox effect on the thread's effect lane. Until that capture commits, readers treat the missing
checkpoint as pending, and command decisions still see the run as `waiting`, so steers, queued
turns, rollback and restore line up behind the capture.

Checkpoints use hidden Git refs so workspace snapshots never add commits to the user's branch.
Reverting a checkpoint must coordinate workspace state with the provider conversation: if the
provider cannot roll back its conversation, reject the revert before touching the filesystem.
[Checkpoint rollback](../../apps/server/src/orchestration-v2/CheckpointRollbackService.ts) first checks
that the checkpoint is ready, belongs to the thread's active provider, and shares its workspace with no
other thread. It rolls back the provider conversation, then restores files. The two steps are not atomic:
a filesystem error after the provider rolled back is still reported as a failed revert. A revert needs no
live session, because rollback reopens the thread's session from its persisted native reference.

Thread settlement is server-owned. Clients render persisted settlement state rather than deriving it
from local clocks or PR caches.

## Desktop process isolation

Native modules never load on the Electron main process startup path. Native capabilities that can
crash or stall (such as accessibility or window-capture helpers) run in isolated child processes or
workers with deadlines, never as top-level imports in main.

See the [glossary](./00_glossary.md) for shared terms and the
[development runbook](../operations/00_development.md) for setup and checks.
