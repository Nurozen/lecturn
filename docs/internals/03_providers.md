# Providers

Provider protocols, account ownership, permissions, and capabilities belong at the
[adapter boundary](../../packages/provider-core/src/server/ProviderAdapter.ts). Orchestration and
clients read declared capabilities, never provider names.

## Identity and integration shape

- **App IDs are primary; provider IDs are refs.** Never match native provider IDs globally without
  provider/session/thread scope, and never let child provider turn completions close a parent run.
- **Route by provider instance, not driver kind.** Session state, catalogs, and credentials belong
  to a provider instance so two accounts on the same driver cannot share mutable state. Strip
  ambient credentials the instance did not configure.
- **Strict ACP compliance for non-first-party agents.** Generic
  [ACP Registry](../user/providers-acp.md) and local ACP commands follow the ACP specification
  strictly—never deviate from the spec or add agent-id checks, vendor extensions, or
  driver-specific workarounds in the shared ACP adapter for non-first-party agents. If an upstream
  ACP agent deviates from or lacks part of the spec, let orchestration degrade through capabilities
  rather than special-casing it here. Dedicated ACP flavors (over `packages/provider-acp`) are
  reserved for first-party drivers that need behavior outside the ACP spec; native
  `ProviderAdapterV2` adapters are only for non-ACP protocols.
- **Package boundaries.** Providers live in `packages/provider-<name>` (see
  [Pi](../../packages/provider-pi) as reference). Server code imports only
  `@lecturn/provider-core/server/*`, contracts, and shared, reaching host capabilities through
  `ProviderHost` rather than `apps/server`. Client definitions (`./client`) must stay browser- and
  React Native-safe.

## Choose the integration shape

The generic ACP integration excludes per-agent branches, private vendor RPC or HTTP calls, and
readers for a vendor CLI's credentials or history. A dedicated driver requires a maintainer's
explicit decision to own that integration. Existing exceptions establish no precedent.

Decline workarounds for agents that violate the ACP spec and ask the author to file an issue with
the agent's maintainer, including a minimal protocol transcript and the relevant spec section.
Missing portable capabilities belong upstream in ACP. Vendor-neutral primitives, including shared
ACP text generation and user-hosted HTTP quota sources, are welcome.

A misleading permission guarantee in Lecturn is a Lecturn bug. Correct the shared behavior so the capability
and permission claims match what the protocol can enforce.

## Honest capabilities and permissions

- **Declare only what the provider actually supports.** Turn off fork, rollback, steering, or
  subagent capabilities the provider lacks so orchestration degrades cleanly (for example, portable
  context handoff for forks). A capability left enabled that fails at runtime is a bug.
- **Never emulate missing permission modes.** Expose only modes the provider enforces natively; do
  not fake a mode by auto-answering approvals in Lecturn. Unoffered stored modes fall back to Supervised.
  Pass native approval and question option IDs through unchanged, and ensure every request can be
  declined.
- **Hide plan mode unless it produces proposed-plan cards.**
- **Startup phases come from real signals.** An adapter reports the step a starting turn is on as
  `startupPhase` on its provider session, and only when the protocol says so: a notification or an
  awaited request with one meaning, never a timer. Clear it the moment the provider can be doing
  something else. Clients show it until the run's first output. A session that serves several
  threads names the one it describes with `startupPhaseThreadId`.
  Nothing an adapter emits during `openSession` is visible, because the session is not attached yet.
  Turn start republishes `runtime.providerSession`, so a phase that spans it must be on that record.
- **Reject conversation rollback before touching files** when the provider cannot roll back its
  conversation (see [checkpoints](./01_architecture.md#turn-completion-and-checkpoints)).

## Adapter capabilities and presentation

Command policy gates per-provider behavior on the adapter's `OrchestrationV2ProviderCapabilities`
([contract](../../packages/contracts/src/orchestrationV2.ts)). `sessions.supportsModelSwitchInSession`
decides whether a model change stays in the session; `threads.canForkThread` and `canForkFromTurn` decide
whether a fork is native. Every provider can fork: without a native fork the orchestrator hands the
source transcript to a fresh session. See [thread forking](./thread-forking.md).

Provider snapshots carry hints for clients that never gate an action. `conversationFork` (`native` or
`unsupported`) mirrors `canForkThread`; Codex, Claude, and OpenCode are native.
`conversationForkRequiresAnchor` lets clients hide old fork points without a provider turn anchor
(Claude). `externalSessions` says whether the instance lists sessions made outside Lecturn; see
[importing external sessions](./thread-forking.md#importing-external-sessions).

A driver hosts [Squires](./squire.md) only once it is decided in `DRIVER_SUPPORT`
([`SquireService.ts`](../../apps/server/src/squire/SquireService.ts)). Enabling one requires provider-side
MCP isolation on start, resume, and fork: a home thread attaches Lecturn's MCP server and nothing else,
and a probe attaches none.

## Provider notes

- **Codex rollback.** Codex 0.156 removed `thread/rollback`, so a rollback replaces the native thread by
  forking through the last retained turn; removing every turn starts a fresh one. The Lecturn thread ID
  stays. The runtime adopts the new resume cursor only after the request succeeds, ignores later
  notifications from the retired thread, and persists the binding before it reports success. If Codex
  refuses to fork legacy history, that error is surfaced unchanged.
- **GitHub Copilot health check.** The probe never opens an ACP session. It reads the model list from
  `copilot help config`, which is the installed version's catalog and not the account's, so org policy can
  still reject a listed model at turn time. Auth state comes from a short-lived `copilot --acp` process
  that answers `initialize` and `authenticate`. Token variables are not trusted, because Copilot falls
  back to its keychain login.
- **GitHub Copilot turns.** `--no-ask-user` is required, since ask-user questions have no ACP answer path.
  Cancel waits for Copilot to resolve the prompt as `cancelled`. Plan mode writes `plan.md` in Copilot's
  session state directory; the adapter hides those edits and emits the plan at the end of the turn.

## Process, setup, and security boundaries

- **Health checks must stay passive.** Background status and model probes must never open a session
  that starts MCP servers, runs hooks, or launches a login flow. Reserve heavier probes for explicit
  refresh or setup.
- **Updates run only through a provably owning installer.** Prove ownership from the resolved
  executable path (or use a self-updater that checks its own install); leave ambiguous, pinned, or
  read-only installs (such as Nix) manual-only. GitHub Copilot is the one provider whose other installs
  update themselves: a path that is not a Node package install runs `copilot update`. Ownership is
  re-read in the background after detection, because the login-shell `PATH` can change which executable
  resolves, and again immediately before an update runs.
- **Attachments stay outside the project workspace.** Never copy uploads into the project tree to
  bypass a provider's sandbox or approval rules.
- **Lecturn MCP tools.** Inject the thread's authenticated MCP server so agents can reach Lecturn tools, and
  keep turns working if that server is unreachable. The injected server is named `lecturn`, so tool names
  start with `mcp__lecturn__`; saved loadouts and allow lists depend on that prefix. Tools that wait
  (`delegate_task`, `lecturn_thread_wait`) time out after 30 seconds by default and 45 at most, below the
  60-second request timeout of common MCP clients, and a timeout never cancels the work.

## Model manifest

The bundled [`model-manifest.json`](../../apps/server/src/provider/model-manifest.json) enables
offline startup while remote fetches from `main` update metadata between releases. A bundled
manifest outranks the cached remote copy by `updatedAt`, so **bump `updatedAt` on every edit**.
Declare broken-version minimums in the manifest policy rather than as driver constants. Test catalog
and adapter semantics with synthetic model names so adding a model never requires duplicating config
in tests.

Codex, Claude, and Antigravity discover models from their runtime, so a new model appears without a
manifest edit. Claude Code reports them in the Agent SDK initialization response, without a prompt.
Reported IDs, aliases, and capabilities take precedence over the manifest, which adds what the runtime
does not report, keeps older model IDs, and is the fallback when discovery fails. Discovery is cached per
instance and CLI version; a failed or empty probe keeps the last list for the same version.

Discovered models are visible by default. Only a matching entry in `providers.<driver>.models` with
`status: "legacy"` moves one into Legacy. The `currentModels` lists serve older clients only: absence
from a list does not mean legacy. Custom model identifiers stay opaque.

## Cross-provider traps and testing

Prove adapter behavior with replay fixtures recorded from the real provider and replayed through the
real orchestrator, adapter, and projections. Hand-written protocol frames guess at wire behavior; use
unit tests for pure logic and failure paths a real provider cannot trigger on demand.

Traps that have broken multiple adapters:

- **Lazy config advertisement.** Providers often advertise options only after a session opens or a
  model runs. Wait for advertisement before applying settings, and skip unoffered stored options
  rather than failing.
- **`"Default"` is a sentinel, not a model ID.** Never send it to a provider; clear or reset the
  session's model selection instead.
- **Early Stop.** Cancelling before the provider registers the prompt can be ignored or strand a
  session. Gate cancellation on the provider's turn-started signal.
- **Work outliving a turn.** Background tasks, subagents, and provider-initiated continuations can
  report after Lecturn's turn settles. Route subagent updates by subagent (not active run), request
  continuations when needed, and report pending background work so idle cleanup does not kill the
  session.
- **Terminal settlement.** Every terminal path (completion, Stop, provider error, process exit) must
  settle open tool calls, subagents, and pending requests.
- **Usage limits.** Classify quota/rate-limit errors as `usage_limit` (with reset time when
  available) rather than generic failures.
- **Symlinked workspaces.** Test symlinked paths (such as macOS `/tmp`); providers that compare
  canonical paths break if cwd handling disagrees.
