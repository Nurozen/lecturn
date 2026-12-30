# Lecturn Connect

Lecturn Connect uses Clerk for cloud identity. The relay manages environment links, bootstrap
credentials, and managed tunnel allocations. Regular HTTP and WebSocket traffic goes directly from
clients to the environment's tunnel hostname—the relay Worker is not in the data path.

The one forwarded exception is automation webhooks
([`HookForwarder.ts`](../../infra/relay/src/hooks/HookForwarder.ts)), which give senders a stable
URL while leaving token/signature verification to the environment and keeping bodies/tokens out of
traces. Opt-in offline holding stores raw webhook requests in a per-link Durable Object
([`HookInboxObject.ts`](../../infra/relay/src/hooks/HookInboxObject.ts)) rather than Queues or
Postgres because held requests need per-link ordering, retry timing, and larger payload limits.
Every forward carries `x-lecturn-relay-delivery-id`, so an environment can drop a repeated delivery.

Deployment and Clerk configuration live in the [Connect setup runbook](../operations/02_connect-setup.md).

## The relay is a trusted broker

- **DPoP-bound bootstrap minting.** For a linked user, the relay asks the environment to mint a
  one-time bootstrap credential bound to the client's DPoP key. The client redeems it directly with
  the environment for an [environment session](./04_environment-auth.md). The relay never sees session
  tokens, and a bootstrap credential is useless without the client's proof key.
- **Mutual authentication.** The environment accepts only bounded, replay-guarded relay proofs for
  its own identity, linked user, and operation; the relay verifies signed environment responses
  bound to the request nonce and client proof key so nothing behind the tunnel can impersonate the
  environment ([`CloudLink.ts`](../../apps/server/src/cloud/CloudLink.ts),
  [`EnvironmentConnector.ts`](../../infra/relay/src/environments/EnvironmentConnector.ts)).
- **Explicit trust assumption & device approval.** DPoP protects an honest exchange, not a
  compromised relay signing key. Enabling `requireConnectDeviceApproval` shifts trust from the relay
  to approved DPoP key thumbprints: untrusted keys mint credentials that cannot be spent until
  someone with `access:write` approves the key, and revoking a key revokes all of its sessions and
  pending credentials. Approving admits a device already signed in to the owner's cloud account
  and returns no credential to the approver, so `access:write` alone is enough, as it is for
  turning the setting off.
- **Anti-hijack and anti-SSRF rules.** Managed tunnels expose only the server's own loopback HTTP
  origin (ignoring caller-supplied origins). The relay refuses to relink an active environment ID
  under a different key until unlinked, resolves endpoints only from its own managed allocations,
  and never follows redirects on health or mint requests.

## Link, allocation, and tunnel lifetimes

- CLI authorization, desired exposure, and a running connector have separate lifetimes: linking can
  record intent while stopped, and logout revokes cloud credentials without uninstalling the
  background service.
- Normal CLI shutdown releases its paid tunnel while keeping the hostname reservation and allocation
  record (so the environment shows offline rather than unauthorized). Client-installed links and
  update handoffs retain the tunnel across shutdown so updates do not pay DNS/routing propagation
  delay.
- Every allocation mutation bumps its `generation`. Unlink commits authorization revocation before
  external teardown, and release/reclamation lock on the claimed generation so delayed cleanup never
  deletes a tunnel reused by a concurrent restart or relink
  ([`ManagedEndpointProvider.ts`](../../infra/relay/src/environments/ManagedEndpointProvider.ts)).
- Idle tunnel reclamation deletes only tunnels whose host has registered recovery (and never
  unallocated orphans) so hosts that cannot self-heal are left alone.

## OAuth traps

- Interactive clients use Clerk session-template JWTs; the headless CLI uses a public PKCE OAuth
  client with no secret. The relay must accept both.
- Loopback CLI login starts on the hosted `/connect` page so sign-in finishes before Clerk's
  authorize endpoint (going straight to authorize drops parameters across sign-in redirects).
- SSH and headless sessions use Clerk's OAuth device authorization grant directly against Clerk's
  token endpoint, which must stay enabled on the CLI OAuth application.

## Boot-time origin sync

A managed tunnel forwards to the loopback origin (`http://127.0.0.1:<port>`) the relay recorded when
the link was made, but the local port is not stable: the desktop app scans upward for a free port on
every launch. The CLI startup reconcile re-links with the current origin, but it only runs for links
made by `lecturn connect link`. Links installed from the desktop, web, or mobile UI have no CLI token
and no boot-time re-provision, so after activation the server instead calls the relay's
environment-authenticated `PUT /v1/environments/:environmentId/managed-endpoint-origin` with the port
it actually bound, using the stored environment credential and the persisted relay URL. Without this,
a port change left `cloudflared` dialing a dead port and every relayed request failed with
`endpoint_request_failed` until the user unlinked and relinked. The sync retries transient failures
on the same bounded schedule as the reconcile, never blocks startup, and treats a 404 from an older
relay as "not supported" rather than an error.

The background service has an independent lifecycle. Connect setup may offer to install it, but
logout leaves it running; manage it with `lecturn service status`, `install`, `update`, and `uninstall`.

## Device relay reservation

Updated hosts reserve loopback TCP port `47391` while publishing, including activity-only links. This kernel-owned lease is shared across OS users, release channels, and Lecturn homes on the same host. A competing installation remains usable locally and reports the owning environment in **Settings → Relay**. Unlink or stop the owner, then use **Retry relay** in the blocked installation. Health reads do not acquire the reservation.

The lease releases on orderly shutdown or process exit without PID-file cleanup. Tests use ephemeral ports and owned child processes. Older builds do not participate, and isolated VM/container network namespaces have their own reservations. An abruptly killed host can leave an orphan connector process, but its backend is gone; the reservation does not terminate unrelated processes.

Account ownership changes are serialized across validation, connector changes, and credential persistence. Sidebar ownership combines relay catalog account tags with the primary host's verified publisher, revalidated after reconnect and foregrounding. Direct/SSH connections are not assigned to the active account merely because that account is selected.

## Multiple Signed-in Accounts

Web and desktop can serve several Connect accounts at once through Clerk multi-session. An account is
a Clerk user ID. Native mobile retains multiple accounts too, with account-scoped push registration
and Live Activities when the relay advertises the required capability.

- **Clerk dashboard.** Multi-session is a per-instance setting (**Sessions → Multi-session handling**).
  It is on for the production instance. A fork on a plan without it keeps working with one account:
  the loaded environment reports `authConfig.singleSessionMode`, and **Add account** is offered only
  when that reads `false`. clerk-js exposes the value on an internal field only
  (`__internal_environment`), so `readClerkSingleSessionMode` checks every step and treats anything
  unexpected as single-session.
- **Always enabled.** Multi-account support ships in web, desktop, and native mobile. There is no
  build flag. Clerk multi-session support, account limits, environment ownership, and mobile relay
  capability checks still control whether another account can be added.
- **Older browser tabs.** Hosted web shares one Clerk client across tabs. Current clients keep
  writing `lecturn:multi-account-enabled` every 20 minutes so older single-account clients ask for
  a reload rather than signing out an account the updated app added. The compatibility marker
  becomes stale after two hours without a writer.
- **Known-account list.** `apps/web/src/cloud/knownAccounts.ts` persists the accounts this client
  holds data for under `lecturn:accounts:v1`. Clerk's session list is not the source of truth: a
  session can disappear through expiry, cookie loss, or a 401 refetch without any sign-out. An
  account leaves the list, and its relay environments, drafts, and token cache are swept, only on a
  sign-out started in Lecturn. That cleanup also sweeps the view stores keyed
  by the removed environments (`environmentOwnedState.ts`). Removing an environment by hand, or a
  platform environment going away, clears drafts only, so adding it back restores its layout. A
  known account without a signed-in session **needs sign-in**: its environments stay in the catalog,
  disconnected. Signing one out has no Clerk session to end, so it is recorded as a sign-out mark
  under `no-session:<accountId>`, after any unpublish succeeded, and survives a reload. Storage is per origin, so a locally
  served web app keeps one list per port. `connectAccounts.ts` keeps each known account's email and
  image next to the list (`lecturn:account-profiles:v1`) so an account that needs sign-in still has a
  name.
- **Per-account token reads.** `readToken(accountId)` in `apps/web/src/cloud/accountTokens.ts` finds
  the account's session in `clerk.client.signedInSessions` at call time and reads the
  `lecturn-relay` template token from it. Template tokens only, since a bare `getToken()` on a
  non-active session would touch the active session's cookie. All reads share one permit, because on
  Electron each response rotates the client JWT. The token's `sub` claim must equal the requested
  account; a mismatch resolves `null` and is logged once.
- **clerk-js pin.** Reading tokens from a non-active session is undocumented behavior, so hosted web
  loads exact builds (`PINNED_CLERK_VERSIONS` in `BrowserManagedAuthShell.tsx`) and warns when another
  version loaded. `accountTokens.test.ts` runs against the pinned build and the one `@clerk/electron`
  bundles. Bump the pin together with that test.
- **Ownership.** Relay catalog targets carry an optional `accountId`. `relayAccountByEnvironmentId`
  builds the environment-to-account lookup from those tags; thread and project view models carry only
  `environmentId`. Direct, Tailscale, and SSH environments have no owner.
- **Add-account gate.** `decideAddAccountGate`
  (`packages/client-runtime/src/relay/connectAccounts.ts`) allows another account when
  Clerk reports multi-session, fewer than five accounts are known, and no relay entry is untagged.
  Entries in the registry's in-memory `unlistedRelayEnvironmentIds` are ignored, since no signed-in
  account lists them and a new account cannot be handed them.
- **Account UI.** `ConnectAccountMenu.tsx` replaces the `UserButton` popover. **Manage account** calls
  `clerk.openUserProfile` with the three custom pages from `connectProfilePages.tsx`, mounted through
  portals the way `UserButton.UserProfilePage` does. Clerk's profile belongs to the active account, so
  it opens under `withActiveAccount` for any signed-in account, and its Billing tab
  (`BillingAccount activeAccountOnly`) has no picker.
  `AccountMark.tsx` renders the owner's short mark on sidebar thread rows and Connect environment rows
  once two accounts are known.
- **Reads never depend on the active session.** Relay-backed data (billing, teams, environment lists,
  link and unlink) is fetched with the chosen account's own token: `readToken(accountId)`, or the
  clients in `apps/web/src/cloud/accountRelayClients.ts` that wrap it. `setActive`, to choose an
  account, is called in one place only: `withActiveAccount(accountId, fn)` in
  `apps/web/src/cloud/withActiveAccount.ts`. It holds one mutex, switches only when the account is not
  already active, checks `clerk.user.id` before and after `fn`, throws `ActiveAccountError` on a
  mismatch, and does not restore the previous active session. A timed-out switch retains its mutex
  until the in-flight Clerk request settles; it cannot run a late authorization callback. Expired
  queued turns do not start. Use it only where Clerk itself has to
  act as the account: the CLI authorize redirect, opening Clerk's profile, and **Make active** in the
  account menu. Do not add a second `setActive` caller. (The sign-out plan also calls `setActive` to pick the session that survives a sign-out.)
- **Account pickers.** A surface that acts for one account calls `useConnectAccountPicker(surface)`
  (`apps/web/src/components/clerk/ConnectAccountPicker.tsx`). It returns the account to act as and a
  `picker` node, which is `null` when fewer than two accounts are known; the
  account is then Clerk's active one. `resolvePickedAccount`
  (`apps/web/src/cloud/accountPicker.ts`) picks the default among signed-in accounts: the choice made
  in this picker, the surface's own account (the onboarding wizard's new account), the open thread's
  owner, the account last used on that surface (`lecturn:account-picker:v1`), then the active
  account. The thread route records its environment in `openThreadEnvironmentIdAtom`, because
  Settings replaces that route. Accounts that need sign-in are listed disabled with the reason in a
  tooltip. Surfaces: publish (`ConnectionsSettings.tsx` and `ConnectOnboardingDialog.tsx`, surface
  `publish`), Billing and Teams (`account-settings`, shared so both tabs show one account, and keyed
  by account id so a switch remounts), and `/connect` (`cli-authorize`).
- **Publishing.** `useCloudLinkController({ accountId, onSelectAccount })` links, unlinks, selects the
  team, and checks the subscription as `accountId`. The computer still links to one account.
  `describePublishAccount` (`cloudLinkAccount.ts`) decides what another account may do about an
  existing link: a known publisher is named by email and can be chosen in the picker or unlinked
  (with its token when it is signed in, without one when it needs sign-in); an unknown publisher's link
  stays blocked with guidance to sign in to its owner.
- **CLI authorize.** Clerk's OAuth authorize endpoint acts as the active account.
  `decideConnectCliAuthorizeStep` (`connectCliAuth.ts`) keeps the immediate redirect for one account
  and shows the chooser for two or more, then redirects inside `withActiveAccount`. The chosen account
  ID is kept in `sessionStorage` with the request's `state`. The callback names Clerk's actual user
  and flags a mismatch with the choice.
- **Command palette.** `useConnectAccountPaletteItems` adds "Add Lecturn Connect account", "Go to
  account", "Sign out of", and "Sign out of all accounts". The palette renders without Clerk, so the
  actions run in `ConnectAccountCommandsHost`, mounted by `ManagedRelayAuthProvider`, and reach the
  palette through `connectAccountCommandsAtom`. The atom lives in `connectAccountCommands.ts`, apart
  from the host, so the palette does not import Clerk.
- **Signed-out account behind an open thread.** Before a leaving account's environments are removed,
  `recordSignedOutAccount` (`accountGone.ts`) notes which ones it owned. The thread route resolves
  `account-gone` from that record while the environment is absent from the catalog, and renders
  `AccountGoneNotice` instead of redirecting to `/`. The record lasts for the page.

## Account presentation and native clients

`@lecturn/shared/accountTint` supplies six preset hues and contrast-preserving role overlays without a native color-library dependency. User metadata is namespaced under `unsafeMetadata.lecturn` as `label` and `preset`. Unknown presets fall back; labels are bounded display text. Web metadata writes run under `withActiveAccount` and validate the returned user ID. Cached profile presentation remains in `lecturn:account-profiles:v1`; it is never an authority for tokens.

Web subscribes to applied theme/preview updates and scopes semantic token overrides to the conversation. Mobile applies the same roles through `ScopedVariables` and a JS theme context before accessibility substitutions. Native navigation and global chrome stay untinted. The desktop activity IPC carries bounded cosmetic account labels and hex color marks without credentials.
