# Upstream integration guide

Read by fresh integration and review agents launched by `run-batches.py`.
Each run pins one coherent upstream checkpoint from pristine `upstream-mirror` and
merges it into the fork through its own reviewed PR. Keep recurring resolution
decisions here. The controller snapshots this guide before loading upstream code.

## The one rule that matters

The integration is a **real `git merge`**. Resolve conflicts in the working
tree and let the workflow record the merge commit. Never `git merge --abort`,
never rebase, never hand-copy upstream changes into a fresh commit. The merge
commit is what makes "commits since the last sync" an exact, cheap query; if
ancestry stops advancing, every future run re-processes the whole backlog.

If a conflict is genuinely beyond automated resolution, leave that file
conflicted, resolve everything else, and say so in the summary. A partial
merge that a human finishes beats a wrong merge.

## Fork-owned: keep ours

Take the fork's version. Read upstream's side first; if it added real behavior
(a new CI step, a new script), port that behavior into the fork's version by
hand rather than taking the file wholesale.

- `.github/workflows/release.yml` — fork-native pipeline (no Blacksmith, no
  AUR publishing, no Vercel, no Discord, no release GitHub App). Keep the
  Lecturn public configuration bindings. Never take upstream's.
- `.github/workflows/ci.yml` — take upstream's job _content_, then re-apply the
  fork's substitutions: every `blacksmith-*vcpu-*` runner becomes
  `ubuntu-24.04` / `macos-26`, `timeout-minutes` stay at the fork's higher
  values, `feat/thread-forking` stays in the branch triggers.
- `.github/workflows/{deploy-relay,desktop-macos-preview,mobile-eas-preview,mobile-fingerprint-check,publish-aur,web-preview}.yml`
  — same runner and repo-guard edits, keep the fork's lines.
- `.github/workflows/{deploy-auth-email,upstream-mirror-sync,upstream-integrate}.yml`
  and `.github/upstream-integration/**` — fork-only, upstream cannot touch them.
- Branding assets: `assets/**`, `apps/web/public/lecturn-mark.svg`,
  `apps/marketing/public/**`, `apps/desktop/resources/dmg/dmg-background-*.svg`.
- Legal and attribution: `LICENSE`, `NOTICE.md`, `licenses/Apache-2.0.txt`,
  `apps/web/THIRD_PARTY_NOTICES.md`, `packages/shared/src/legalNotices.ts`,
  `scripts/generate-legal-notices.ts`,
  `apps/web/public/{privacy-policy,security-policy,terms-of-service}/index.html`,
  `apps/marketing/src/pages/{privacy-policy,security-policy,terms-of-service,legal}.astro`,
  `apps/marketing/src/lib/site.ts`, `README.md`.
- Fork infra: `infra/auth-email/**`, `docs/operations/lecturn-release.md`,
  `docs/user/lecturn-installation.md`.
- `scripts/export-lecturn-icons.ts` is the fork's icon exporter;
  `package.json` `icons:export` / `icons:check` point at it. Upstream's
  `scripts/export-brand-icons.ts` is still present and still upstream-owned, so
  take upstream's side there and port any change worth having into the Lecturn
  script by hand.
- Deleted on purpose, do not resurrect: `apps/marketing/src/lib/tweets.ts`,
  `apps/mobile/assets/widget/LecturnMark.svg`.

## Shared implementation: preserve behavior and Lecturn identity

Review incoming implementation changes in `native/`, `packaging/`,
`oxlint-plugin-lecturn/`, editor and agent configuration, `packages/ssh/`, and
`scripts/lib/brand-assets.ts`. These paths contain Lecturn package names, paths,
commands, and branding, so do not take the upstream version wholesale.
Vendored `.repos/` references remain read-only context.

## Lecturn identity

When upstream introduces product names or identifiers, translate them to the
Lecturn identity below. Preserve upstream copyright and license notices required
by the MIT license in the legal files. Do not restore upstream product branding
elsewhere, including test fixtures, package names, environment variables, paths,
comments, and documents.

| Surface                                               | Lecturn value                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Product names                                         | `Lecturn`, `Lecturn (Alpha)`, `Lecturn (Nightly)`, `Lecturn Dev`, `Lecturn Preview` |
| URL schemes                                           | `lecturn`, `lecturn-dev`, `lecturn-preview`                                         |
| Desktop and mobile application IDs                    | `com.cloudgatherer.lecturn` with the appropriate development or preview suffix      |
| Expo slug                                             | `lecturn`                                                                           |
| Expo updates project                                  | `28b6b009-1a3e-4b67-94f9-1153621531ae`                                              |
| Apple team                                            | `BA887884R2`                                                                        |
| Clerk host                                            | `clerk.lecturn.cloudgatherer.net`                                                   |
| Web hosts                                             | `lecturn.cloudgatherer.net`, `nightly.lecturn.cloudgatherer.net`                    |
| Relay host                                            | `relay.cloudgatherer.net`                                                           |
| Repository                                            | `Nurozen/lecturn`                                                                   |
| npm scope and lint plugin                             | `@lecturn/*`, `oxlint-plugin-lecturn`                                               |
| Server workspace, published package, and binary       | `lecturn`                                                                           |
| Runtime environment variables                         | `LECTURN_*`                                                                         |
| Project configuration                                 | `lecturn.json`, `lecturnProjectFile.ts`                                             |
| State and service                                     | `~/.lecturn`, `lecturn.service`                                                     |
| Install paths                                         | `/Applications/Lecturn.app`, `C:\Program Files\Lecturn\`                            |
| Android icon background and notification color        | `#061522`, `#C89954`                                                                |
| App Store / Play links and inherited usage statistics | Keep removed until independently established for Lecturn                            |
| Clerk Apple sign-in                                   | `false` (fork uses email auth)                                                      |

Configure the original repository with the `UPSTREAM_REPOSITORY` Actions variable
for the mirror workflow. The local controller accepts `--upstream-repository` or
the `UPSTREAM_REPOSITORY` environment variable when using `--refresh-mirror`.
The upstream must differ from this fork; neither tool defaults to self-mirroring.

Versions diverge on purpose. The fork releases independently, so keep the
fork's version number on conflict, never upstream's.

The release stage is fork-owned too. Upstream #20032 renamed its product
stage from Alpha to Beta; Lecturn keeps `Lecturn (Alpha)` on desktop and web,
and mobile production builds show no stage badge. The `"Beta"` literal that
upstream added to the desktop stage type in `packages/contracts` is harmless
because the fork never emits it.

## Fork features and where they collide

**Thread forking** is the largest fork-only surface (~130 files). Fork-only
files, which upstream can never conflict with:
`apps/server/src/orchestration/threadFork.ts` (+ `.test.ts`),
`apps/server/src/orchestration/{Normalizer,decider,projector}.fork.test.ts`,
`apps/server/src/persistence/Migrations/*_ProjectionThreadForkLineage.ts`,
`apps/web/src/hooks/useForkThread.ts`,
`apps/mobile/src/features/threads/thread-fork-menu.ts`,
`packages/shared/src/uuid.ts`, `docs/internals/thread-forking.md`,
`docs/user/forking-threads.md`.

Upstream files the feature edits, where conflicts are expected and should
usually resolve as the **union** of both sides:

- `apps/server/src/orchestration/{decider,projector,Normalizer,Schemas}.ts`
- `apps/server/src/orchestration/Layers/{ProjectionPipeline,ProjectionSnapshotQuery,ProviderCommandReactor,ProviderRuntimeIngestion,CheckpointReactor}.ts`
- `apps/server/src/persistence/{Layers,Services}/Projection{Threads,Turns}.ts`
- `apps/server/src/{ws.ts,config.ts,cli/config.ts}` (`threadForkingEnabled`)
- `apps/server/src/vcs/{GitVcsDriver,VcsDriver}.ts` (worktree ref-counting)
- `apps/server/src/provider/Layers/*Adapter.ts`, `*Provider.ts` (session
  set/resume plumbing)
- `packages/contracts/src/{orchestration,server,environment,provider,keybindings}.ts`
- `packages/client-runtime/src/state/{threadCommands,threadDetail,entities}.ts`,
  `packages/client-runtime/src/operations/commands.ts`
- `apps/web/src/components/{ChatView*,Sidebar,LegacySidebar,CommandPalette}.tsx`,
  `chat/{ChatHeader,MessagesTimeline*}`, `threadActionMenu.logic.ts`,
  `apps/web/src/hooks/useThreadActionMenu.ts`
- `apps/mobile/src/features/{home,threads,layout}/**`

**Managed services**: `infra/auth-email/**`, `infra/relay/src/{db,observability}.ts`,
`infra/relay/scripts/alchemy-output.test.ts` (guards the alchemy output fixes
that beta.76 ships upstream; the former beta.65 patch is gone), and the alchemy
pin in `pnpm-workspace.yaml`.

**Connect multiple accounts** sits behind the `connectMultiAccount` constant in
`apps/web/src/cloud/publicConfig.ts`. Fork-only files:
`apps/web/src/components/clerk/{ConnectAccountMenu.tsx,ConnectAccountMenu.logic.ts,connectProfilePages.tsx,useConnectSignOut.logic.ts}`,
`apps/web/src/components/clerk/{useConnectSignIn.ts,SidebarSignInAgainButton.tsx}`,
`apps/web/src/components/sidebar/{AccountMark,SidebarAccountBar,SidebarSegments}.tsx`,
`apps/web/src/components/sidebar/{sidebarSegments.logic,useSidebarSegments,accountProjectGroups}.ts`,
`apps/web/src/cloud/{connectAccounts,knownAccounts,accountTokens,relayTokenCache,singleAccountGuard,useAccountEmailWhenSeveral}.ts`,
`apps/web/src/cloud/{withActiveAccount,accountPicker,accountRelayClients,cloudLinkAccount,accountGone}.ts`,
`apps/web/src/components/clerk/{ConnectAccountPicker,ConnectAccountCommandsHost,AccountGoneNotice,useConnectAccountPaletteItems}.tsx`,
`apps/web/src/components/clerk/connectAccountCommands.ts`,
`packages/client-runtime/src/relay/{connectAccounts,singleAccountGuard}.ts`, and
their tests.

Call sites in upstream files, which must survive a merge:

- `apps/web/src/components/sidebar/SidebarThreadRow.tsx` (very high churn): one
  import and one `<AccountMark environmentId={thread.environmentId} />` line before
  `{pinIndicator}` in each visible row layout, slim and card.
  If upstream reshapes a row, re-add the single line; never the tooltip.
- `apps/web/src/components/Sidebar.tsx`, segmented sidebar. Wrap, never
  extract: upstream's list body stays where it is. Eight sites, all small:
  1. the `./sidebar/*` imports;
  2. `const sidebarSegmentation = useSidebarSegmentation();` before
     `unsortedProjectGroups`, whose memo calls
     `snapshotsPerAccount(sidebarSegmentation, buildSidebarProjectSnapshots)({...})`
     and lists `sidebarSegmentation` in its deps;
  3. the `useSidebarSegments({...})` call right before `orderedThreads`. It
     takes the partition's lists, the two shelf flags, and the three shelf
     actions (`toggleSnoozedShelf`, `toggleSettledShelf`, `showMoreSettled`) by
     name. A list upstream adds to the body has to be added to
     `SidebarListScope` and passed here;
  4. `orderedThreads` starts with the
     `flattenSegmentsForNavigation(sidebarSegments.segments)` early return and
     lists `sidebarSegments.segments` in its deps. Keyboard order, jump hints,
     and range select all derive from `orderedThreads`, so nothing else changes;
  5. the list `<ul ref={attachListAutoAnimateRef} ...>` is `<SidebarSegments ...>`
     with the same `ref`, `role`, and `className`, and `</ul>` is
     `</SidebarSegments>`;
  6. the body IIFE `{(() => {` ... `})()}` is the render prop
     `{(segment) => {` ... `}}`, and its first lines destructure the list names,
     the shelf flags, and the shelf toggles from `segment`, shadowing the
     component's. Upstream's body reads those names unchanged. The "Show more"
     `<li>` after it stays as the second child: it renders in the one-list
     sidebar only, and `SidebarSegments.tsx` carries a copy for segments, so
     restyle both together;
  7. `sidebar/SidebarDraftBlock.tsx` reads `const ownsEnvironment = useSegmentOwnsEnvironment();`,
     skips a session when `!ownsEnvironment(session.environmentId)`, and lists
     `ownsEnvironment` in the `drafts` memo's deps. It is how a draft whose
     project is not loaded still lands in its account's segment;
  8. `projectScopeItems` maps `nameGroupsByAccount(sidebarSegmentation, projectGroups)`
     and lists `sidebarSegmentation` in its deps.
- `apps/web/src/components/LegacySidebar.tsx`: the `AccountMark` and
  `accountProjectGroups` imports, `<AccountMark environmentId={thread.environmentId} />`
  before `<ThreadWorktreeIndicator thread={thread} />` in the thread row,
  `const segmentation = useSidebarSegmentation();`, and the two grouping calls
  wrapped as `projectKeyMapPerAccount(segmentation, buildPhysicalToLogicalProjectKeyMap)({...})`
  and `namedSnapshotsPerAccount(segmentation, buildSidebarProjectSnapshots)({...})`
  with `segmentation` in both deps lists. Both must stay wrapped, or the
  thread-to-project keys stop matching the project keys.
- `apps/web/src/components/settings/ProjectSettingsPanel.tsx`: a segmented
  sidebar links to the project page with account-scoped group keys, and the
  page has to act on that account's members alone. `useSettingsProjectGroups`
  takes the route's `projectKey`, reads `useProjectAccountScope(projectKey)`,
  and builds with `snapshotsOfAccountScope(accountScope, buildSidebarProjectSnapshots)({...})`.
  The breadcrumb and the panel pass their `projectKey`, and the breadcrumb
  shows the scope's email after the project name.
- `apps/web/src/components/ui/scroll-area.tsx`: the `scrollFade` class list
  ends with `data-[scroll-fade=off]:mask-none`, which `SidebarSegments.tsx`
  sets on the viewport while its opaque bars mark the edges.
- `apps/web/src/components/clerk/LecturnConnectSidebarSignIn.tsx`:
  `LecturnConnectSidebarAvatar` returns `<ConnectAccountMenu />` when the
  constant is on, and the `UserButton` maps `CONNECT_PROFILE_PAGES` instead of
  listing its three `UserProfilePage` tabs. A tab upstream adds goes into
  `connectProfilePages.tsx` so both paths get it.
- `apps/web/src/components/cloud/CloudEnvironmentConnectList.tsx`: the row
  body is the `renderRow` closure, followed by the grouped return. Take
  upstream's row markup inside the closure and keep the `AccountMark` line.
- `apps/web/src/components/cloud/{ConnectSubscriptionGate,ConnectOnboardingDialog}.tsx`:
  `useAccountEmailWhenSeveral` and the copy that reads it.
  Both also take the picked account: `ConnectSubscriptionGate` has an
  `accountId` prop, and the dialog calls `useConnectAccountPicker("publish", ...)`,
  passes `account.accountId` to `useCloudLinkController`, `TeamSelector`, and
  the gate, and renders `account.picker` on the publish step.
- `apps/web/src/components/CommandPalette.tsx` (very high churn): three lines.
  The `useConnectAccountPaletteItems` import, `const connectAccountItems =
  useConnectAccountPaletteItems();` above `const actionItems`, and
  `actionItems.push(...connectAccountItems);` right before `buildRootGroups`.
  The builder is in `clerk/connectAccountCommands.ts`, not in
  `CommandPalette.logic.ts`. Never import `@clerk/react` from the palette.
- `apps/web/src/components/settings/SavedEnvironmentRows.tsx` (very high churn),
  all inside `ConfiguredCloudLinkRow`: the `useConnectAccountPicker("publish", ...)`
  call, the options passed to `useCloudLinkController`, `unlinkBlocked` in the
  destructure, the `unlinkButton` constant, the "Publish as" `SettingsRow`, the
  gate's `accountId`, and the unlink row's control, which shows the mismatch
  action next to `unlinkButton`. Take upstream's rows and re-add these.
- `apps/web/src/cloud/useCloudLinkController.ts`: takes `{ accountId,
  onSelectAccount }`, reads every token through `readToken(accountId)`, and gets
  its mismatch state from `describePublishAccount`. It must not call
  `useClerk` or `setActive`.
- `apps/web/src/components/cloud/{BillingAccount,TeamsAccount,TeamSelector}.tsx`:
  each takes the picked account instead of `useAuth().userId`, builds its relay
  client with `accountRelayClients.ts`, and keeps the `key={accountId}` remount.
- `apps/web/src/components/cloud/ConnectCliAuthSurface.tsx` and
  `apps/web/src/cloud/connectCliAuth.ts`: the effect follows
  `decideConnectCliAuthorizeStep`, and the redirect for a chosen account runs
  inside `withActiveAccount`.
- `apps/web/src/threadRoutes.ts` and `apps/web/src/routes/_chat.$environmentId.$threadId.tsx`:
  the `account-gone` render state, the lazy `AccountGoneNotice`, and the effect
  that sets `openThreadEnvironmentIdAtom`.
- `apps/web/src/components/sidebar/SidebarSegments.tsx` takes its DOM ids from
  `segmentLabelDomId` and `segmentListDomId`, which the palette's "Go to
  account" scrolls to.
- `apps/web/src/components/settings/{settingsSearch.ts,useAvailableSettingsSearchItems.ts}`:
  the two `connectAccountMenuOnly` rows and `hasConnectAccountMenu`.
- `apps/web/src/cloud/managedAuth.tsx`, `apps/web/src/components/clerk/useConnectSignOut.tsx`,
  and `packages/client-runtime/src/state/connections.ts`
  (`unlistedRelayEnvironmentIdsValueAtom`): resolve as the union.

**Lecturn Apps** (connected apps, the `/embed` view, `@lecturn/embed`; see
`docs/internals/app-trust-boundary.md`). Fork-only paths, which upstream can
never conflict with:
`packages/embed/**`, `examples/embed-host/**`,
`packages/contracts/src/{apps,appsRpc,appsRpcCore,appsHttp,appsBundle,embedBridge}.ts`,
`packages/shared/src/{appLinks,appReferences,appToolPresentation,jsonRpcFrame,lecturnMcpToolName}.ts`,
`packages/client-runtime/src/embed/**`,
`packages/client-runtime/src/state/{apps,appProjects}.ts`,
`apps/server/src/apps/**`, `apps/server/src/mcp/toolkits/{app,apps}/**`,
`apps/server/src/mcpApps/AppMcpAppRoute.ts`,
`apps/server/src/persistence/AppRegistrations.ts`,
`apps/server/src/persistence/Migrations/{079_AppRegistrations,080_ProjectionProjectsAppBinding}.ts`,
`apps/server/src/orchestration-v2/Adapters/{ScriptedAdapterV2,scriptedScript,codexMcpToolResult,connectedAppAdapterHooks}.ts`,
`apps/server/src/provider/Drivers/ScriptedDriver.ts`,
`apps/web/src/embed/**`, `apps/web/src/components/{apps,embed}/**`,
`apps/web/src/components/AppShell.tsx`, `apps/web/src/components/RootDocumentSync.tsx`,
`apps/web/src/components/settings/ConnectedAppsSettings*`,
`apps/web/src/components/sidebar/{SidebarScopeRow*,SidebarHeaderIconButton,JumpHintBadge}.tsx`,
`apps/web/src/components/chat/{composerApprovalState,dockedDrawerFollow}.ts`,
`apps/web/src/routes/{embed.*,_chat.apps.$appId,settings.apps}.tsx`,
`apps/web/src/{state/apps,lib/openAppUrl}.ts`, `apps/desktop/src/ipc/methods/apps.ts`,
`apps/mobile/src/features/apps/**`, `apps/mobile/src/state/apps.ts`,
`scripts/lib/lecturn-pack.ts`,
`scripts/{check-embed-chunks,smoke-pack-install,smoke-pack-probe}.ts`,
`packages/tsconfig.embed-dts.json`, `docs/internals/app-trust-boundary.md`,
`docs/user/connected-apps.md`, and their tests.

`apps/web/src/routes/__root.tsx` is the one structural move: the root's
authenticated body (sidebar layout, command palette, coordinators, dialogs,
toasts) now lives in `components/AppShell.tsx`, loaded lazily so `/embed`
never downloads it. An upstream change to that body, such as a new
coordinator, goes into `AppShell.tsx`; take upstream's `__root.tsx` and keep
the lazy `AppShell` import with its `void loadAppShell()` preload in
`beforeLoad`, the `/embed` bypass beside `/account/billing` in `beforeLoad`,
and `isEmbedLocation({ pathname })` in `RootRouteView`'s standalone check.
`scripts/check-embed-chunks.ts` fails if the sidebar reaches the embed chunk;
CI's build job runs it after the desktop build, so keep that step in `ci.yml`.

Call sites in upstream hot files, which must survive a merge. Each is one
line or one spread unless noted:

- `packages/contracts/src/rpc.ts`: `...APPS_WS_METHODS` in `WS_METHODS` and
  `...AppsRpcs` in `WsRpcGroup`, plus the import.
- `packages/contracts/src/clientRpcPermissions.ts`: the four `apps*`
  `AuthAccessWriteScope` entries (decide pairing, revoke, set ceiling, delete).
- `packages/contracts/src/orchestrationV2.ts`: `...ConnectedAppThreadFields`
  in `OrchestrationV2AppThread`, `OrchestrationV2ThreadShell` and the
  `thread.create` command; `connectedAppTool` on
  `OrchestrationV2RuntimeRequest`; the three internal commands
  `thread.app-data.set`, `thread.continued-in.set` and
  `runtime-request.app-expire`. Every field is optional so non-app payloads
  are unchanged; never make one required.
- `packages/shared/src/promptLinks.ts`: the `apps` host in
  `promptLinkAppPath` and the `appLinkFromPath` early return in
  `promptLinkDeepLink`.
- `packages/client-runtime/src/rpc/client.ts`: `appsSubscribeStatus` and
  `appsSubscribeEmbedContext` in `EnvironmentSubscriptionRpcTag`.
- `apps/server/src/server.ts`: `AppsOrchestrationHooks.layer` in
  `layerLecturnOrchestrationHookRegistrations`, `AppsHttp.layer` in
  `layerMakeRoutes`, and `Layer.provide(AppsLayer.layer)` on the routes'
  outer pipe. Never move `AppsLayer` into the `mergeAll`: `Ws` and
  `McpHttpServer` would not see it, and a second instance splits lease and
  process state.
- `apps/server/src/ws.ts`: `AppsRpcHandlers.make(currentSession)` spread
  into the handlers; `AppStreamFilter.filterShellStream(currentSession)` on
  `subscribeShell`; `APPS_WS_METHODS` omitted from `WsCoreRpcGroup`, with
  `WsAppsRpcGroup`, `AppsRpcTag` and `appsHandlers` beside the contextual
  ones; and the per-socket `AppRpcAuthorization.layer(session)`, which wraps
  `RpcAuthorization.layer(session.scopes)`. If upstream reshapes that merge,
  keep the wrapper: without it app sessions get plain scope checks only.
- `apps/server/src/orchestration-v2/runtimeLayer.ts`: the
  `Layer.provideMerge(Layer.merge(AppRuntimeState.layer, AppToolApprovalRegistry.layer))`
  after the hook registry.
- `apps/server/src/orchestration-v2/RuntimeRequestService.ts`: the early
  return that answers a `connectedAppTool` or claimed request to the
  approval registry before any adapter call.
- `apps/server/src/orchestration-v2/Orchestrator.ts`: two
  imports; the three internal command types in `commandThreadId`;
  `...threadAppMetadataOf(command)` in thread creation; the two metadata
  cases in the decide, apply and command-type switches
  (`applyThreadAppMetadataCommand`); the `runtime-request.app-expire` case
  calling `expire(...)`.
- `apps/server/src/orchestration-v2/RunExecutionService.ts`:
  `...(yield* appInstructionsTurnInput(input.appThread.projectId))` in the
  turn input.
- `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`, whose logic
  lives in `connectedAppAdapterHooks.ts` and `codexMcpToolResult.ts`: their
  imports and `mcpToolResultOutput`'s; `mcpToolResultOutput(codexMcpToolResult(item))`
  in `codexMcpToolOutput` and `result: codexMcpToolResult(item)` beside a
  captured card; the `appInstructions` field of `buildCodexTurnStartParams`,
  its spread at the turn start, and `withConnectedAppInstructions(...)` around
  the developer instructions; `...codexAppToolApprovals(mcpSession)` in the
  `lecturn` MCP server entry; `makeCodexMcpActivation(mcpSessions, CODEX_PROVIDER)`
  in the session, its `onStartupStatus` as the
  `mcpServer/startupStatus/updated` handler, and `codexMcpActivation.report(...)`
  after `thread/start` and `thread/resume`. These two are not one line:
  `ensureThread` carries the `mcpSession` beside the start response so the
  report gets the built provider thread's id, and `resumeThread` reads
  `appThreadId` and `mcpSession` into locals first. Without the reports an
  app thread never gets its "tools unavailable" notice.
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`: the
  `connectedAppAdapterHooks.ts` import and its `claudeLecturnMcpStartupFailure`
  re-export (tests read it there); `withConnectedAppInstructions(...)` around
  `systemPrompt.append` and around `queryPolicyKey`, so changed app
  instructions open a new process; the `appInstructions` field of
  `makeClaudeQueryOptions` and its spread at the query open;
  `makeClaudeMcpActivation(mcpSessions, CLAUDE_PROVIDER)` in
  `makeClaudeAdapterV2`; `claudeMcpActivation.onMessage(...)` before
  `handleSdkMessage` in the query's message loop; and
  `claudeMcpActivation.report(...)` in `resumeThread` and in `ensureThread`,
  which names its `makeProviderThread` result to report it.
- `apps/server/src/mcp/McpHttpServer.ts`: `interceptAppTools(invocation, httpEffect)`
  in `makeMcpAuthMiddleware` and `toolkitRegistration(AppsToolkit, AppsHandlers.layer)`.
- `apps/server/src/auth/EnvironmentAuth.ts`: `rejectAppAudience` with the
  `path` argument of `authenticateToken` and on the ticket path;
  `embedBearerBesideCookie` before the cookie-first credential path;
  `annotateAuthenticated` on the HTTP and socket paths; the app-subject
  filter in `listSessions`. `persistence/AuthSessions.ts` keeps the
  `subject NOT LIKE 'app:%'` and `'embed:%'` lines in revoke-all-except.
- `apps/server/src/cli/config.ts`: the bootstrap envelope decodes
  `ServerBootstrapEnvelope` and goes through `splitServerBootstrap`;
  `appSidecar` is spread into the resolved config.
- `apps/server/src/http.ts`: the `frameAncestors` parameter of
  `handleStaticAndDevRequest`, the
  `...(isHtml ? yield* frameAncestors(url.value.pathname) : {})` header line,
  and `FrameAncestors.make` in `layerStaticAndDevRoute`. Never add the policy
  to asset or attachment routes.
- `apps/server/src/persistence/Migrations.ts`: `selfRepairingMigrations`
  (ids 79 and 80) in `migrationEntries`; see the migration rule below.
- `apps/web/src/main.tsx`, `apps/web/src/lib/runtime.ts`,
  `apps/web/src/environments/primary/httpLayer.ts`,
  `apps/web/src/connection/platform.ts`: the `isEmbedLocation()` branches
  (no managed auth shell, cookie-free HTTP client, embed primary auth and
  wakeups) and the `embedPersistence` import first in `main.tsx`. Losing any
  one lets the embed authenticate with the user's cookie.
- `apps/web/src/components/ChatView.tsx`: `useEmbedPresentation()` and
  `useEmbedAwareNavigate()` instead of `useNavigate()`, also in the `chat/use*`
  hooks that navigate (`useComposerSend`, `useProposedPlanSend`,
  `useComposerSelection`, `useThreadLifecycle`, `useMultipleModelSend`,
  `usePullRequestDraftThread`, `useSystemComposerBanners`); the
  `embedPresentation === null` guards on the right panel, preview mini
  player, open-in picker, header, git controls, thread details panel and
  terminals; `useAppClosedBanner` joined into the banner items;
  `AppThreadImportSessionLink` under the composer. `useFollowEndWhenDrawerDocks`
  is in `chat/useTimelineFollow.ts`.
- `apps/web/src/components/chat/ChatComposer.tsx`: `insertMention` and
  `setDraft` on `ChatComposerHandle`; `<AppRefChipStrip>` above the prompt
  editor; `readAppRefSend` before submit, passed to `onSend` as its last
  argument (`useComposerSend` folds it into the text after every wait and calls
  `clearSentAppRefChips` beside each `clearComposerDraftContent` of a send);
  `approvalSendBlockReason`, `approvalReplacesComposer` and the
  `appApprovalTestId` attributes on the approval banner;
  `useComposerPhoneViewport()` for `isMobileViewport`; the footer wrapped in
  `<EmbedComposerFooter>` with `embedFooterStacked` beside `isComposerResting`.
  `embedFooterStacked` is also read by `chat/ComposerControlsBar.tsx`.
- `apps/web/src/components/chat/MessagesTimeline.tsx`: `<AppThreadTitle>` at
  the top of the conversation. Moved rows: `<EmbedUserAvatar />` in
  `chat/TimelineUserMessageRow.tsx`, `timelineMinimapShown(items.length, embedded)`
  in `chat/TimelineMinimap.tsx`, and the `appToolRowOutcome` selector choosing
  `AppToolWorkRow` over `WorkLogRow` in `chat/TimelineWorkEntryRow.tsx`.
- `apps/web/src/components/Sidebar.tsx`: the apps imports;
  `appProjectKeys` from `useListedProjects()` and through
  `partitionForkSidebarThreads` (`partitionThreadsByProjectKeys`, which
  keeps app threads out of the list and in `appSearchThreads`);
  `<AppThreadBadge>` in the search rows of `sidebar/SidebarThreadRow.tsx`;
  `sidebarMode` with its early returns in
  keyboard navigation and new thread; the `modeSwitch`, `showScopeRow`,
  `SidebarScopeTrigger`, `onScopeAdd` and `newThreadDisabled` props of
  `SidebarThreadHeader`; `<AppsSidebar />` swapped for the project list in
  Apps mode. `SidebarThreadHeader.tsx` is the fork's rewrite of upstream's
  header (search row, mode switch slot, labelled scope row); take upstream's
  search behavior into it rather than taking upstream's file.
  `AppSidebarLayout.tsx` handles the `sidebar.toggleApps` shortcut and
  shows `<StandaloneAppsSidebar />` instead of the legacy sidebar in Apps
  mode; `LegacySidebar.tsx` has `<AppsModeSwitch />` in its fixed header.
- `apps/web/src/components/CommandPalette.tsx`: the `useAppsPaletteItems`
  call, `actionItems.push(...appsPalette.actions)`, and the `open-app` intent
  and view. `<AppThreadBadge>` on thread items is in `CommandPaletteThreadItems.tsx`.
- `apps/mobile/src/Stack.tsx`: the `AppThreads` screen and the
  `APP_THREAD_LINKING_PATH` alias on the thread screen's linking.

**Lecturn behavior upstream removed.** Keep these when an upstream change
drops them; line-level fork-delta reviews miss them because the removal comes
from upstream's side.

- **No project in the draft project picker.** Upstream's searchable draft
  picker (#17664) removed the "No project" option. Lecturn keeps it as the
  first, searchable item in `apps/web/src/components/chat/DraftHeroHeadline.tsx`
  whenever the machine has a scratch workspace, so a draft can still start
  without a project (as described in `docs/user/thread-sidebar.md`). Kept on
  purpose in upstream sync PR #148.
- **Account-grouped environment filter on phone Home.** Upstream's workspace
  Home (`WorkspaceRootScreen`, Threads | Pull requests tabs) hides
  `HomeHeader` on phones (`usesWorkspaceToolbar`), so the fork's header menu
  (`buildHomeListFilterMenu`) no longer shows there. Lecturn keeps the account
  grouping in upstream's `ThreadListFilters`
  (`apps/mobile/src/features/home/ThreadListFilters.tsx`): its environment pill
  uses `buildEnvironmentFilterActions` (`home-list-filter-menu.ts`), which
  reuses `groupAccountFilterEnvironments` for per-account submenus with "Sign
  in again"/attention labels. With one account the list stays flat, as
  upstream ships it.
- **Mobile Markdown is Enriched only (upstream #16979, sync PR for
  6bbb72c6).** The fork's native renderer `apps/mobile/modules/lecturn-markdown-text`
  is retired with upstream's. Markdown renders through
  `apps/mobile/src/native/EnrichedMarkdownText.tsx`; icons live in
  `apps/mobile/assets/{file-icons,link-icons}` and helpers in
  `apps/mobile/src/lib`. Upstream's `t3-source-text` module is
  `apps/mobile/modules/lecturn-source-text` (`@lecturn/mobile-source-text`,
  `LecturnSourceText*` native names); the composer chip is
  `LecturnContextChip`. Deliberate differences from upstream: the strong
  style uses `enrichedStrongFontWeight` (Lecturn iOS uses the System family
  for every weight, so upstream's `"normal"` would unbold `**strong**`);
  `apps/mobile/assets/file-icons/pierre_claude.png` is fork artwork, keep ours
  on relocation; the old renderer's tap-the-inline-icon link patch and the
  medium weight of file-preview links and sent-message context chips are
  retired (Enriched owns link hit-testing and has no link weight). The composer clipboard identifiers
  `app.t3.context-fragment`, `data-t3-context-fragment` and `t3-context:` are
  shared wire formats with contracts and the composer editor; keep them.
  Vendored third-party tarballs keep upstream file names (`*-t3.N.tgz`).
- **Mobile `RequestActionButton` (upstream deleted it in the shared-controls
  series, sync to be6dd8b7).** `apps/mobile/src/features/threads/RequestActionButton.tsx`
  stays fork-owned for the fork-only `squires/*` cards and
  `apps/AppPairingRow`. Upstream-owned files use `ui/Button`. Delete it only
  after those callers move to `ui/Button`.
- **Fork pieces next to upstream reverts (sync to 758d773f).** Upstream's
  reverts remove only upstream code:
  - #22242: the web command palette keeps the "No project" entry and the
    import-session/folder views, and Apps mode keeps its Cmd+N new-thread
    target.
  - #21950 (server-update chip): `BranchToolbar` keeps the `isStaveProject`
    strip rule.
  - #8034 (`MessagesTimeline` overlay wrapper): the fork reveal, notes and
    `AppThreadTitleBeside` stay.
  - #22222 (takeover revert) removes AppImage stale-mount stripping.
    `ShellEnvironment` keeps the fork's darwin 15 s timeout and macOS fallback
    locale.
  - #22253 (runtime prune): `lecturn update` keeps the
    `RuntimeReleaseArchivesPublished` gate and prunes old runtimes.

**Upstream changes taken in a Lecturn shape (sync to upstream 791feeb0).**

- **Mobile shared controls.** Upstream's shared `List*` rows, `Menu`, dialog
  and sheet APIs are adopted. The `Settings*` row components wrap them: Android
  uses upstream's Material rows; iOS keeps the glass icon disc (now in
  `ListRowLayout`), the `ArcaneControlHighlight` press, `GlassCard` sections and
  glass-accent choice rows. The iOS `SegmentedControl` keeps the fork's glass
  pill (Android uses upstream's native control). The default `lecturn` theme
  keeps its hand-tuned surfaces; built-in themes take upstream's grouped-card
  and prominent-action tuning under the `lecturn-chat` id.
- **Native controls.** Upstream additions to `t3-native-controls` live in
  `apps/mobile/modules/lecturn-native-controls` as
  `LecturnWorkspaceNavigation*`, `LecturnMenuDismissTouchGate*` and
  `lecturn_*` drawables; `t3-review-diff` changes go to `lecturn-review-diff`.
- **GitHub on GraphQL.** The fork's revision-pinned REST merge and
  agent-credit removal run on upstream's `GitHubRest` and generated GraphQL
  client. Merge acceptance evidence uses the fork-owned
  `packages/source-control-github/src/server/acceptanceEvidence.graphql`
  (regenerate with graphqlgen).
- **Migrations.** Upstream migration 62 (`ThreadFailureLookupIndex`) runs as
  fork id 77 and skips when the index already exists. `FIRST_V2_MIGRATION_ID`
  stays 70.
- **CloudLink.** The fork's all-or-nothing relay config install stays; upstream's
  revoked-link handling and write order are ported into it, and a part-way
  failure restores the previous link.
- **Connections settings.** Upstream's revoked and out-of-sync copy lives in the
  always-shown Lecturn Connect row; there is no separate web-only revoked row.
- **Waiting status (#19617).** The dot-dashed waiting icon is taken on web
  sidebar rows and mobile thread lists. The web sidebar row keeps the fork's
  shape with no working or waiting duration timer (removed when rows gained PR
  and agent activity), so upstream's waiting `WorkingDuration` is not ported.
- **Links.** Prompt links use the `lecturn` schemes and
  `lecturn.cloudgatherer.net`; the app-link check excludes `lecturn-thread:`.
  HTML render bridge messages use `lecturn/notifications/*`. The hosted
  "Get Lecturn" link points at `Nurozen/lecturn` releases. Upstream's Android
  button in the nightly mobile beta row (APK release QR) is not taken: the fork
  publishes no `android-nightly` release yet (`mobile-android-apk.yml` is
  inactive without Play credentials), so the row stays iOS-only until it does.
- **Provider details.** Codex background text generation skips upstream's
  `codex mcp list` probe because the fork's isolation already disables every
  MCP server. Fork turn-hold results pass through upstream's turn-start
  wrapper unchanged.
- **Contributor policy.** `CONTRIBUTING.md` rules are the Lecturn maintainer's
  call. Upstream's rule to close PRs written by named models (#19286) is not
  taken; adopt it only on an explicit maintainer decision.
- **Workflows.** `release-desktop.yml` and `cursor-hygiene-webhook.yml` stay
  deleted on the fork; upstream fixes to them (for example the Windows ARM
  PowerShell pin, #18573) are not ported while fork Windows arm64 builds are
  off.

**Upstream changes taken in a Lecturn shape (sync to upstream ba358222).**

- **Mobile design system.** Upstream's `ui/` component layout (#20043), app
  bar/toolbar/FAB APIs, text-role tokens and `Dialog.alert` presenter are
  adopted; fork-only screens use `Dialog.alert` too. `GlassSurface` keeps the
  fork's radius 28 continuous curve and glass palette (not `MOBILE_SHAPE.glass`
  32). In `components/ui`, `X.tsx` is the iOS file and `X.android.tsx` the
  Android override (sync to 33db45ef), so the fork glass pill lives in
  `ui/SegmentedControl.tsx`. Upstream's native iOS
  view is `LecturnSegmentedControlView`, registered in
  `lecturn-native-controls` but unused by JS. Upstream `font-t3-*` utility
  classes map to `font-lecturn-*`.
- **Expo patches.** The fork's `expo-modules-core` (permission registry lock)
  and `expo-notifications` (pending-response delivery) patches move to the
  versions upstream's Expo resolves (58.0.30 / 58.1.8 at the 5c97adaf sync),
  pinned by overrides. On each Expo bump, diff the patched files across
  versions and drop a patch only when upstream ships the fix.
  `expo-widgets@58.0.27` is upstream's patch plus the fork's Live Activity
  `accountId`/`getAccountId` hunks (ended-activity dismissal is upstream's own
  hunk now); rebase those hunks onto upstream's next patch. The `@expo/ui`,
  `@expo/fingerprint` and `@expo/metro-config` patches and pins are gone since
  expo 58.0.23. A patched package without an exact pin fails Release Smoke's
  fresh resolution with `ERR_PNPM_UNUSED_PATCH`.
  `expo-modules-core` and `expo-camera` must stay in `buildFromSource` in
  `apps/mobile/package.json` (D108). Without core, iOS links Expo's prebuilt
  binary and the permission lock never ships, while the test that compiles the
  patched source still passes. Without camera, the prebuilt barcode framework
  still loads `ExpoModulesCore.framework`, which a source-built core leaves out
  of the app, so the app stops at launch. Expo's resolver does not catch this:
  on each Expo bump, check that no framework in the built `.app` loads a missing one.
- **`@react-navigation/core` override.** Keep the `pnpm-workspace.yaml` pin at
  or above the core range that `@react-navigation/native` requires (7.5.1
  needs `^7.24.0`; upstream #20131). An older pinned core makes every native
  stack throw "undefined is not a function" in `NativeStackNavigator` at
  launch, which shows up only at runtime (tsc and the bundle are clean).
- **`node-pty` exact pin.** `apps/server/package.json` pins `node-pty` to
  `1.2.0-beta.15` (upstream uses `^1.2.0-beta.15`). Release Smoke regenerates
  the lockfile from the registry, so a newer beta that has passed pnpm's
  minimum release age would leave `patches/node-pty@1.2.0-beta.15.patch`
  unused and fail with `ERR_PNPM_UNUSED_PATCH`. Move the pin and the patch
  together.
- **Mobile release versions.** EAS keeps one production profile and the
  literal `version` in `app.config.ts` (read by `fingerprint.config.js`);
  upstream's TestFlight/store version split (#20060) and its
  `T3CODE_MOBILE_VERSION` env are not taken. Upstream's v2 preview channel
  removal (#20084) has nothing to remove on the fork.
- **Android APK release.** `mirror-play-apk.cjs` and `mobile-android-apk.yml`
  follow upstream's beta model with Lecturn names and stay inactive without
  the Play secret; `release.yml` attaches no APKs. `NightlyMobileBeta.tsx` stays
  (upstream deleted it in #20092) with the Android row off, as before.
- **CI.** Upstream's change-based job skipping, caches and typecheck inside
  Build are taken. The fork keeps its runners, 3 server shards, a 15-minute
  typecheck wait in Build, `Check` without the macOS native lint, and a
  fork-only `Mobile Native Changes` job (a required status check on `main`)
  that reports `changes.outputs.mobile_native`, gates the macOS lint and is in
  `Check`'s needs.
- **Versions and doctor.** Upstream's v0.1.0 release prep is not taken (fork
  stays on its own versions). `t3 doctor` is `lecturn doctor`; the CLI path
  env is `LECTURN_CLI_PATH`.
- **History compaction.** Upstream now runs `compactEventStore` in production
  (#19435: one minute after start, then every 6 hours). The fork keeps
  `thread.imported`, `thread.archived` and `thread.unarchived` out of
  `SUPERSEDABLE_THREAD_EVENT_TYPES`, for upstream's own `thread.deleted`
  reason. Decision ingestion replays them by type from a durable cursor
  (`DecisionSourceEvents.ts`), and the `thread.import` hook reads
  `importedFrom` from the stored event. `DecisionIngestion.drainThrough` also
  treats an empty range below the high-water as compacted rather than a gap.
  Keep both when upstream changes the supersedable set.
- **Codex replay fixtures.** New Codex replay transcripts are re-recorded with
  the fork's `lecturn_desktop` client name, originator and user agent, as the
  replay matches on them.

**Upstream changes taken in a Lecturn shape (sync to upstream 86534db4, comment prune #19559).**

- **Comment policy.** Upstream pruned narration/history comments repo-wide and added the
  `no-low-value-comments` rule; the fork registers it as `lecturn/no-low-value-comments`
  (error) and AGENTS.md names it. Fork-only comments follow the same rule (dividers and
  name-restating comments get removed or rewritten as "why" comments).
- When upstream deletes a comment whose fork copy has Lecturn-renamed lines, delete the
  whole fork block; never leave the renamed middle lines or strip a fork comment's
  delimiters. A fork-only sentence in that block survives as a standalone "why" comment.
  Rewritten upstream comments use Lecturn names (`lecturn` CLI,
  `lecturn acp-mcp-bridge`, Lecturn home, Lecturn window, `@lecturn/*`, `lecturn.json`).
- `apps/server/src/cli/invocation.ts`: the fork keeps its stubbed
  `resolveServerInstallation` (no npm/runner detection) and plain `lecturn` command text.
- `apps/server/src/project/AgentSessionScanner.ts`: the fork's commondir-based gitInfo
  comment stays instead of upstream's worktrees/modules wording.
- Upstream left comments mid-sentence. The fork drops the dangling words so the comment
  ends at the last full sentence (`oxlint-plugin-lecturn/test/utils.ts`,
  `infra/relay/src/environments/ManagedEndpointReaper.ts`) or finishes the sentence from
  its pre-prune text (`apps/server/src/cloud/ManagedEndpointRuntime.ts`: "...says nothing
  about the tunnel."). The `packages/provider-opencode/src/server/v2/adapter.ts`
  session-fork comment the fork once finished was deleted whole when upstream dropped it
  in #21514.

**Upstream changes taken in a Lecturn shape (sync to upstream 68d5b7ac, comment halving #21514/#24675).**

- **Four-line cap.** `lecturn/no-low-value-comments` now also fails comment blocks over four
  lines (license headers exempt), bare `#123` issue/PR refs (`owner/repo#123` and URLs are
  fine) and `@public` boilerplate. Fork comments follow it: keep the constraint (security
  gates, Squire/Stave/Decision Ingestion/Lecturn Apps ownership, wire-compat notes), drop the
  background. Do not split a block to dodge the cap.
- Fork `@module X` tags and "Name - ..." header lines were dropped where a module header had
  to fit the cap; upstream carries almost none. Long fork design-spec headers (Squire
  companion rig/emblem/fx, embed-host e2e scenario steps) were compressed to four lines; if
  that spec text is wanted, it belongs in `docs/internals/`, not code.
- `apps/server/src/stave/StaveError.ts`: the host error-code table comment is gone; the
  codes live in `STAVE_HOST_ERROR_CODES` in contracts.
- Mechanical resolution: translate base and theirs T3->Lecturn before diff3 so fork-renamed
  comment lines match upstream deletions, then prove JS/TS files comment-only with a
  code-token compare (parse diagnostics catch a stray ` * ...` line left outside a comment).
  A fork-deleted file (DU) may have been deleted in an earlier sync merge: check
  `git cat-file -e HEAD:<path>` rather than `git log --diff-filter=D`.

**Upstream changes taken in a Lecturn shape (sync to upstream 16918b57).**

- **React Compiler.** Every file under `apps/web/src` compiles
  (`reactCompilerCoverage.test.ts` fails on any skip). Fork code follows
  `lecturn/no-manual-memo` (no `useMemo`/`useCallback`/`"use memo"`), uses
  `useStableCallback` for handlers leaving large components, and
  `attempt()...catch().finally()` instead of `try/finally`. Infer mode skips a
  `use*` function that calls no hooks, and `lecturn/no-hookless-use-function`
  (#21260) rejects one, so such helpers are plain functions
  (`phoneAuthViewportRef`, mobile `sessionRelayTokenReader`).
- **Browser tests.** Fork React tests live in the vitest `browser` project
  (`*.browser.test.tsx`); `react-test-renderer` and jsdom React tests are gone.
  Mock modules partially with `vi.mock(import(...), original)` and never
  partially mock `lib/utils` or `ui/*` (an import cycle hangs the page).
- **ChatView revert.** The fork's inline revert dialog with its untracked-file
  deletion preview stays; upstream's `RevertConfirmHost` is not taken.
- **Sidebar drag.** Fork partition and drag stay in `sidebar/SidebarDragScope`;
  upstream's `useSidebarThreads` and optimistic drop are not taken.
- **ChatComposer.** The imported-thread provider lock
  (`unsentImportInstanceId`, `requireExactInstance`) lives inside upstream's
  `useComposerProviderModel`.
- **MessagesTimeline.** `CollapsibleUserMessageBody` stays controlled by its
  parent so citations can expand it.
- **MessagesTimeline empty placeholder.** The `hideEmptyPlaceholder`
  `[data-timeline-loading]` div stays transparent (no upstream `bg-background`,
  #11169). ChatView's `.lecturn-chat-surface` root paints the opaque fill and the
  night sky, so new-thread drafts keep the art (test: "chat surface background").
- **ConnectOnboardingDialog.** The multi-account request queue stays in effects
  (time-stamped); the rest is render-phase like upstream.
- **Mobile app store row (#20422).** Not taken until Lecturn store links exist.
- **Migrations.** Upstream migration 63 (`DropUnusedV1Projections`) runs as
  fork id 78.
- **Legacy database copy.** Upstream's "before 0.1.0" wording is "V1
  database"/"Lecturn V1" (fork versions are 0.0.x).
- **bye npm (#20148).** At 16918b57 upstream publishes only a small npm
  launcher that downloads the release archive (no platform packages). The fork
  keeps publishing the single `lecturn` npm package through `cli.ts`
  `publishNodePackage`; the launcher is not taken.
- **Default pairing scopes (#20432).** `AuthStandardClientScopes` now include
  `access:write` and `relay:write`, so fork features gated on them (Contextual
  evidence/export/forget, funding endpoints, the Android broker) are available
  to every default pairing. Taken deliberately, for upstream's reason: terminal
  and orchestration operate already reach that authority.
- **Worktree folders (#20449).** A missing thread worktree is re-created only
  inside managed worktree folders, so Stave-made worktrees outside them are
  not re-created. File writes are limited to known workspaces
  (`KnownWorkspaces`); a Stave worktree counts when git lists it as a worktree
  of the thread's project, through the fork's Stave-aware `layerGitVcsDriver`
  (`server.ts`).
- **Fold posture.** Upstream's Android fold posture module lives in
  `lecturn-native-controls` as `LecturnFoldPosture*`.
- **Identity.** The Connect route kind is `"lecturn-connect"`, webhook
  redaction covers `x-lecturn-relay-*`, and the desktop CLI launcher env is
  `LECTURN_DESKTOP_CLI_LAUNCHER`.

**Upstream changes taken in a Lecturn shape (sync to upstream cd8c2c59).**

- **Mobile React Compiler (#20967 series).** Metro compiles every mobile file;
  `reactCompilerCoverage.test.ts` `KNOWN_BAILOUTS` only shrinks and uses fork
  paths (`LecturnComposerEditor.{ios,native}.tsx`). Mobile runs
  `lecturn/no-manual-memo` with `allowMemoHooks`. Fork mobile files follow the
  upstream conversions. `NewTaskDraftScreen` calls flow actions through
  `useEffectEvent` so effects never re-run on closure identity. The Home
  group-display handler reads a handler-written ref plus registry prefs
  (LegendList keeps stale row closures); no render-time ref writes.
  A `useEffectEvent` result never reaches a dependency (a `useFocusEffect`
  callback, a memoized gesture or value): React returns a new function every
  render. `AdaptiveWorkspaceLayout` takes upstream's `useFocusEffect` inspector
  registration (#25817) with its memoized pane derivations; the fork's compiled
  loop tests in `AdaptiveWorkspaceLayout.test.tsx` guard the "Maximum update
  depth" regression. Queue reordering follows upstream #25846 (removed for the
  Send now row, web and mobile); the fork's only delta was a compiler fix.
- **Mobile Git sheets.** Fork sections (Space repositories, Selected
  repository, project PRs with Watch, read-only) use upstream
  `ListSection`/`ListRow`; `SheetListRow`/`MetaCard`/`SheetGroupCard` are retired.
- **Mobile fonts.** Upstream removed `useFontFamily`; `lib/fontFamilies`
  `FONT_FAMILIES` keeps the fork's iOS "System" rule.
- **Live Activity tokens (#21134).** Locks and listeners live in the fork's
  per-account registration factory; an identity change removes listeners and
  clears locks.
- **Migrations.** Upstream migration 64 (`CanonicalizeThreadPullRequestLinks`)
  runs as fork id 81, after Lecturn Apps 79 (`AppRegistrations`) and 80
  (`ProjectionProjectsAppBinding`). It is idempotent, so a database that ran it
  under upstream's id, or as 79 on the unreleased integration build, is safe.
  Both of its passes write migrated links' `linkedAt` as `1970-01-01` (unknown
  date), not the thread's `updated_at`, so the #18232 settlement filter keeps
  links whose PR merged before the thread's last edit.
- **Telemetry.** The build channel env is `LECTURN_TELEMETRY_CHANNEL`
  (`__LECTURN_TELEMETRY_CHANNEL__`), set by fork workflows on server-bundle
  builds. Upstream's `ingest.t3.codes` endpoint is not taken; the fork posts to
  its PostHog host. MCP tool analytics (#15913) match `lecturn_` tool names in
  `McpHttpServer` and `ProviderDimensions`; rename them together with the tools.
  The delegated-task analytics dedupe set keeps only the newest 1,000 task ids.
- **pnpm-global updates (#20796).** The `pnpm --version` probe that decides
  `--allow-build` resolves pnpm from the server environment, the same pnpm the
  update runner runs, not the provider instance's environment.
- **Workflows.** Upstream repository guards on deploy/release/EAS/AUR/APK
  workflows are `github.repository == 'Nurozen/lecturn'`.
- **Desktop update repository (#21210).** Web build env
  `LECTURN_DESKTOP_UPDATE_REPOSITORY` (fallback `GITHUB_REPOSITORY`), default
  `Nurozen/lecturn`.
- **Connect session pending (#11013).** With or without an owning account the
  fork reports pending only when the platform says `accountsSynced=false`;
  otherwise "Sign in to Lecturn Connect". Mobile reports no sync state, so an
  expired mobile account gets the sign-in failure instead of retrying forever.
- **Orchestration instructions (#18415).** `LECTURN_ORCHESTRATION_SECTIONS`
  mirrors upstream's sections (each under 4000 bytes); Codex developer
  instructions use `lecturn_orchestration_NN` keys.
- **OpenCode abort timeout.** Text-generation abort stays 5 s (upstream 10 s) so
  a hung abort releases the shared summary queue sooner.
- **Claude probe recovery (#21042).** Lives in fork-owned
  `provider/Drivers/ClaudeCapabilitiesCache.ts`; the fork Claude driver drops
  that cache through `refreshModels`, not `invalidateCaches`.
- **Git status (#20175).** A rename's source path carries the fork's
  staged/unstaged/conflicted flags, mirroring the rename's index side.
- **Storage cleanup (#17911).** `storageCleanupNotRepository` also accepts Git
  2.56's "gitfile does not point to a valid repository" wording; upstream
  matches only "not a git repository", which fails on current CI runners.
- **Sidebar.** The subagent parent highlight (#15163) lives in the fork Sidebar
  body (`routeRowThreadKey`). Working-row context drag into chat (#19697) and
  the shared working timer (#21195, with its `useNowSecond` hook) are not taken
  while the fork drag/row shape stays. The pinned-marker fix (#11122) reserves
  no hover-action width at rest, because fork card rows put the title on that
  line; on pinned or Woke rows the actions open left of the markers
  (`sidebar/SidebarRowStatusLine.tsx`).
- **PR route repository match.** `/pull-requests` uses upstream
  `findProjectForRepository` (scoped project, else first match; #10987 Azure)
  and falls back to the fork's Stave-checkout match. The fork's "ambiguous
  identities -> no project" rule is retired.
- **ChatView title seed.** Upstream `deriveThreadTitleSeed` (#19822;
  attachments carry `type`) feeds the fork's `resolveTurnTitleSeed`.
- **MessagesTimeline.** `TimelineRowCtx` is per row (#21123); the fork reveal and
  notes viewport wraps upstream's composer-fade div and minimap. Browser tests
  wait for `[data-timeline-ready]` before focusing or finding rows.
  `useAssistantCitationTarget` keeps the fork's readiness switch (user and
  assistant citations); upstream's `getTurnFoldRunId` (#18423) feeds its
  expand-turn case.
- **DraftHeroHeadline.** Upstream drops the h1 aria-label (#17877); the fork
  keeps `font-display` and the "No project" row.
- **Identity.** PR detail snapshot key `lecturn.pullRequests.recentDetails`;
  preview partitions in tests `persist:lecturn-preview-*`; the mobile render
  counter env is `EXPO_PUBLIC_LECTURN_RENDER_COUNTER`; Linux theme icons install
  once (the fork app id is lowercase).
- **Fixtures.** `GitManager.test.ts` keeps the inherited
  `pingdotgg/codething-mvp` fixture inside existing fork tests; wholly new
  upstream tests use `nurozen/codething-mvp`.
- **Lockfile.** Regenerate from the fork lock as seed; a union seed triggers
  broad re-resolution.
- **Lecturn Apps (#159) on these changes.**
  - MCP App full screen (#18548): app-thread cards and the embed render through
    the one `McpAppFrame` gate; the embed host is inline-only. Mobile MCP App
    hosts stay `ThreadFeed` and `McpAppFullscreenScreen`.
  - Apps mode takes the subagent parent highlight (#15163) through
    `appsSidebarActiveThreadKey`; Apps shortcuts start from that row.
  - App-thread notifications use upstream's hashed `threadNotificationTag`
    (#12289).
  - Android navigation (#20813 brought the rail back): the bottom bar and the
    split-view rail switch Chats/Apps/Pulls/Settings (the rail labels Pulls
    "Pull requests"); `LecturnWorkspaceNavigationModule.kt` keeps the fork Apps
    tab. The rail replaced the fork's split-view "Show <tab>" buttons, "More
    actions" menu and `resolveSidebarHeaderButtons`; do not bring them back.
    Tab headers are `AppBar` + `WorkspaceBrandTitle` inside
    `WorkspaceAppBarScope` (sync to upstream 34701646); `AppsToolbar.android`
    follows them, never a hand-drawn row, and the `CompactBrandTitle` wordmark
    stays single-line.
    `ThreadNavigationSidebar` also takes the sidebar half of 325a7e2ae4.
    If upstream changes the Android workspace navigator key or the Settings workspace
    wrapper, keep the fixed `workspace` key and `collapsable={false}` (#200).
  - Mobile Apps code follows the compiler rules: promise `.finally` instead of
    try/finally; LegendList rows built in `renderItem` keep `memo`.
  - `ChatComposer` phone viewport is `useComposerPhoneViewport` (the embed keeps
    the desktop composer), alongside upstream `useSoftwareKeyboardOpen`.
  - Server: `ws.ts` socket auth goes through `AppRpcAuthorization.layer`, whose
    second argument is upstream's `feature.used` callback;
    `exitWithAppSidecarParent(config)` wraps `runServer` and the desktop
    launcher-loss race wraps the result; OpenCode v2 re-adds Lecturn MCP each
    turn (upstream), reports `mcp-activation-failed` only when an add fails
    while Lecturn MCP is not yet up for the session, and appends
    `connectedAppInstructionsSection` (fork).

**Upstream changes taken in a Lecturn shape (sync to upstream be6dd8b7).**

- **Patched mobile dependencies are pinned exactly.** Upstream #22043 patches
  `expo-network@58.0.3` but declares `~58.0.3`. Release smoke resolves a fresh
  lockfile, picks 58.0.4 and fails with an unused patch, so the fork pins
  `"expo-network": "58.0.3"` (like `expo-audio`). Bump the patch with the pin.

- **Effect functions (#21989-#22000).** `lecturn/prefer-effect-fn` is an error
  outside tests, and fork-only files follow it too. Span names are
  `<Service>.<operation>` and reuse the file's existing span prefix, never a
  `t3` name. A trailing `Effect.withSpan` folds into `Effect.fn(name)`. Use
  `Effect.fnUntraced` for per-event, per-row and per-request helpers that run
  inside an owning span, with a short comment saying why. `Effect.fn`
  evaluates parameter defaults at run time, so a default that must be
  captured at call time is passed explicitly. Examples: the mobile
  `remoteRegistration` device-registration generation, and the
  `StaveOperations.createProject` `failure` default, which moves into the pipe
  transform. `AgentAwarenessRelay` keeps the fork `makePublishState` factory.
  `withRelayClientTracing` wraps the `Effect.fn` call, not its body.
- **jsdom pragmas (#21937, `lecturn/no-dom-test-environment`).** Fork React
  tests drop the pragma. Mobile lists them in `apps/mobile/vite.config.ts`
  `reactTests`. Web tests move to `*.browser.test.ts(x)`.
- **Relay alerts (#22067+).** Axiom monitors are opt-in through
  `RELAY_ALERT_NOTIFIER_ID`. Their thresholds were tuned on upstream traffic
  (traffic-dropped <10k/10min, `alertOnNoData`), so recalibrate them for
  Lecturn volume before setting the variable. The dashboard is
  `lecturn-relay-health`. Don't apply `relayPhysicalName` to new resources.
- **APNs routing (#16350).** Routing fields, including the fork `accountId`,
  go under `payload.body` (Expo iOS `content.data`), never at the top level.
  Fork relay `ApnsDeliveries` passes `publishingEnvironmentId: null` where
  upstream passes `replay: true`.
- **Codex MCP config (#15839).** Thread config uses dotted keys
  (`mcp_servers.lecturn`, `mcp_servers.<name>` for Stave memory), so MCP
  servers passed as launch args survive. Squire threads keep the full
  `mcp_servers` table. Upstream's `codex mcp list` stall test runs unchanged,
  because the fork still runs `mcp list` for non-inference text generation.
- **`thread.stop` (#22052)** is a public command. The fork `createdBy` moves
  with it and follows the same provenance rules as `run.interrupt`. The fork
  app commands stay internal.
- **Server identity.** The Git branch config key is
  `branch.<b>.lecturn-merge-base-ref`. The fetch-interval key is
  `lecturn/vcs/VcsAutomaticFetchInterval`. The relay delivery header is
  `x-lecturn-relay-delivery-id`. The boot service uses
  `LECTURN_BOOT_SERVICE_UNIT` and
  `lecturn.service`/`com.cloudgatherer.lecturn.service`. The relay client
  OTLP variables are `LECTURN_RELAY_CLIENT_OTLP_*`. MCP thread tools are
  `lecturn_thread_*` with `lecturn-thread://` links. The Pi prompt section is
  `lecturn_orchestration`, with `mcp__lecturn__` tool names (#18933).
- **acp-replay-agent.** Upstream's batch-checkpoint-then-send replaces the
  fork's per-frame advance. The fork keeps its atomic tmp/rename status write
  and `LECTURN_ACP_REPLAY_*`.
- **`http.ts`.** The static fallback (asar or no handle) also sends
  `frame-ancestors` for HTML, always from `apps/frameAncestors.ts` (D135).
- **Agent awareness.** The fork keeps the Squire exclusion. Settled threads
  follow upstream and hide only completed or failed work that holds no
  background work. Live or waiting work on a settled thread stays visible.
- **Usage limits.** Hub routing (`hubRedeem`) stays fork. Balances follow
  upstream's native-account dedup; a hub balance shows only when it is newer
  than the native credit snapshot.
- **Cursor tests** load `Cursor` through `CursorSdk.load`, because the fork
  has no `./sdk.ts` (`@cursor/sdk` loads lazily).
- **Mobile shared controls (#21914-#21978).**
  - `SheetActionButton` keeps the fork iOS glass pill; only Android uses
    `ui/Button`.
  - `GitCommitSheet` takes upstream's flat layout and keeps the fork's
    `repoKey`, repo-name line and busy rules. Its iOS `GlassCard` sections are
    retired.
  - `ThreadComposer` keeps the fork `COMPOSER_EXPANDED_CHROME` (198) with
    upstream's `collapsedEditorInset`.
  - The ConnectionsNew sign-in row is a `SettingsRow` inside a `GlassCard`,
    not a bare `ListRow`.
  - `protectedData.ts` looks up `LecturnNativeControls`; a `T3NativeControls`
    name never finds the module.
- **Mobile feed cache (#19135).** `deriveThreadFeedPresentation` takes
  `importedFrom` before the cache. Imported threads skip prefix reuse, because
  the import divider's position depends on the whole feed.
- **Web.**
  - `ConnectOnboardingDialog` keeps the fork request queue. Upstream's
    hosted-home skip (#19680) consumes the request without opening the dialog.
  - The hosted `/` empty state is upstream's `HostedEmptyState` with Lecturn
    copy (`npx lecturn connect`/`pair`, `LecturnConnectSteps`).
    `DESKTOP_DOWNLOAD_URL` is the Nurozen/lecturn latest release.
  - The banner z-index (#21441, z-30) lives in fork-only
    `chat/ChatBannerLane.tsx`.
  - `providerInstances` keeps `getProviderInstanceEntry` exported for the fork
    embed.
  - LaTeX (#18735): fork assistant-text selection uses upstream's
    formula-aware range helpers.

**Upstream changes taken in a Lecturn shape (sync to upstream 758d773f).**

- **Relay migrations.** An upstream relay drizzle migration dated before the
  fork's newest relay migration gets a new timestamp after it, and its
  snapshot is rechained onto the fork's latest snapshot.
- **Relay tunnel reuse (#22059).** `reuseReadyTunnel` applies only to direct
  tunnels and still runs `managedAccess.check` and completes the managed
  reservation. Gateway allocations always fully provision.
- **Patched dependencies are pinned exactly** in their `package.json`, now
  including `react-native-gesture-handler`, `react-native-image-viewing`,
  `@react-native-menu/menu` and `expo-notifications`. `expo-modules-core` has
  one override and one combined patch: upstream's Android layout fix plus the
  fork's iOS permission-registry lock.
- **Server migrations.** Upstream 65 runs as fork id 83 (it skips when the
  index exists) and upstream 66 as fork id 84, after Squire 82.
- **Claude.** A custom `ANTHROPIC_BASE_URL` overrides the fork's
  `claude auth status` `loggedIn: false` verdict (#21169). The #15836 TTL
  gating lives in fork `ClaudeCapabilitiesCache.ts`, and an unauthenticated
  status invalidates it. #20413 launch append text is ignored for Squire homes
  and probes.
- **Idle compaction (#21682).** `compactIdleThreads` defaults to `"onReturn"`, the
  resume prompt, and legacy booleans still decode. Background compaction
  (`"beforeCacheExpires"`) stays opt-in, and `idleCompactionWindow` skips Squire threads.
- **Owner analytics (#21506).** `readClientOwnerParams` hashes the primary
  signed-in Connect account. `ws.ts` `readClientOwners` records only
  `isTelemetryIdHash` values. The web device id key is
  `lecturn:analytics-device-id`, and server resource metrics use the
  `lecturn_` prefix.
- **Expo/EAS (#21843).** GraphQL operation names use the Lecturn prefix and
  EAS session names are "Lecturn · ...". Upstream's `t3` package is
  `apps/server`, so CI checks Expo operations with `--filter lecturn`
  (`--filter t3` matches nothing and passes silently).
- **Connect troubleshooting.** `LECTURN_CONNECT_TROUBLESHOOTING_SECTIONS` and
  `lecturnConnectTroubleshootingUrl` point at
  `docs/user/lecturn-connect-troubleshooting.md` on Nurozen/lecturn; anchors
  follow its Lecturn headings.
- **Providers.**
  - Cursor `planRequired` matches the error code, not `instanceof`, because the
    fork loads `@cursor/sdk` lazily.
  - Grok `GROK_DETECTION_TIMEOUT_MS` is version + 2x models probe + ACP init +
    5 s. Recompute it when upstream changes those probe timeouts.
  - ACP permission admission: the fork app-tool and Squire dispositions live
    inside upstream's `followsAgentWorkState` admission; Squires skip the
    "ask" pre-wait.
- **Git.** `GitVcsDriverCore` caches the Stave `GIT_CEILING` env per cwd for
  10 minutes. An uncached ancestor walk before every git command hangs
  upstream's TestClock tests.
- **Squire locked HTML pages** also reject viewport-height units (#22131).
- **Nushell live tests** read `LECTURN_TEST_NU_PATH`.
- **Mobile.**
  - Android navigation (#20813): see Lecturn Apps above.
  - New-task branch checkout (#20825): live `readRefs` decides reuse or
    switch, including for the current branch (no short-circuit). The fork
    keeps `resolveProjectGitCwd` and the rule that Stave never adopts another
    worktree; the `refreshStatus` path is retired.
  - Ended Live Activity dismissal (#21307) runs inside the fork's per-account
    registration factory and clears ended cards for every account.
  - `AgentActivity` keeps the square `LecturnMark` and the gold/phase tints;
    upstream's `widgetURL` link modifiers apply to compact and minimal.
- **Web.**
  - The Edit-from-here dialog stays in `ChatView`, not upstream's
    `ChatOverlayHosts`. Port upstream dialog changes there.
  - Draft hero headings keep `font-display` (fork serif), including
    `DraftHeroProjectHeading`.
  - Fork sidebar rows use `SidebarRowStatusLine` markers and ignore upstream
    status-slot and pin geometry changes (#11122, #22303).
  - `PullRequestDetailPanel` always keeps `host` on the reference but strips
    non-reference fields.
  - #22242 revert: `_chat.tsx` counts grouped snapshots of
    `projectsForProjectsMode(projects)`.
  - `__root.tsx` stays fork. Upstream root coordinators
    (`HostFreezeToastCoordinator`, `AddProjectToMachineDialogHost`) go into
    `AppShell.tsx`.

**Upstream changes taken in a Lecturn shape (sync to upstream c3540a78).**

- **Server migrations.** Upstream 67 (`067_WebhookDedupe.ts`) runs as fork
  id 85, after 84. `WebhookDedupeCompatibility` skips it when
  `scheduled_task_webhook_replay_keys` exists, because upstream's DDL has no
  `IF NOT EXISTS`. The file keeps its upstream name, as 064-066 do.
- **Webhook filters and dedupe (#22194, #22234)** are taken whole into the
  fork webhook automations. The fork keeps the `lecturn/` service keys,
  `x-lecturn-hook-outcome`, CloudLink and `RelayDeliveryProof`. Tool and docs
  copy says "Lecturn Connect".
- **Disposable render lint (#22187).** Upstream's rule runs as
  `lecturn/require-disposable-render`, with upstream's scope:
  `apps/web/**/*.test.{ts,tsx}`, error. Fork-only browser tests use a per-file
  `setup()` that renders through `apps/web/test/render.tsx`
  (`router: false`) and returns an `AsyncDisposable`. Tests start with
  `await using _setup = await setup()`, and `root.render` becomes
  `screen.rerender`. The node-env `apps/web/src/cloud/managedAuth.test.ts`
  turns the rule off with a file-level `oxlint-disable` and a reason, because
  the browser helper cannot load in node. Squire companion tests capture
  console and page errors at module scope, and the file's last test checks
  them.
- **Release CI.** `release-desktop.yml` and `scripts/build-npm-launcher.ts`
  stay deleted. The upstream Windows arm64 cross-build (jsign plus the
  esbuild verify bundle) is not wired into fork `release.yml`. The supporting
  `scripts/lib/windows-jsign.ts`, `windows-tar.ts` and
  `verify-windows-desktop-artifact.ts` stay for when it is. Server tests keep
  3 shards on `ubuntu-24.04` in both `ci.yml` and `release.yml`; upstream's
  8-shard Blacksmith split is not taken. The jsign env var is
  `LECTURN_JSIGN`.
- **Relay alert throttle (#21405).** The throttle bypass uses upstream
  `rowPhasesChanged`. The fork's `newlyTerminalRows` still drives finished
  alerts.
- **Mobile.**
  - `ThreadComposer` keeps the fork model tray under the composer and does not
    render upstream's inline `ComposerModelControl` (#21406, #20812) in the
    row or the card. The one-row-until-wrap layout and the queued-edit
    submission lock (#21390) are taken. The new-task draft screen does use
    `ComposerModelControl`.
  - The settled thread card keeps Unsettle. Upstream's floating lifecycle
    pill shows only the snoozed and woke states, behind
    `allows("thread-actions")`.
  - The new-task repository check (#21404) queries `resolveNewTaskGitCwd`
    (the Stave primary repo), so a Stave space root never reads as non-git.
    `staveForcedEnvMode` outranks the resolved workspace selection.
- **Web.**
  - The `ProjectSettingsPanel` removal dialog uses upstream
    `planProjectRemoval` for the thread and target logic. Its copy stays
    local, because the fork lists Stave worktree deletions where upstream has
    the files-on-disk line.
  - The `ChatOverlayHosts` test covers only `BranchRestoreConfirmHost`. The
    fork has no `RevertConfirmHost`.
  - `MenuPopup` (`ui/menu.tsx`) keeps the fork `surface` prop
    (`panel-glass`) alongside upstream's `width` (#22566 compact approval
    menu).
  - Mermaid via pele (#21472) is taken whole, including its MathML
    allowlist. Upstream deleted `MermaidDiagram.browser.test.tsx`; the fork
    exports `sanitizeDiagramSvg` and `sanitizeMathDiagramSvg` and keeps a
    rewritten test of their MathML and link/script stripping.

**Upstream changes taken in a Lecturn shape (sync to upstream a12d6ed9).**

- **Web splits.** A fork edit in a moved block moves with it. Call sites above are
  updated; the rest:
  - Sidebar rows (#22696, #22729): `sidebar/SidebarThreadRow.tsx` holds the fork
    row props, `SidebarRowStatusLine` and the search row; `SidebarDraftBlock.tsx`
    the draft block. `SidebarListMarkers.tsx` and `SortableThreadRow` are not
    taken; fork markers and sorting stay in `SidebarDragScope.tsx`.
  - #22730: the live shell read sits inside the fork rows. `Sidebar.tsx` reads
    `useQuietThreadShells`. `quietThreadShellsAtom` does not filter, so
    `useSidebarProjectGroups` filters with `isHiddenSquireThread`.
  - CommandPalette: `useSortedProjectGroups` in `CommandPaletteLookups.ts`; the
    archived-Stave filter in `CommandPaletteThreadItems.tsx`.
  - Connections: `settings/SavedEnvironmentRows.tsx` also holds `CloudLinkRow` and
    the Lecturn Connect rows; `AuthorizedClientsSettings.tsx` the client rows.
  - PR page: the route only validates search. Project scoping and the watch
    section are in `pullRequest/PullRequestsPage.tsx`, the row watch button in
    `PullRequestListGroups.tsx`, Stave repository match and expected hosts in
    `usePullRequestListView.ts`, `AccountSurface` in `PullRequestsColumn.tsx` (also in
    `issue/IssuesPage.tsx` and `workflows/WorkflowsPage.tsx`), the lowercase host key
    in `usePullRequestDetail.ts`.
  - ChatView hooks: load balancing in `useDraftEnvironmentRouting`; the send path
    (settled, Stave, `/fork`, app refs, title seed, contextual) in `useComposerSend`;
    the unsent-import guard in `useComposerSelection`; the settled status line in
    `useThreadLifecycle`; revert state and forks in `useTimelineRewind`, with the
    dialog still in `ChatView`.
  - `ChatBannerLane` takes upstream's props; the fork's lane height lives in
    `ChatBannerLaneFrame`.
  - `ComposerAttachButton` is not taken: its input sits in the button and can
    unmount during the file dialog, so the attach input stays hoisted in `ChatComposer`.
  - Upstream moved composer chords inside `useChatShortcuts`, which bypasses the
    Squire allowlist, so `chatViewControls.ts` denies them.
  - #21503 applies to provider approvals only: the footer stays and a send
    declines and redirects. App tool approvals keep the send block;
    `approvalReplacesComposer` now only picks the placeholder.
  - Sends never decline Lecturn Apps tool approvals, on web or mobile. Web blocks the
    send while any shown approval is an app tool, including one queued behind a provider
    card and a preview annotation send, which calls `onSend` past the composer. Mobile
    never had a block, so with one pending a send declines nothing and follows
    `followUpBehavior` as before #21503.
- **Mobile.**
  - Composer chips (#22518): the Android icon object is `LecturnChipIcons`; the iOS
    chip font stays system, in `makeAttachmentString`.
  - `useThreadFeedPresentation` (#22913) carries `importedFrom` and Squire grouping.
    `TurnDiffStat` opens Review, so `ThreadFeed` hides it unless `allows("git")`
    (`turnDiffEnabled`).
  - Thread rows keep the fork's relative time on working rows, not #21394's elapsed
    label; Woke and Waiting take the duration.
- **Server and packages.**
  - `orchestrationInstructions` keeps fork text and `lecturn_*` names, plus upstream's
    sentence about `search` (#22889), because the model list is now capped.
  - `providerMaintenanceRunner` keeps `instanceId` and the capped output in the
    failure log, with upstream's `describeCommand`.
  - `migrate-dev-db` copies settled threads too (upstream); Squire rows stay out.
  - A one-line security fix in a block the fork re-indented can fall out of a merge,
    as the `ws.ts` `isNetworkPath` guard from a12d6ed942 did. Check such fixes on the
    tree, not in the conflict list.
- **Identity sweep.** It must map `t3_` tool names, and the `t3-thread-cli` client
  and `t3` MCP server names. `lecturn thread` (#22732) called `t3_*` tools, and its test stubs the names, so that test cannot catch it. macOS `git grep -E`
  has no `\b`; scan with Python or `rg`.
- **Deps and CI.**
  - Lockfile: seed `:2`, then `pnpm install --lockfile-only --ignore-scripts` with
    pnpm 12. `packages/embed` and `examples/embed-host` Electron pins move with
    `apps/desktop`.
  - `release.yml` stays fork-native Windows: #22584 (Windows on Linux with jsign) is
    not ported, because it never ran with fork secrets and only saves time.
  - `vercel-deployment-output.test.cjs` covers only `web-preview.yml`; the fork's
    `release.yml` has no Vercel step and `web-production.yml` reads no URL back.
- **Test lints (#22560-#22565).** Rules run under `lecturn/`. Fork tests use
  `fakeTimers()`, `vi.waitFor` and project timeouts. Suppressions with a reason remain
  for macrotask boundaries (upstream's wording), env-gated live provider runs, CPU-bound
  rig and bundle tests, and the `squireRig` per-frame budget.
- **McpAppFrame activation.** Vitest 5.0.5's first `vi.mock` probes with
  `page.evaluate`, and Playwright grants about 5 s of real activation. The two
  idle-page tests wait it out with `idlePage()` before they render.

**Upstream changes taken in a Lecturn shape (sync to upstream bb7783e2).**

- **Node and dependencies.**
  - Root `engines.node` stays exact (26.12.1, #23165): `apps/server/vite.config.ts` throws
    on a native build when the host differs, and `setup-ci-deps` keys its cache on it. So
    `release.yml` sets no `VP_NODE_VERSION`; do not reintroduce it. `apps/server` keeps its
    range for the npm CLI.
  - Each entry in `patchedDependencies` has an override at the patched version (#23798,
    #23988), including fork-only patches.
- **Workflows not taken.** `relay-preview.yml` and `relay-preview-cleanup.yml` would run PR
  code on the fork's repo-level Cloudflare, PlanetScale and Axiom secrets, with no protected
  `relay-preview` environment on the fork, and cleanup crons on a Blacksmith runner.
  `stale-needs-more-info.yml` closes public issues, which is not fork policy.
  `mobile-eas-preview-fork.yml` (#27292) runs fork-PR code under `pull_request_target` with an
  Expo token on a Blacksmith runner. Their doc
  paragraphs go too. Check each new upstream workflow against the fork's runners,
  environments, secrets and crons before keeping it.
- **Server migrations.** Upstream 68 (`ShellStopRequestIndex`) runs as fork id 86 and 69
  (`ThreadMessageSearch`) as 87, each with a compatibility wrapper like 83 and 85. Files
  keep upstream's numbers. The wrapper for 87 only prevents a false "search will scan"
  warning, so tests do not pin it.
- **Server.**
  - `ws.ts` keeps `makeWsRpcHandlers` and the five handler groups over upstream's
    `SplitWsRpc`.
  - `ThreadSearch` hides Squire threads in both `eligible` and `titleCandidates`; the
    second is new and leaks through `searchThreads` without the filter.
  - `server.ts` sits at the 20-argument `pipe` ceiling: fold new layers into the fork
    `mergeAll`.
  - `PullRequestService.filterOptions` reads `project.cwd`, not `workspaceRoot`, so a Stave
    space reads its checkouts. `invocation.ts` adds `resolveEntryPath` without the npm
    launcher branch.
  - `appAuthorization.ts` reads payloads through `PayloadByMethod`, one pass over the RPC
    union. Per-method `Rpc.ExtractTag` is quadratic and hit TS2589 at the 327th method.
- **ChatView (#23117, #23124).** `ChatView`'s entries hold no replies, so a fork feature
  that reads reply rows or text moves beside `ThreadTimeline`.
  - Fork points read `forkPointMessagesFromStructure`; on `ChatView`'s entries every Fork
    from here would vanish, with no type error.
  - The Android widget publisher (`useAndroidChatPublisher`) and composer-card row hiding
    live in `ThreadTimeline`; `useAndroidChatCompose` stays in `ChatView`.
  - `CommandPalette` New Squire sets `searchTitle: "Squire"`, because the #24343 scorer
    ignores the leading term.
- **Web, removed upstream.** npm failure detail survives #23233 in the run toast, the pill
  and Settings. Route reveal (#23519) does not widen scope for app threads or
  archived Stave spaces. `useHandleNewThread` keeps `forcedMode` ahead of the offline guard.
- **Mobile.**
  - Apps is a `NAVIGATION_TAB_ORDER` section. Four sections plus Settings fill the native
    slots; a fifth turns on customization and overflow.
  - Fork new-task routes live on the root stack under `new/...`; `replaceNewTaskFlowWithThread`
    replaces the flow with the thread from the Stave, import and session-import screens.
    `AddProjectScreen` opens its draft through upstream `useOpenNewTaskDraft` (#25468).
  - Not taken: `THREAD_SIDEBAR_ROW_LAYOUT` and `ComposerModelControl`. The model tray stays
    under the composer on threads and drafts. The inferred project stays draft-free, Contextual
    moves to the compact row and draft dock, and pending rows keep the glass card.
- **Test fixtures.**
  - Fork refresh jitter is up to 10%, so an upstream `TestClock` interval test advances 1.1
    times the interval (`managedProvider.test.ts`, OpenCode `driver.test.ts`).
  - The identity sweep can break a case-normalized fixture: GitCafe parsing lowercases, so
    those use `nurozen/lecturn`.
- **Lints (#23799, #23983).** Copy placeholders are `-`, as upstream's are. Only the recorded
  Stave stdout in `staveJsonSamples.ts` suppresses `no-em-dash-copy`. The polling burn-down list
  stays closed: fork tests await a `SubscriptionRef`, `EventSink.stream` or `awaitSettled`;
  fake-clock frame steppers and the live-provider s0a2 loop suppress with a reason.
- **Vendored screens.** `t3-fork.json` in the `t3.43` tarball names `juliusmarminge` while
  upstream links PixPMusic; tag `t3-v5.0.0-t3.43` resolves to the same object on both.
- **The identity sweep must not map hostnames.** `t3.codes` became a dead `lecturn.codes` in a
  curl-to-shell installer line: an unregistered name is remote code execution once someone
  registers it. Scan URLs on added lines vs `main`; the installer URL is in
  `docs/user/install.md`. An identity scan cannot catch this, since the output has no T3 name.
- **`setParams` merges.** Where upstream replaced `navigate("Thread")` with it, route resets must
  also clear `accountId` and `appId` (`threadRouteSelectionParams`), or a stale
  notification account marks the next thread unavailable.
- **Folded rows must open on citations.** Upstream has no user-row citation source, so its tests
  miss this: decision sources, thread notes and citation links target folded agent rows.
- **Palette `picks` stay out of app streams.** Upstream's `thread.opens` ships in the shell, thread
  snapshots and every thread event. `apps/appStreamFilter.ts` strips `picks` for app and embed
  sessions; any new surface returning a thread needs the same filter.

**Upstream changes taken in a Lecturn shape (sync to upstream e19fe083).**

- **Forge definitions (#23992-#24288).** Fork code reads hosts through the registry:
  `sourceControlDefinitions` on the server (`sourceControl/sourceControlDefinitions.ts`),
  `sourceControlClients` in client-runtime. Removed helpers map as follows:
  `detectSourceControlProviderFrom{Git,}RemoteUrl` to `recognizeRemote`, `pullRequestHostOf`
  to `changeRequestHost(identity, kind)`, `normalizeGitRemoteUrl` in host-aware code to
  `repositoryKeyFromRemote`, the `dev.azure.com` checks to `canonicalRepositoryKey` and
  `findByRepositoryKey`, the public-host fallback to `findByPublicHost` plus
  `readsPublicHostWithoutCheckout`, and server `threadPullRequestKeyOf` to
  `sourceControl/threadPullRequests.ts`. Port callers; never stub a removed helper.
  - `PullRequestService` keeps its own `repositorySelector` (the full Azure path) and its
    multi-checkout targets. Stave checkout matching lives in client-runtime
    `changeRequestLinks.findChangeRequestTarget`; `openPullRequestLink.ts` only lends hosts.
  - `source-control-github` keeps six `./server/*` exports that only fork tests import
    (Squire CI excerpt, Saga evidence); drop each when its test moves into the package.
  - Provider kinds are branded: fork fixtures use `SourceControlProviderKind.make(...)`.
- **Guest links (#24104, beta).** Fork gates around upstream's guest surface:
  - `GuestShareService.create` refuses Squire threads and threads in an app-bound project
    (`not_shareable`). Web hides Share with guest for them (`isGuestShareableThread`).
  - Guests get only `GUEST_THREAD_FIELDS` (`guest/guestView.ts`) in snapshots and thread
    events: no `opens`, Lecturn Apps metadata, Squire marker, `importedFrom` or `forkOrigin`.
    A new thread field is withheld until listed; a new whole-thread event fails typecheck in
    `THREAD_RECORD_EVENTS` until listed. Decision data never enters the guest stream.
  - App and embed sessions cannot send (`message.dispatch` with `guestMessageId`) or dismiss
    a guest's pending message; that is the owner's approval. `guestShare.create` needs
    `access:write` and is in no `APP_RPC_RULES` row.
  - A fork never inherits `guestShare` or `opens`, run-full (`plan`) or run-less
    (`planRunlessThreadFork`, which also drops PR watches like `plan`).
  - Squire classifies the five guest commands as `squire` and `runtime-request.delivery.fail`
    as `plumbing` (it follows a user's answer).
- **Socket tickets (#24554).** Clients mint `/api/auth/websocket-ticket/rpc`; it is in
  `appHttpAuthorization` `SESSION_PATHS` with the bare route, so Lecturn Apps and embeds
  reach `/ws`. `/media` stays out: app sessions never open device streams.
- **New ws RPCs and app sessions.** App and embed sessions get a new RPC only through
  `APP_RPC_RULES`; withhold capability flags for RPCs they cannot call
  (`shellThreadFamilies` goes to non-app sessions only).
- **LAN default (#24588).** A managed background service binds `0.0.0.0` unless
  `LECTURN_HOST` (env, flag or bootstrap) is set; `LECTURN_HOST=127.0.0.1` in `service.env`
  keeps it local. Connect link proofs are unaffected: the endpoint origin is fixed at
  `127.0.0.1`, which the wildcard bind also serves.
- **Background work (#24610).** Commands and monitors hold completion only when awaited, in
  Squire scheduling too; pass `awaited` with `kind`.
- **`lecturn-highlights` (#23178, #24544, Nitro since #31188).** Package
  `@lecturn/mobile-highlights-native`, module dir `modules/lecturn-highlights`, a Nitro module
  (no Expo module, JNI C file or `expo-module.config.json`): HybridObject `LecturnHighlights`,
  C++ namespace and Android lib `lecturnhighlights`, pod `LecturnHighlightsNative`, package
  `com.margelo.nitro.lecturnhighlights`. `Vendor/` stays byte-identical. The sweep misses
  symbols with no separator, so scan C and generated names in renamed modules.
- **Mobile.**
  - `SettingsSheet` and `SettingsContent` are gone: Settings pages are root routes via
    `openSettings` or `navigate`, sign-in routes are root modals, and `SettingsAddAccount`
    is in `SETTINGS_MODAL_ROUTES` and the overlay list.
  - Home and sidebar build through `useThreadListV2` with fork inputs `allThreads` and
    `moveScopes`, then `buildHomeHierarchyV2Items`.
  - A new thread-route control needs a `ThreadRouteControl` entry; the guest bar reuses
    `thread-actions`. New upstream imports in `ThreadFeed` or `AdaptiveWorkspaceLayout`
    need a stub in `threadRouteControls.test`, whose proxy treats unknown imports as truthy.
  - Scroll views over an `ArcaneBackdrop` stay `bg-transparent` on every platform; do not
    take upstream's `bg-screen`/`bg-drawer` scroll surface (UIKit scroll-edge note) on the
    Settings list, Home or Pull requests.
- **Web.** Upstream additions to `__root`'s shell go in the lazy `AppShell.tsx`; guest,
  embed and billing branches return before it loads. The Lecturn Connect row shows on web
  and desktop (upstream's `isElectron` gate stays out).
- **Server.** `ThreadMessageIntake.dispatchCommand` runs `refuseClientThreadAppMetadata`
  before upstream's `withGuestAttachments`. A fork object literal that restates every field
  of an upstream-extended type merges clean and drops the new fields (`shell.ts` lost
  `generation`); spread instead.
- **Deps.** The `@pierre/diffs` patch has no fork delta: take upstream's on each bump. The
  pnpm 12 lock holds two YAML documents; lock tools read the last `packages:`. Vendored names
  and third-party paths in `apps/mobile/deps/README.md` and the `allowBuilds` tgz key stay
  untranslated.
- **Sweep artifacts to check.** Mixed-case owners (`PingDotGG/T3Code`) become
  `Nurozen/Lecturn` where parsers expect `nurozen/lecturn`; `T3-code.<tool>` labels become
  `Lecturn-code.<tool>` (the alias is `lecturn.<tool>`); `t3_code_orchestration_` keys are
  `lecturn_orchestration_`; `/opt/T3 Code/` loses the space its quoting test needs (use
  `/opt/Lecturn App/`); `com.t3tools.T3Code.desktop` is `com.cloudgatherer.lecturn.desktop`;
  `useT3Connect`, `mcp__t3-code__` and `EXPO_PUBLIC_T3_` escape the sweep. A renamed fork
  test title reads as a dropped test: add a new test instead.

**Upstream changes taken in a Lecturn shape (sync to upstream c8c6deb6).**

- **Task cache (#24693).** Lecturn ships no `.task-cache.json` and runs no cache Worker.
  `infra/task-cache` stays inert upstream source with Lecturn names (`VP_LECTURN_TASK_CACHE_MODE`);
  `remoteCacheUrl()`, `setup-ci-deps` (`hashFiles` gate), `install-ci.ts` and
  `mobile-native-client.ts` all skip without the file. Never restore it or map
  `*.pinglabs.workers.dev` to a Lecturn name; delete it again if upstream edits it.
- **Mobile crash telemetry (#19093, lead decision D7).** The relay stack stays off until
  `MOBILE_TELEMETRY_ENABLED` (deploy-relay.yml, default `false`). Upstream's mobile datasets, ingest
  token, dashboard, monitors, R2 bucket and upload token are created only through
  `whenMobileTelemetryEnabled` (`infra/relay/src/observability.ts`, `infra/relay/alchemy.run.ts`);
  the rate limit and R2 read binding are created in `infra/relay/src/worker.ts` only when
  `observability.mobileTelemetry` is defined. Off, the Worker serves
  `MobileTelemetry.layerApiDisabled` (404, body unread). Keep new upstream mobile telemetry
  resources and bindings behind those gates; enabling is in `docs/operations/05_relay-observability.md`.
- **Effect reasons (#26161, #26181, D9; replaced the #24964 effect budget).** Every React
  effect carries `// oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- <what it
  syncs with and why>` on the line above. A fork effect that only copies state is rewritten as
  derivation or a handler when that is small and safe; otherwise it states an honest reason.
  `scripts/effect-budget.json` and `lecturn/react-effect-budget` are gone; delete either if a
  merge brings it back.
- **#24865 New design.** The Beta toggle stays off and the Lecturn look is the default.
  Upstream's unconditional visual tweaks go behind `redesign:` / `[data-redesign]` (old value
  first, new under the variant); SVGs with `stroke-width="2"` take the `lucide` class so the
  redesign stroke rule reaches them. Structural and copy changes are taken as upstream.
  Palette and font changes count as visual tweaks: `:root`, `.dark`, `[data-app-sidebar]`,
  diff colors and the sans stack keep the Lecturn values (no Inter by default), and the new
  values sit in `:root:where([data-redesign])` blocks next to `:root`, so the Lecturn palette
  and user themes still win.
- **#25324 New design on by default (lead decision D1).** Lecturn does not take it:
  `redesignEnabled` decodes to `false` in `packages/contracts/src/settings.ts`, and the Beta row
  keeps its opt-in copy ("Try the new design: ..."). Redesign palette (canvas and surface)
  overrides never go in `html.dark[data-redesign]` (upstream's diff-icon blocks there are fine):
  light values sit in `:root:where([data-redesign])` before the Lecturn palette, and the opt-in
  true black in `:root.dark:where([data-redesign]):not([data-theme-id])` after it. With the
  toggle off, `:root`, `.dark` and `[data-app-sidebar]` custom properties equal fork main's.
- **#24850 instructions.** Take upstream's short sections with Lecturn names; keep the
  `lecturn-thread://` link rule, Squire and connected-app overrides, and the ACP-only MCP
  fallback (skipped on Squire homes). Codex connected-app instructions travel as
  `additionalContext` `lecturn_app_instructions_NN`, never in `collaborationMode`.
- **Recorded fixtures (`.ndjson`).** Never identity-translate them: resolve as upstream `:3:`
  plus the fork's client-identity and `runtime_info` token swaps; `/home/replay-user/t3code`
  paths and the `pingdotgg` remote URL stay verbatim.
- **Mobile navigation lint (#24710).** Fork pages use `useSelectWorkspaceDetail` for a page
  and a drill-in (Android selects, iOS `StackActions.push`) to open a thread over a fork page
  (Squire, Decisions, Contextual, PR watch, one app's threads at `lecturn://apps/<appId>`)
  through the shared `features/workspace/useOpenThreadOverPage`. The Apps tab list selects. An
  app's thread or draft never becomes the Threads tab's remembered page
  (`workspaceSelectionsIn` takes `isAppThread` and `isAppProject`). Screen lists register through
  `NativeScrollView`/`NativeScrollViewMarker`, never `react-native-screens` directly.
- **Mobile Settings (#24644, #24766).** `SettingsList` sections may carry `render`; Connect
  accounts is the `accounts` slot above Connections; Settings pages keep
  `ScreenScrollViewSurface` `bg-transparent` so `ArcaneBackdrop` shows. `useSelectWorkspaceDetail`
  replaced `home-thread-navigation`; the router swaps params wholesale, clearing linked
  `accountId`/`appId`/`prompt`.
- **Web.** Fork settings routes are `_chat.settings.{apps,relay,squires}` inside the #24847
  modal (AccountSurface, phone Back to chat, `PhoneSettingsCategorySelect`). `managedAuth.tsx`
  stays fork (multi-account); `appInit` applies appearance and title (#25004). Fork Stave
  matching and host lending for PR links live in client-runtime
  `resolveChangeRequestLinkTarget` (#24738). The fork sidebar root list uses
  `useOlderSettledShelf`. Account segments and nested saga projects page older settled threads
  from their own shelves (`partShelves`, `partSettledShelfShort`), and their counts and
  "Show more" include threads not read yet. Phone Settings keeps the Connect account menu and
  sign-in in the icon rail footer: it is their only home, and `#connect-accounts` lands there.
- **Server.** ws.ts has six handler groups (core, orchestration, contextual, apps, squire,
  lecturn); split by prefix if TS2589 returns. `shellOlderSettled` goes to non-app sessions
  only, and app/embed shells never take `omitOlderSettled`. PR linked-thread lookups leave out
  Squire-marked threads. `compactEventStore` is a function (#20877). Compaction now drops
  middle `turn-item.updated` events (oldest and newest per item stay), and `SquireCompactionFloor`
  protects only `thread.pull-request-link-updated`: Squire classifiers must rely only on an
  item's newest state, or extend the floor to `turn-item.updated` above the Squire cursor.
- **Deps.** Vendored `apps/mobile/deps/*-t3.N*.tgz` the fork never modified (blob equals the
  merge base) take upstream's newer file with `package.json`, `allowBuilds` and the lock.
  `docs/operations/00_development.md` omits upstream's GitCafe mirror section;
  `mobile-screens-fork.md` follows the committed tarball's tag on the repo that has it.
- **Docs (#25451).** Lecturn does not ship upstream's `docs/user/faq.md` (upstream voice and
  hosts, store links, pricing and single-account advice that contradict Lecturn Connect).
  Delete it again if upstream edits it, and keep its link out of `README.md`.

**Upstream changes taken in a Lecturn shape (sync to upstream 560ddb14).**

- **Rewritten fork files.** `Sidebar.tsx`, `SidebarThreadRow.tsx` and `ChatView.tsx` resolve
  from stage `:2` with upstream's diff ported in; a 3-way re-merge splices upstream hunks into
  fork-only regions. The sidebar's per-environment frontier paging (`partShelves`) is fork.
- **Web app services (#25233, #25461).** Notification and toast coordinators start in
  `appInit`. Fork notification features (Squire alerts, app thread titles, listing filter) live
  in `startThreadNotifications` through registry-readable atoms (`readableAppStatusesAtom`,
  `readableSquireEnvironmentsAtom`); fork root hosts stay in `AppShell.tsx`.
- **#25475 second account note.** Shown, never blocking, and without upstream's FAQ link.
- **PR list restore (#25364).** The fork merge picks a deterministic owner for duplicate rows,
  so `restorePullRequestList` keeps each pull request's newest kept row before merging.
- **Mobile cloud accounts (#25150).** `MultiAccountCloudAuthBridge` owns account transitions;
  upstream's single-account `features/cloud/cloudAccountService.ts` is not taken. The
  client-runtime `relay/cloudAccountService.ts` is kept for upstream parity (only its test uses it).
  `CloudAuthProvider` takes upstream's module-level config check and no-config deactivate.
- **Mobile thread rows (#25415).** The title leads at full width (2 lines). The fork status
  cluster (queued, pin, Woke or stage badge, time) starts the meta line, never beside the title;
  account and app markers and fork selection colors stay.
- **Mobile thread settings (#25468).** The existing-thread sheet takes route params only; the
  fork Contextual control renders in `ExistingThreadSettingsRouteScreen`.
- **Server.** Provider-parsed slash commands (`/compact`, Codex/Claude `/goal`) go without the
  fork `contextPrefix`. `ResourceCleanupService.cleanupAttachments` keeps the fork's
  `(ids, threadId)` signature: upstream tests pass a thread id and `SqlitePersistence.layerMemory`.
- **Effect lint (#25099).** Fork relay services reuse the file's span prefix
  (`ManagedGateway.*`); disabled stubs share one module-level `Effect.fn`; pure forwarders use
  `Effect.fnUntraced`. Mocks typed `Effect<X | undefined>` hoist one suppressed
  `succeedUndefined` per test file.
- **Deps.** A lock regenerated from the fork stage resolves new transitive deps fresh: align
  them to upstream's versions where the fork has no reason to differ (`@napi-rs/canvas`
  1.0.13), then verify with `--frozen-lockfile`.

**Upstream changes taken in a Lecturn shape (sync to upstream 58084690).**

- **#25778 "the new design is the only design" (D1).** Lecturn keeps `redesignEnabled`
  (default false), `data-redesign` set by appInit `startClientAppearance`, every `redesign:`
  branch and `[data-redesign]` block, and the classic look as default. Resolve by reversing
  #25778's hunks on the merged file; later new-design edits (#25066 chips, #24205 labels,
  #25818) stay on the redesign side. The classic chip keeps its pill (`px-[0.5em]`,
  `rounded-[0.5em]`, `text-[0.86em]` stay in the `shadcn/no-arbitrary-values` allow-list) and
  image chips keep the average-color accent. `getStandardPaintedThemeColors(appearance,
  redesign)` keeps both looks with the Lecturn palette (no upstream `#ebebed`).
- **Settings regroup (#25651).** The Beta page is `/settings/labs`; its Beta section holds the
  new-design row with Lecturn's opt-in copy. Fork pages join `SETTINGS_NAV_GROUPS`: Squires
  under Agents, Connected apps and Relay under Connections. Stave stays last in General;
  Connect publishing rows stay on Relay.
- **Composer notices (#25401).** Thread state moves to the timeline end; fork Apps, feedback,
  clone, usage and branch notices stay attached above the composer, and Squire notices keep
  `ComposerBanner placement="floating"`. Provider registry (incl. GitHub Copilot) lives in
  client-runtime `providerClients.ts`; mobile keeps only `getProviderIcon`.
- **MCP action tools (D4: #25423, #25790, #25785).** Action tools carry `lecturn_*` names
  (`lecturn_queue`, `lecturn_pending_request`, `lecturn_thread_transfer`,
  `lecturn_thread_configure`); `lecturn_apps_list` stays its own tool inside `layerTools`; html
  render, delegate/launch fork fields and Squire tools are unchanged. `agentContextBudget.json`
  holds the fork measurement; raise it only with the `agent-context-increase` label.
- **Queue reordering (#25846, D6).** Taken as upstream: no drag reordering, a Send now row.
- **Palette store (#25733).** The `add-project` intent view lists sources without setting
  `addProjectEnvironmentId`, so the Stave gate (`useStaveFeatureAvailable`) reads
  `browseEnvironmentId`; on `addProjectEnvironmentId` the intent path drops New Stave
  space/saga. `CommandPalette.addProject.browser.test.tsx` covers it.
- **Sweep misses.** model-manifest `t3CodeRange` becomes `lecturnRange`; effect-acp
  `_t3_unknown` becomes `_lecturn_unknown`; `EXPO_PUBLIC_T3_FLOATING_TABS` becomes
  `EXPO_PUBLIC_LECTURN_FLOATING_TABS`; prompt-link tests use the fork owner `Nurozen/lecturn`.
- **Evals (#24635).** Cases use fork tool names (`lecturn_*`), `lecturn-thread://` links and
  `lecturn/` branches (map new cases per JSON line, URLs verbatim). `run.ts` advertises
  `mcp__lecturn__*` tools; captured template names (`mcp__t3-code__*`, `<t3_code_runtime>`)
  stay as captured until the templates are recaptured from Lecturn.
- **Server.** Wakeup `application-active-reconnect` stays fork-only (embed token rotation:
  reset at once, no resubscribe); upstream's long resume is `application-active-long`.
  Alchemy 2.0.0-beta.84 moved providers to `@alchemy.run/{cloudflare,axiom,drizzle}`.
- **Mobile root navigation (#25769) and flows.** Notification ownership gating, Live Activity
  links and Squire home-thread suppression live in `installAgentNotificationNavigation`;
  Connect onboarding's signed-in check in `connectOnboarding.ts`; launcher recents filter in
  `appShortcutsRuntime.ts`. New-task fork rules (#25812) live in the provider and
  `resolveNewTaskDraftWorkspace`/`useNewTaskProjectDefaults`; the remembered last project
  (#24741) must be listed. The showcase service (#25816, #25857) keeps a per-scene render-signal
  Map and consumes the scene request on readiness.
- **Release CI.** #25928's desktop launch check is not wired until
  `scripts/fixtures/desktop-launch` holds a Lecturn-ledger DB (upstream's fails the fork
  migrator at `70_OrchestrationV2`); #25929's web boot check runs in `ci.yml` and `release.yml`.
  OTA source maps upload with the optional secret `MOBILE_SOURCEMAPS_R2`.

**Upstream changes taken in a Lecturn shape (sync to upstream 3b2f9586).**

- **Linked environments (#16653-#17130, #26201, #26202, #26239; D8).** A Labs beta, off by
  default, with `lecturn_*` tool names and the `Lecturn-Mode-Limit` header. Fork gates:
  `PeerForwarding.callerLimits` refuses linked callers and connected-app callers (every
  forwarded tool, remote `delegate_task`, `lecturn_environment_links`); the mode-limit header
  only narrows; `SquireMcpGate` runs before interceptors, so Squire credentials reach no
  `lecturn_*` tool; `SquireCommandHook` classifies `delegated_task.remote.*` and
  `link_request.record` as `squire`; `peerLinks.*` RPCs need access scopes and are in no
  `APP_RPC_RULES` row; guests never reach `/mcp` or `/ws`, and `GUEST_THREAD_FIELDS` withholds
  `linkOrigin` and `delegatedFrom`. The Claude `--settings` launch arg
  (#22864) is dropped for Squire homes and probes; OpenCode permission updates carry
  `gatedToolPrefix`. Composer `@` offers machines only where `branch-toolbar` is allowed (never
  on a Squire home); `matchComposerThreadItems` hides Squire threads by each thread's own
  environment listing.
- **Server migrations (D10).** Upstream 70 (`PeerLinks`), 71 (`PeerLinkFence`) and 72
  (`WaitingLinkRequestIndex`) run as fork ids 88, 89 and 90. Upstream made 71 and 72
  safe to run again (1d218d15), so 89 and 90 need no wrapper. Files keep upstream's numbers.
- **Relay (D11).** Upstream's `20261027210820_delivery_attempts_retention` runs as
  `20261108000000_delivery_attempts_retention`, its snapshot rechained onto the fork's
  `20261106` snapshot (SQL byte-identical). `ManagedEndpointReaper` keeps delete concurrency 4
  for the fork's 20 Hyperdrive connections; upstream's attempt limit 250 is taken.
- **Auth surfaces (#25281, D1).** `StandalonePage`/`StandalonePageHeader` branch on
  `redesignEnabled`: the classic look keeps tone backdrops (`tone="error"` on the root error
  page and prompt-link errors, `tone="pairing"` on pairing), masthead and eyebrow. Fork
  `auth/AuthSurfaceShell.tsx` stays and wraps ConnectAgentSurface, ConnectCliAuthSurface and
  DecisionFundingApprovalPage; `StageBackdropArt` stays exported. Clerk element classes sit
  behind `redesign:`, and only `redesignClerkAppearance` takes upstream's `cssLayerName:
  "clerk"`, `shimmer: false` and `borderRadius: "0.5rem"`; classic Clerk stays main's, since a
  layer would let the fork's unlayered CSS (global scrollbars) override it. #26158 (machine
  icon only) and #26155 (`min-h-[calc(2lh+--spacing(2))]`) apply under the new design; the
  classic `min-h-19.5` already holds three lines.
- **Sidebar (#25284, #25877).** `setSidebarProjectScopeKeys` takes multi-project scope; keep
  `projectScopeKey` a joined string for `useSidebarSegments`. The keyboard tree root is the fork
  `SidebarSegments` (`attachThreadTreeRef`, role tree); fork shelf toggles carry the treeitem
  attributes upstream puts in `SidebarListMarkers`. `filterSidebarV2VisibleThreads` and
  `sortSidebarV2ProjectGroups` take the fork listing after upstream's `delegatedUnderParent`.
  `AppShell` holds `DevReplayHost` (console hook `window.lecturnDev`) and the
  `localEnvironmentDisabled` gate on `DesktopWebLinkCoordinator`.
- **Mobile.** Navigation shells skip archived, unlisted (Squire) and delegated-under-parent
  threads; fork per-scope drag order reads `navigationThreadShellsAtom`. The thread subtitle
  shows one origin, nearest first: fork, delegated parent ("Subagent of"), link origin, import.
- **Sweep misses.** The translator mapped `visibleT3Tools` to `visibleNurozen` (now
  `visibleLecturnTools`) and renamed the external `fork/t3-mobile` branch and `t3-fork.json`
  in `apps/mobile/deps/README.md`; the Triage hosted label is `lecturn.cloudgatherer.net`.
  `agentContextBudget.json` grows with upstream's link tools and prompt text.

**Upstream changes taken in a Lecturn shape (sync to upstream 7f39a860).**

- **Legacy sidebar (#21039).** Upstream deletes `LegacySidebar.tsx`; the fork reaches it
  (`useLegacySidebarEnabled`, the Labs row), so it stays with its setting,
  `sidebarThreadPreviewCount` and the exports #21039 removed for it. The boring sidebar takes
  #21039's project folders inside the fork `Sidebar`: folders per account segment (via
  `ownsEnvironment`), off under saga nesting. New-thread commands check only
  `legacySidebarEnabled` since sync 57ca5ccb (#26495). #33131 deletes the setting and its Labs
  row again: keep both (sync 357fb754).
- **Composer (#25869, #26255).** Resting/scroll collapse and the model strip go in both
  looks. The Lecturn look keeps controls left, attach beside send, chevrons
  (`redesign:hidden`), hover boxes and the notched context drawer; the new design takes the
  grouped row. Provider approvals answer on their timeline row; Lecturn Apps tool approvals
  keep the composer card (`ComposerPendingApprovalPanel`, `onRespondToApproval`), and the embed
  card answers every approval. Contextual is the last block outside
  `composerControlsOwnership`; `ComposerBanner` keeps `placement="floating"` for Squire.
  Permissions move into the effort menu and the new-thread strip only in the new design
  (`permissionsInEffortMenu`, `permissionsInContextStrip` from `redesignEnabled`). The
  Lecturn look keeps main's labelled chip with its chevron at every mode, and the card
  outline stays clipped open over the drawer (`contextSeamClasses`, Lecturn look only).
- **T3 Chat (#25931, #26186, #26320, #26369).** T3 Chat is a separate upstream product, never
  "Lecturn Chat": identifiers, relay paths and copy keep upstream's `T3Chat*`/`T3CHAT_*` names
  (`infra/relay/src/t3chat/T3ChatAccounts.ts`). The relay never configures the link (no
  secret in `deploy-relay.yml`), so `available` is false and caps stay at
  `DEFAULT_MANAGED_TUNNEL_LIMIT`. The web UI has no T3 Chat tab or upsell (`TunnelLimitAlert`
  takes only `onManageTunnels`), and the tunnel-limit error names no plan.
- **GitHub app sign-in (#26245).** Inert unless `LECTURN_GITHUB_APP_CLIENT_ID` is set, and
  nothing sets it. No Lecturn app exists on GitHub, so `APP_SIGN_IN` has no `installUrl`
  (optional in `SourceControlAppSignIn`); without it, web and mobile settings, the access
  notice and the clone toast show no install link. Never map upstream's app slug to a
  Lecturn name; add `installUrl` only once a Lecturn app is registered.
- **Simlock (#25259).** Labs alpha, off by default; it reaches only hosts listed in
  `simlockDeviceHosts`.
- **Device instructions (#25661).** Shared as `LECTURN_DEVICE_TOOL_INSTRUCTIONS[_WITH_TOOL_SEARCH]`
  with `mcp__lecturn__device_*`; a Squire home skill replaces the orchestration, browser and
  device sections in every adapter. `DeviceService.agentCli` stays (R5) for
  `AgentDeviceEnvironment`.
- **Server.** Upstream migration 73 (`ActiveTurnItemIndexes`) runs as fork 92 with an
  index-exists compatibility wrapper. The out-of-usage text generation fallback (#26164)
  wraps commit, PR, branch, review-guide and title only, never Decisions, Contextual, Squire
  or workflow summaries. `lecturn_thread_list` `allProjects` (#26442) is refused for
  connected-app credentials.
- **Relay.** Upstream's `20261028062605_backfill_withdrawn_tunnel_allocations` runs as
  `20261109000000_backfill_withdrawn_tunnel_allocations`, its snapshot a copy of the fork head
  snapshot with prevIds rechained (SQL byte-identical, data only). Check with
  `drizzle-kit generate --out <copy of migrations/postgres>`: it must report no changes.
- **Release (#26288, #26893).** `apps/server/scripts/cli.ts` publish writes the update track
  switch's npm field `lecturn.databaseMigration` (`BUILD_MIGRATION_HEAD`); upstream's
  `scripts/build-npm-launcher.ts` stays deleted. `scripts/generate-release-notes.ts` is not
  wired (needs `OPENAI_API_KEY`); release notes stay GitHub-generated. Linux CLI archives
  bundle libatomic (#26912), so `build_linux_cli` installs patchelf.
- **HTML renders (#23745).** The base CSS adds an 8px html gutter, so a page frame is 16px
  taller than its content; the fork locked-page test expects that.
- **Mobile.** `PendingUserInputQuestionList` is shared by thread and Squire question cards, so
  new `QuestionText` props go through the list and `SquireQuestionAnswer`. The acknowledged
  message atom lives in the leaf module `state/acknowledged-thread-messages-atom.ts` (import
  cycle). `GitBranchesSheet` compares worktrees with `selectedThreadGitCwd` (Stave/repoKey).
- **Marketing (#26960, #26875).** The redesign (Inter, black, blue accent, hero image, font
  deletions) is not taken; the fork keeps DM Sans/JetBrains Mono and its palette and takes
  only the responsive fixes.

**Upstream changes taken in a Lecturn shape (sync to upstream cd7791de).**

- **Side chats (#26901).** They share `thread.fork` with fork lineage. The server gives a side
  chat no `forkOrigin` (`applyForkDeltas`), keeps it out of the run-less fork path (both have
  no source run), and refuses `sourceMessageId` or a new worktree for it. Readers of
  imported history keep `hasRunlessHistory`, not `historyOrigin === "v1_import"`.
- **Side chat gates.** Client `isListedThread` uses `isListedThreadLineage`, so side chats have
  no row in the sidebar, palettes, notifications or mobile lists; Squire filters still apply.
  A user side chat of a Squire thread is refused by `SquireCommandHook` (`thread.fork` names
  the source). Side chats start `approval-required`, so gated app tools still ask. Web offers
  none in Squire home views or app-bound projects; mobile shows `ThreadSideChatsRow` only when
  `allows("agents")`. Inside a side chat, fork and turn diff are off. A side chat's first send
  seeds its title from the message (`resolveTurnTitleSeed`), as upstream.
- **Side chat server gates.** The orchestrator refuses a side chat whose source is in an
  app-bound project. Guest "Load earlier turns" pages pass `guestTurnItem`, like the stream.
  Stave lifecycle anchors skip side chats (a copied pin would hold the space open). A parent
  delete sends a `deleted` notice per cascaded side chat. `sideChats` is advertised only with
  `threadForking`.
- **Side chat client gates.** Embeds offer none (`embedPresentation`) and their switcher lists
  only `isListedThreadLineage` threads; so do the Squire scope picker and `runningThreadCount`.
- **GitHub star prompt (#27832).** On since fork PR #204 (product decision 2026-11-15); it
  points at `Nurozen/lecturn`, never the upstream repo. The server starred RPC stays.
- **Server migrations.** Upstream 74 (`ExcludeAttachmentPlaceholdersFromSearch`) and 75
  (`SubagentDeliveryState`) run as fork 93 and 94; files keep upstream's numbers. 94 has a
  column-exists wrapper (its ALTER and index lack IF NOT EXISTS); 74 recreates triggers, so it
  re-runs safely.
- **Expo tokens (#27285).** Every mobile workflow keeps `secrets.EXPO_TOKEN`; upstream's
  `EXPO_PRODUCTION_TOKEN` and `EXPO_PREVIEW_TOKEN` are not fork secrets.
- **Stave diff commits (#19941).** The Commits list uses the Stave base ref and shows no commit
  host link in Stave (its `repositoryIdentity` is not per repo).
- **Mobile.** Branch lists read `selectedThreadGitCwd` (thread worktree or Stave repo, #23436);
  `threadListEnvironmentsAtom` lives in `state/presentation`.
- **Identity sweep.** Never map `t3-context://` inside test strings. Socket-path fixtures sized
  for `t3-` need 5 fewer bytes under `lecturn-`.
- **Marketing (#27251).** Homepage quotes and their avatars are not taken; `tweets.ts` stays
  deleted and `public/pfps` keeps main's set.

**Upstream changes taken in a Lecturn shape (sync to upstream e4d1edaa).**

- **Server migrations.** Upstream 76 (`ProjectionProjectsPinArchive`) runs as fork 95 with a
  column-exists wrapper (its ALTERs lack IF NOT EXISTS); the file keeps upstream's number.
- **Versions.** `apps/desktop`, `apps/server`, `apps/web`, `packages/contracts` and
  `packages/embed` stay on the fork's 0.0.x track (0.0.50 here), never upstream's 0.1.x.
- **Project pin and archive (#26154).** `Sidebar.tsx` is fork-structured
  (`partitionForkSidebarThreads`, segments, Stave), so upstream sidebar changes are ported by
  hand. Fork `archivedProjectKeys` means archived Stave spaces (threads hidden everywhere);
  upstream's archive is `archivedAt`, read as `group.archived`/`archivedScopeKeys` (scope falls
  back to all, folder sorts last). Fork `ProjectGroup` adapters (`homeListItems`,
  `homeThreadList`, `sagaWorkbench`, `useSagaSidebarTree`) set `pinned`/`archived` with
  some/every over member projects. Sidebar jump hints stay the fork `JumpHintBadge`.
- **Nested sidebar archive (D13).** `scopeSidebarProjectTree` ranks pinned, open, archived at
  every level; an archived folder stays only for a non-settled row (settled history hides).
- **Managed policy (#27197).** Names use Lecturn identity (`LECTURN_DEV_MANAGED_POLICY_PATH`,
  `/etc/lecturn`, `com.cloudgatherer.lecturn`). The policy-off `CloudLink` also refuses fork
  link methods (`reconcileDesiredLink`, manual links; `syncManagedEndpointOrigin` false);
  `ws.ts` withholds `managedPolicy` from app and embed sessions; `lecturn update` checks policy
  before the no-archives gate.
- **Policy providers and LegacySidebar.** `KNOWN_DRIVERS` in `managedProviders.ts` lists fork drivers (`githubCopilot`; a test walks `BUILT_IN_DRIVERS`); opt-in `LegacySidebar` does not apply project pin/archive (known divergence).
- **Model and effort control (#28057).** One shared control; the Lecturn look keeps the
  labelled permissions chip and model chevron. `permissionsInEffortMenu` now means "the new
  design hides the default-mode chip".
- **Child approvals (#28516).** Clients answer on the child thread, so server auth is the
  child's own (embed project ownership, app sessions; guests have no respond RPC). Web drops
  `connectedAppTool` approvals from `childThreadApprovalsAtom` and renders the panel only with
  operate scope outside embeds; mobile shows it only when the route `allows("agents")`.
- **Desktop shell environment (#28556).** Off macOS the backend gets
  `shellEnvironmentPrepared` and desktop streams the login-shell result over fd4; on macOS the
  backend still runs its own probe. `LECTURN_DESKTOP_SHELL_DISCOVERY_PENDING` holds telemetry
  until desktop reports discovery.
- **Server.** `ws.ts` config discovery uses upstream `resolveOpenDiscoveryForConfig`;
  `withLateConfigDiscovery` keeps the fork `environmentChanges` stream last. The
  `ThreadSettlement` lookup filter (#27897) exempts Stave spaces and saga-merged projects.
- **Cursor (#28718).** The fork loader in `CursorSdk.ts` (`layerFromRequire`,
  `CursorSdkNotInstalledError`, `load`/`loadSqlite`) stays; upstream `sdk.ts` and its test stay
  deleted, so port loader changes into `CursorSdk.ts`.
- **Mobile.** Upstream `t3-native-controls` additions keep Lecturn names
  (`LecturnBackgroundGraceSubscriber`); `t3-terminal` JVM tests go to
  `lecturn-terminal/android/src/test` (`expo.modules.lecturnterminal`). Resume (#27662) keeps
  the `queued-runs` gate. `PendingUserInputQuestionList` computes RTL (#24050) from its own
  questions, so Squire cards follow it.
- **Relay (#24679).** The fork sanitizer already drops Live Activity rows past 3.2 KB, so the
  upstream request-level fit test runs on an unsanitized state.
- **Tests.** The OpenCode health refresh has fork jitter (up to 10%), so upstream tests that
  wait one interval wait 330 seconds. `Sidebar.logic.test.ts` keeps the suites #26920 deleted
  for helpers the fork still uses (R5). `knip.jsonc` keeps one `scripts` workspace block.

**Upstream changes taken in a Lecturn shape (sync to upstream 5b9731ce).**

- **Server migrations.** Upstream 77 (`RepairBooleanSettledOverride`) runs as fork 96; the file
  keeps upstream's number. It only rewrites boolean `settledOverride`, so a database that ran
  it under upstream's id runs it again safely (`Migrations.test.ts` covers 95 -> 96).
- **Release and marketing.** `release.yml` stays the fork's (no #27828 preview channel, no
  `relay_public_config` job; 0.0.x versions, finalize bumps `packages/embed`).
  `release-desktop.yml` stays deleted; the #29484 Rosetta step is unneeded while mac x64 builds
  on `macos-26-intel`. `apps/marketing/src/lib/site.ts` stays the fork's: no build-time star
  fetch and no star count (#29555/#29362).
- **Codex MCP servers (#29068).** Codex registers Lecturn's server twice: `lecturn`
  (`lecturn_thread_wait` disabled, app tool approvals) and direct-only `lecturn-direct`
  (`enabled_tools: [lecturn_thread_wait]`). App tools are gated by Lecturn's server either way.
  `codexMcpToolResult.ts` and the shared presentation (`lecturn_direct` too) accept both
  names; Squire home/probe isolation keeps the single `lecturn` server.
- **Claude entrypoint (#28410).** Lecturn's Claude processes run with
  `CLAUDE_CODE_ENTRYPOINT=lecturn` (`LECTURN_CLAUDE_ENTRYPOINT`; a settings `env` value wins).
  The SDK treats only `sdk-*` as programmatic, so `ClaudeExternalSessions.ts` drops
  `lecturn` transcripts itself, as the Codex lister drops Lecturn's originator.
  Per-thread `LECTURN_THREAD_ID` (#28604) goes in Codex `shell_environment_policy`.
- **Kiro (#14693).** Registered in `BUILT_IN_DRIVERS`, `managedProviders.ts`
  `PACKAGED_CLIENTS` (Copilot kept) and the model manifest (`lecturnRange` from 0.0.51); the
  fork `ProviderTextGeneration` gets a `generateWorkflowSummary` stub. Deliberately unsupported:
  Squire `DRIVER_SUPPORT`, Contextual capabilities, Stave memory wiring.
- **Thread tags (#29053).** `visibleThreadShellsAtom` drops tag-hidden threads and the
  Squire threads their environment hides; quiet/navigation shells drop tag-hidden ones. Fork
  lists read those (sidebar groups and Stave rows, LegacySidebar, Apps sidebar, palette,
  mobile PR watch); children and side chats follow their parent. Guests never receive tags;
  embeds cannot dispatch `thread.tag.set`; on a Squire thread it is Squire-only. Hidden threads
  raise no local notifications (upstream); approvals stay reachable by push and with the
  filter off. Per-project lists that read `useThreadShellsForProjectRefs` (complete on
  purpose: BranchToolbar worktree lookup, project-removal counts) filter rows with
  `useHiddenThreadKeys()`: LegacySidebar project rows and Squire scope setup. A tag-hidden
  Squire home thread redirects home, not to its Squire view.
- **Lockfile.** Regenerate `pnpm-lock.yaml` from main's lock (`git show <main>:pnpm-lock.yaml`,
  then `pnpm install --no-frozen-lockfile`), never from upstream's stage: upstream's lock
  reverts versions main already moved (here native `expo-app-metrics`, which changes the
  mobile fingerprint). Diff resolved versions against main's lock before committing.
- **Kiro app tools.** `acpLecturnAppToolDisposition` reads Kiro's MCP naming (`@lecturn/<tool>`
  title, `lecturn::<tool>` `tool_id` with `_meta.kiro.serverName`, request `_meta.kiro.toolId`)
  and fills a bare permission request from the `tool_call` under the same id.
- **Native child work (#28629).** `getNativeChildWork` is allowed for embeds on their own
  threads (`resolve: "threadId"`, like `getTurnItem`); app credentials stay denied.
- **OpenCode.** Steers repeat the fork system prompt, Squire and app instructions once each
  (`ActiveOpenCodeTurn` keeps them); Squire turns run without an agent on steers too. Text
  generation times out each operation at 3 minutes (upstream).
- **Clients.** Mobile #28789 draft rows take upstream's card layout inside the fork
  `GlassCard`; `ThreadFeed` keeps the fork tail-disclosure early return before #29545's motion
  capture. Sidebars (#26690) drop roving tabindex: lists `role=presentation`, rows
  `role=button tabIndex=0`; `SIDEBAR_TREE_PROPS` is gone (LegacySidebar too).

**Upstream changes taken in a Lecturn shape (sync to upstream 07846fca, Effect 4.1.2, alchemy
beta.85).** Checkpoint scope: 47 first-parent commits, #26833 (Effect 4.0.5 -> 4.1.2, alchemy
beta.84 -> beta.85, distilled rc.17 -> rc.18) plus its follow-up #29780 (idx 45) and 45 small
fixes. Fork-only code follows the same migration rules from now on:

- **Crypto.** `effect/Crypto` is gone: randomness is `effect/crypto/SecureRandom` (`uuidV4`,
  `uuidV7`, `ulid`, `randomBytes`), hashing `effect/crypto/Digest` (`digest(Digest.sha256, d)`).
  Ops are infallible, so drop `orDie`/`mapError`/`catchTags({ PlatformError })` around them; a
  bad size is a defect. `NodeServices.layer` no longer provides crypto: add `NodeCrypto.layer`
  (`@effect/platform-node/NodeCrypto`) beside it in every entry point and test layer that needs
  it. Typecheck finds the gap only where `R` is not cast away. Relay tests that also import
  `node:crypto` as `NodeCrypto` name the layer `NodeCryptoLayer`; Workers use
  `SecureRandom.layerWebCrypto` + `Digest.layerWebCrypto`.
- **Request URLs.** `HttpServerRequest.toURL` ignores `X-Forwarded-Proto`. Server code uses
  `apps/server/src/requestUrl.ts` (OAuth issuer, DPoP `htu`, pairing URLs behind Tailscale Serve
  or tunnels). The relay keeps `toURL`: on Workers `originalUrl` is the absolute public URL.
- **MCP.** Tool services are per request: the transport is `layerMcpTransport(registrations)`,
  and tests that call tools in process use `McpHttpServer.layerInProcessMcpServer` (with
  `McpInvocationContext` around the call) instead of `McpServer.McpServer.layer`.
- **Child processes.** `args` and `env` values are `CommandLine.Word` (`string | Redacted`):
  mocks compare `args.map(String)` and unwrap secrets with `Redacted.value`. Closing a
  ChildProcess scope ends stdin before the release SIGTERM, so fork code that needs the
  signal (`HeadlessToolHost` revoke) kills the handle explicitly, bounded by `forceKillAfter`.
- **Run-time semantics.** `Semaphore` is FIFO (4.0.5 let a running fiber barge), so on an
  in-memory test DB the fork sqlite writer interleaves statements of concurrent fibers (the
  production file DB keeps its barging fast path): a test that keeps a started worker alive
  across fixtures on one DB scopes each fixture (`DecisionWorker.test.ts`). Persisted
  KV entries gain a `<storeId>:` prefix; the only Effect KVS user is the rebuildable PR read
  cache. Upstream TestClock refresh tests need ~10% headroom for the fork's refresh jitter and
  a `shellEnvironment` stub in `ProviderHost` mocks.
- **Desktop bytecode (#29780).** `prepare-server-compile-cache.cjs` runs a runner file, never
  `electron -e`: `@effect/platform-node` passes `__filename` (`[eval]` under `-e`) to
  `createRequire`. The fork keeps its generic afterPack and upstream's Linux
  `linux-after-pack.ts`.
- **Carried #30513 (D16).** The beta.85 patches for `alchemy` (Artifacts.cached settles on
  failure) and `@alchemy.run/drizzle` (relative `out`) are carried ahead of their range
  position; without them the first relay deploy hangs at "Computing plan". Byte-identical to
  87f3d93dea, so the later merge of #30513 is clean.
- **Lockfile (D20).** Seed from main's lock as before, then make alchemy's transitive deps
  resolve exactly as upstream's lock (here `@effect/sql-d1` 4.1.1 and
  `@cloudflare/workers-types` 5.20261026.1, the versions upstream deployed with): the relay
  deploy path cannot be planned locally, so it must not pick newer transitive versions.
- **Alchemy state store (D19).** The first beta.85 deploy upgrades the account's
  `alchemy-state-store` v7 -> v8 in place, one way. Afterwards beta.84 checkouts cannot deploy
  any relay stage (`dev-nurozen`, `stripe-sandbox` included; 409); never revert to beta.84.

**Upstream changes taken in a Lecturn shape (sync to upstream 57ca5ccb).** 219 first-parent
commits up to the `.repos` Effect sync #30481, which starts the next checkpoint.

- **Server migrations (D20).** Upstream 78 (`DropOrchestrationEventCorrelationIndex`) and 79
  (`DelegatedRecoveryIndexes`) run as fork 97 and 98; the files keep upstream's numbers. 97 is
  `DROP INDEX IF EXISTS`; 98 runs only when its first index is missing (upstream's
  `CREATE INDEX` has no `IF NOT EXISTS`). `Migrations.test.ts` runs both on a database at 96.
- **Event pruning (#29806, D23).** Upstream deletes events older than a day once the
  projections cover them. That is one-way on user databases and makes a downgrade lossy, so it
  ships behind `LECTURN_PRUNE_COVERED_EVENTS` (env only, default off). Off runs the fork's
  earlier compaction (superseded events only) verbatim as `compactSupersededEvents` with
  `CompactionFloor.pullRequestLinkFloor`, and writes no pruned-through mark, so `ws.ts` replay
  behaves as before. One difference from main with the switch off is upstream's: `lecturn
  doctor` no longer refuses on invalid projections, and deletes the same superseded events the
  running server deletes every 6 hours. On runs upstream's pruning capped by
  `CompactionFloor.eventFloor` = min (decision ingestion cursor, active Squire cursor, live
  Stave lifecycle tail cursor; doctor always keeps the Stave cursor; a pass past the cursor of a
  tail that is not live logs a warning); threads in Lecturn App projects keep their newest
  history event. Upstream tests that assume covered pruning opt in with `PruneCoveredEvents`;
  the fork's pre-merge compaction tests run unchanged against the default; fork tests that seed
  raw events for the on path seed the prune mark a day old and the decision cursor.
  `layerSquire.layerDatabaseStorage` builds `Layer.fresh(ProjectionMaintenance.layer)`: the
  layer is memoized and the runtime's floorless instance builds first.
- **Thread links (#26290, #29815, D17/D24).** Copied links use `DEFAULT_HOSTED_APP_URL`
  (`https://lecturn.cloudgatherer.net`, web through `configuredHostedAppUrl()`) and the
  `lecturn-thread:` scheme. `HOSTED_APP_HOST` in `app.config.ts` and the native `hasThreadLink`
  hosts (Kotlin and Swift) must equal it (`app.config.test.ts` checks all three). The Apple
  association lists team `BA887884R2` with `com.cloudgatherer.lecturn{,.preview,.dev}`;
  `assetlinks.json` stays `[]` and the Android intent filter `autoVerify: false` until Lecturn's
  signing fingerprints are added (human.md). Never ship upstream's `ARK85ZXQ4Z` or its fingerprints. The
  `/threads/$environmentId/$threadId` route only redirects to `/$environmentId/$threadId`, so
  pairing, guest, embed and side-chat gates still apply. The translated base shows
  `data-lecturn-context-fragment`; the wire attribute stays `data-t3-context-fragment` in
  Kotlin and Swift too.
- **Star prompt (#29922, #29987, D18).** On top of #204: the star and check RPCs, the link and
  the fallback name `Nurozen/lecturn`; an unavailable check skips without dismissing (#28364);
  an embed never counts prompts, asks or throws confetti (`isEmbedLocation`).
- **Android dictation (#26734, D19).** `apps/mobile/modules/lecturn-voice-transcription` is an
  Android-only local Expo module (no `package.json`, autolinked from `modules/`): package
  `expo.modules.lecturnvoicetranscription`, class `LecturnVoiceTranscriptionModule`, JS name
  `LecturnVoiceTranscription`, gradle group `com.cloudgatherer.voicetranscription`.
- **Managed policy (#29862, #29911, #29915, D21).** The ADMX uses `SUPPORTED_Lecturn`, the
  Remote checkbox names `lecturn.cloudgatherer.net`, and the Updates help says a feed URL covers
  the desktop app now (including remote updates of a desktop-hosted server, which run the desktop
  updater) and `lecturn update` and background service updates once Lecturn publishes CLI release
  archives (both refuse until then), as `docs/user/managed-policy.md` does.
  Without a feed URL, updates use `LECTURN_RELEASE_BASE_URL`, else `Nurozen/lecturn` releases.
  Copilot stays in the driver list.
- **`.repos` (#30472, D22).** The sync script is taken but not run; `.repos` stays as on main
  until the #30481 checkpoint.
- **Lockfile.** From main's lock as before. A range-bumped dep is pinned to upstream's locked
  version, not the newest (`@anthropic-ai/claude-agent-sdk` 0.3.284); if pnpm rehashes a
  patched alchemy package's peer id with identical deps, restore main's id.
- **Sidebar and composer.** #26495: the boring sidebar's New thread and Cmd+N open the project
  picker when there are several projects; only `legacySidebarEnabled` starts in the current
  project. #30275's strip permissions menu stays redesign-only (`permissionsInContextStrip`);
  #26415's compact `ModelListRow` (check beside the name, jump key after the star) is
  redesign-only; the Lecturn look keeps the trailing check column and the key before the star.
- **Relay ingress repair (#27961).** The ready-check is gateway-aware: a gateway allocation
  matches the ingress rule by `originRequest.httpHostHeader`, then first-match on that rule's
  origin hostname; otherwise every gateway reconnect rewrites ingress. Each reconnect now reads
  the tunnel configuration (Tunnel Read on the relay token). A gateway rule pointing at a stale
  origin hostname is not detected.
- **Agent session scanner (#23690).** Fork identity rules move into `readGitIdentities`
  (commondir identity for `gitdir:` pointers; an existing but unreadable commondir counts as a
  worktree). Tests that pass the `cat` deadline with `TestClock` wait for the readable reads
  first (`processRunner` override), or the clock kills them too.
- **Upstream test deletions.** `assetUrls.test.ts` moved verbatim to client-runtime
  `state/assets.test.ts` (#29741). `TurnItemCompaction.test.ts` is restored: it is the
  oracle for the default (off) compaction path.

**Vendored `.repos` reference sync (#30481, sync to upstream 43bf0bab).** A checkpoint of its
own. `.repos/` is always upstream's tree, byte for byte: the fork never edits it, so take the
incoming tree and check the tree id against the target (here `.repos/effect-smol` became
`.repos/effect` at Effect 4.1.2, and `.repos/alchemy-effect` moved to 2.0.0-beta.85, the
versions in the fork's catalog). This includes upstream's two gitlinks under
`.repos/alchemy-effect/submodules/` with no root `.gitmodules` (the checkout post-step warns;
the job still passes), its relative symlinks, and the tracked fixture `node_modules` under
`.repos/alchemy-effect/packages/cloudflare-runtime/` (prune only untracked `node_modules`).
`sync:repos` is not run by the sync. Nothing imports from `.repos`. Workspace globs, every
formatter, linter and test project, and every pattern-based CI sparse checkout exclude it; full
checkouts, Metro's file crawl and the EAS project archive still carry it (cost only). A rename
needs only the `AGENTS.md` pointer and `scripts/lib/reference-repos.ts`.

**Upstream changes taken in a Lecturn shape (sync to upstream 34701646).** 69 first-parent
commits after the `.repos` checkpoint.

- **Relay migrations and patches (#30513, #31016, D27).** `patches/alchemy@*` and
  `patches/@alchemy.run__test@*` exist once each, byte-identical to upstream's. Drizzle moved
  to released 1.0.0-rc.5, which carries the fix, so `@alchemy.run__drizzle` is dropped. Relay
  snapshots are rc.5 base/diff (v9): convert or regenerate them with `drizzle-kit up`/generate
  on the fork chain, never copy upstream's `snapshot.json` (fork ids and prevIds differ; a
  leftover v8 snapshot makes `RelaySchema` update). `migration.sql` stays byte-identical, and
  `generate` must report no changes. `strictPeerDependencies` is on: a later fork dependency
  satisfies its peers or gets a commented `peerDependencyRules` entry.
- **tsgo (#31028, #31111, D28/D29).** Every package, fork-only ones included
  (`packages/embed`, `examples/embed-host`, `infra/auth-email`, `oxlint-plugin-lecturn`),
  typechecks with `effect-tsgo tsrs --noEmit`; check them one by one, since the root task stops
  at the first failure. Effect rules (mobile too) are fixed in code, not switched off; a renamed
  rule renames fork directives the same way (`preferSchemaOverJson` -> `globalJsonInEffect`).
  `typescript` left the catalog; only `apps/marketing` keeps its own. Knip no longer reads a
  tsconfig on its own, so `infra/auth-email` sets `"typescript": true` in `knip.jsonc` for its
  Workers `types`. The filtered auth-email deploy install still links root devDependencies.
- **Signing (#30474, #30501, #30523, #30529, #30540, D30).** Formats are frozen to main's: same
  algorithms, headers, claims, key encodings, `lecturn-*` typ strings, HMAC inputs and secret
  names (`SigningCompatibility.test.ts` in the relay and `signingCompatibility.test.ts` in the
  server re-mint main's tokens byte for byte). The crypto helpers are Effects now:
  `constantTimeEquals`, `verifyWebhookSignature`, `decodeRelayJwt`, the desktop bootstrap and
  APNs job helpers, and `PayloadSigner.verify`. Yield them; a bare call is a truthy object, and
  the fork's Squire webhook check let every request through that way until it was yielded
  (`SquireTriggers.test.ts` pins it). Typecheck misses this, so sweep callers each sync. effect/jose
  `Jwt.decodeUnverified` rejects alg `none`: fake Clerk tokens in tests are RS256-shaped.
  The two golden-vector tests use `node:crypto` and jose-shaped constants on purpose, to model
  main's output, so they carry a `nodeBuiltinImport` exemption (server: file-level; relay: on
  its one import). Keep it there; production signers stay on effect/crypto.
- **Mobile layout (#26741 to #30500, D31, D35).** Fork screens ride on upstream's
  AppBar/Inspector/ScreenContent: Home keeps `ArcaneBackdrop` inside `ScreenContent` (first
  child of the card's inner view; the Android card is opaque); the Apps tab uses `AppBar` +
  `WorkspaceBrandTitle` in `WorkspaceAppBarScope` (`WorkspaceRootScreen.android`,
  `AndroidWorkspaceSidebar.android`, `AppsToolbar.android`; empty detail "Select an app");
  `NewTaskDraftScreen` and thread headers take the sidebar toggle from `PaneContext` (no
  `sidebar` prop); Keyboard settings uses `SettingsScreen`. Theme: upstream's selected-row
  visibility rule is kept; the Android dark grouped-card lift skips the default palette.
  Squire, SquireRoom, Decisions, Contextual, PR watch and App threads use
  `pageRoute({ header: "solid" })`; `NativeHeaderPage` is a thin wrapper that draws their one
  `AppBar` on both platforms (iOS writes the route's bar, Android draws it in-tree with the
  sidebar toggle) above every branch, loading and guards included (D37, rewritten by D51).
  `WorkspaceEmptyDetail` keeps upstream's card on ScreenContent's default (sheet) surface, not
  `surface="screen"` (the darkest tone, a slab beside the tablet sidebar; cf. #203).
- **Versions (D32).** Upstream's "prepare v0.1.7" is not taken; the 0.0.x track stays.
- **`request_secret` (#30256, #30257, D33).** Taken for normal threads. Guests cannot answer
  (`secretsAnswerRequest` needs operate scope), embeds and app sessions cannot (absent from
  `APP_RPC_RULES`, deny by default), and Squire credentials cannot list or call the tool.
  `agentContextBudget.json` is regenerated with the test, never hand-merged.
- **MCP Apps and images (#29803, #30389, D34).** Claude `mcp__server__tool` calls render app
  cards; Lecturn's own server (`mcp__lecturn__`, not upstream's `mcp__t3-code__`) is skipped
  there. `provider-core` `mcpToolResultOutput` is the one fold per layer: Lecturn `_meta`
  results keep their MCP shape, others go through shared `mcpToolResultOutput` (images beside
  structured content). #30511's reported models are subsumed by
  `mergeClaudeRuntimeModelCatalog`; upstream's probe grace stays, `claudeReportedModels` unwired.
- **Web Connect (#26464).** Multi-account call sites use
  `useCloudLinkController(environmentId, { accountId, onSelectAccount })`; the fork link state
  (`primaryCloudPublisherAtom`, lazy `linkEnvironment` import, connected-generation refresh)
  lives in `cloud/cloudLinkState.ts`. The primary environment shows "Manage relay"; a saved
  service shows `CloudLinkRow` inline.
- **Evals.** New upstream eval tests use the fork tool names (`mcp__lecturn__*`); only the
  captured-template tests keep upstream's prefixes, which `run.ts` maps.
- **Test env names.** Upstream names its mobile test platform variable `T3_MOBILE_TEST_PLATFORM`,
  outside its `T3CODE_` scrub list. The fork name `LECTURN_MOBILE_TEST_PLATFORM` matches the
  `LECTURN_` scrub in `packages/shared/src/testing/providerEnv.ts`, so it is on that file's keep
  list; add any later swept test variable there too. Run mobile tests through the package's
  `test` script: it chains an Android-platform pass over two files that a direct `vp test run`
  call skips.
- **Usage-limit auto-resume (#29838).** The resume is agent-created now. `SquireCommandHook`
  (`allowedUsageLimitResume`) allows it on Squire-marked threads when it has
  `usageLimitContinuationOfRunId`, `creationSource` `server`, dispatch mode
  `start_immediately`, no `modelSelection`, and a message id outside `message:squire:`; the
  orchestrator still requires the armed latest limited run. A failed or refused recovery
  command waits 30 s, doubling to 5 min, per command id, not every tick and not forever.
- **Claude MCP Apps (#29803).** App capture skips every `mcp__lecturn__` tool. Upstream's
  forged-app strip skips a Lecturn tool only when `mcpServerStatus` has exactly one `lecturn`
  entry, connected, at the URL this process registered (source `dynamic` when reported), and
  that tool is a unique match listed by it, with no other server's prefix overlapping
  `mcp__lecturn__` (`lecturn_`, `lecturn.`, `lecturn__x`); otherwise the reference is stripped.
  In Claude Code 2.1.332 Lecturn's `setMcpServers` entry replaces a user-, local- or
  project-scope `lecturn` (such as one added from the Connections MCP URL toast), and
  `mcp__lecturn__*` calls then reach Lecturn's server; the rule does not rely on that.

**Upstream changes taken in a Lecturn shape (sync to upstream 4a94658a).** 54 first-parent
commits after 34701646.

- **Typed-error rules (#31216, #31217, #31218, D41).** `processEnvInEffect`,
  `effectTryWithoutCatch`, `preferSchemaTaggedError` and `extendsNativeError` are `error` as
  upstream has them, and fork code is migrated, not switched off. Error tags and messages are
  the stable surface: a migrated class keeps its old name as `_tag`, keeps its message (a
  `message` field or a `get message()`), and keeps fields that reach a client, a log or a test.
  A `Schema.TaggedError` takes one props object; `instanceof` readers become `Schema.is` guards.
  `name` becomes the tag and `String(error)` reads `Tag: message`. Env reads in Effect go
  through `HostProcess.Environment` (the live `process.env` by default), still at call time.
  The relay Worker reads env only through Effect `Config`; nothing it imports may reach
  `HostProcess`. After such a refactor, sweep every fork caller of a changed helper for bare
  use (condition, template, `await`), old-shape constructors and `catchAll`/`orElseSucceed`
  around a check: typecheck misses them.
- **Allowed disables.** `examples/embed-host` `liveMcp.ts` and `tools/counter-mcp.ts` keep
  their `RpcError` sentinels as native errors with a next-line `extendsNativeError` disable
  (no Effect runtime there), as upstream does in `documentTextWorker.ts` (D47). `@lecturn/embed`
  `EmbedViewError`/`SidecarError` are `Schema.TaggedError` with props-object constructors;
  `name`, `reason`, `message`, `exitCode` and `instanceof` stay as they were.
- **`/clear` and fresh sessions (#30323, #30325, #30326, D42).** Web: `/clear` needs the
  `fresh-session` control in `chatViewControls.ts` (not in `SQUIRE_THREAD_CONTROLS`), plus
  operate scope, like `/compact`. Mobile: `/clear` needs the `compact` route control, and a typed
  `/clear` on a Squire home thread stays plain text. Server: `SquireCommandHook` refuses a
  non-Squire `message.dispatch` with `freshContext` on a Squire-marked thread, since it releases
  the provider session like the Squire-only `provider-session.detach`; this also covers a
  scheduled fresh-session run bound to one. App, embed and guest threads follow upstream.
- **Side chats (#31114, #31709, D43).** Mobile `/side` needs the `agents` route control and is
  refused on a Squire home thread (`resolveThreadRouteControls` checks the typed command). The
  server keeps the app-project, guest and embed refusals.
- **Secret-provider credentials (#31652, #31403, #31226, D44).** Simlock, Antigravity and
  OpenCode settings take secret references; the Simlock pool stays inert (D7).
- **Android live transcription (#31300, D45).** Upstream's Kotlin files live in
  `apps/mobile/modules/lecturn-voice-transcription` with package
  `expo.modules.lecturnvoicetranscription`; `patches/expo-audio@58.0.9.patch` follows
  upstream. It changes the native fingerprint (store build).
- **Ultracode (#27034, #30781, D46).** The model picker row and composer chips keep the Lecturn
  classes; Ultracode adds only its trigger icon and footer toggle.
- **Migration 080.** Upstream 80 (`ScheduledTaskThreadMode`) runs as fork id 99; the file keeps
  upstream's number, and a guard skips it when `scheduled_tasks.thread_mode` already exists.
- **Sidebar markers.** `SidebarListMarkers.tsx` stays deleted; upstream marker fixes go to
  `SidebarDragBoundary` in `sidebar/SidebarDragScope.tsx` when they apply.
- **Local SwiftLint.** Without Xcode, `vp run lint:mobile` needs
  `TOOLCHAIN_DIR=/Library/Developer/CommandLineTools`; `vp` strips `DYLD_FRAMEWORK_PATH`.

**Upstream changes taken in a Lecturn shape (sync to upstream fb9f1c6f).** 14 first-parent
commits after 4a94658a: the mobile shell refactor and environment dictation.

- **Mobile shell contract (D51).** Every route takes an upstream preset (`pageRoute`,
  `sheetRoute`, `modalRoute`, `immersiveRoute`) in `Stack.tsx`; no raw header options or fork
  header constants. A screen draws one `AppBar` (or `SheetHeader` in a sheet); `embedded` is for
  the workspace shell only. The Android navigator hides every native header. Workspace code
  lives in `features/layout/workspace` (fork tabs, `WORKSPACE_TABS` order, `WorkspaceExtraTab`,
  Apps and Usage tabs). Lecturn Apps keeps `AppsToolbar.android` as a typed `AppBar`; Usage puts
  its environment filter in an `AppBar` menu; Pulls keeps the transparent scroll surface for
  `ArcaneBackdrop`. Home's account grouping lives in `buildHomeListFilterMenuItems`
  (`accountSections`/`accountAttention`), shared by Home and the thread sidebar. Fork sheets keep
  the iOS corner radius 30 inside `sheetRoute`, except those main left at the system radius
  (`iosSystemCorners`: thread settings pickers, PR files, Add Environment). Fork pages open threads through
  `useOpenThreadOverPage` -> `useOpenWorkspaceDetail`. The tablet stack keeps #200's fixed
  `workspace` screen key (`createWorkspaceStackNavigator.android`).
- **Thread bar (D51).** One typed `AppBar` on both platforms: a Files action ("Open files"/
  "Close files"), menus "Git controls" (with "Merge back to source", gated by `merge-back`),
  "Terminal", and "Thread actions" (Squire details, Decisions, Fork thread, Track/Stop
  tracking) built in `ThreadRouteScreen` from `threadRouteHeaderActions`. `ThreadHeader` gates
  git, files and terminal with `controls`. No native header items or Android-only fork button
  or tracking menu remain.
- **FlatList scroll views (D62).** React Native's `FlatList` calls `renderScrollComponent` as a
  function inside a class render, so the compiled `NativeScrollView` throws "Invalid hook call"
  there. Upstream `162f81fd05` passed it on Android too (Review's Changed files, PR Reviewers); those
  use `renderNativeScrollView`, pinned by `NativeScrollViewMarker.test.tsx`. `LegendList` takes
  the component. Upstream drops `FlatList` later (#34513): take that and delete the helper.
- **iPadOS 18-25 sidebar search (D55).** Upstream's native stacked search bar
  (`WorkspaceListHeader`) replaces the fork's GlassCard field: a `UISearchBar` cannot take the
  glass card. Restore a glass look only if the captures show it breaks the Lecturn look.
- **Dictation (D52, D56).** Off until the user grants audio to one environment (web/desktop);
  mobile stays on-device by default; transcript cleanup is a separate grant, off by default.
  Model and detector downloads use upstream's hosts verbatim and start only from a button.
  iOS native files live in `apps/mobile/modules/lecturn-voice-transcription/ios` (pod
  `LecturnVoiceTranscription`, class `LecturnVoiceTranscriptionModule`, JS name
  `LecturnVoiceTranscription`); never re-add `t3-voice-transcription`. Web: dictation is the
  `dictation` ChatViewControl (denied on Squire home) and embeds get no destination.
  Server: `/api/voice/*`, `/ws/voice` and the media WebSocket ticket are refused to app and embed
  sessions only by the `appHttpAuthorization` path allowlist (embed tokens hold
  `orchestration:operate`); keep them out of `ROUTES_BY_SUBJECT` (pinned by
  `appAuthorization.test.ts`). Fork text generation providers (Copilot, Scripted) implement or
  refuse every new `ProviderTextGeneration` op; Copilot appends a JSON-key line where upstream
  relies on a schema flag.
- **Grant owner (D57).** Web and mobile store the owning Connect account with the audio grant
  and drop it when the environment's owner differs or cannot be determined (a direct
  environment has none); mobile then records on-device. Mobile re-checks at dispatch, after
  native decoding (`activeVoiceGrantAtom` in `voiceDestination.ts`). Web re-checks the owner on
  every send too: `bindAudioGrant` takes an owner lookup read from the atom registry at call
  time, used by streaming, upload and cleanup (upstream checks only the stored grant).
- **Squire home dictation (D58).** Mobile keeps main's on-device mic there; the
  `environment-dictation` route control (denied in `SQUIRE_THREAD_CONTROLS`) is what lets a
  composer use the chosen environment; `dictationStaysOnDevice` also keeps a home thread on the
  device until its environment's config is known.
- **Secret references (D53).** A secret request answered with a provider reference uses the
  same `secrets.answerRequest` RPC and D33 gates (operate scope, absent from `APP_RPC_RULES`,
  no Squire tool); removing a provider unsets only the fields its dialog lists.
  `secretProviderUses` covers every group in `SECRET_PROVIDER_USE_GROUPS`, Simlock hosts included
  (upstream omits them); its test derives the groups that hold references from `ServerSettings`.
- **Native speech workers.** `speech/native.ts` spawns both workers with the server's
  environment minus `LECTURN_*`, provider prefixes and credential-named variables (upstream
  passes all of `process.env`); loader, GPU, temp, `TRANSCRIBE_*` and packaging variables pass.
- **Locked versions (D54).** Packages the range adds resolve to upstream's locked versions
  (koffi 3.3.6), taken verbatim from upstream's lock, with no override.
- **Citation editor.** `AssistantCitationCommentEditor` takes upstream's `AssistantCitation`
  and `RefObject`; fork note editors (`NotesPanel`, `ThreadNoteSelectionEditor`) pass real
  citations.
- **Swept test literals.** An upstream test with a multi-word "T3 Code" literal can be swept to
  "Lecturn" in the expectation but "Lecturn Code" in the input; check new tests after the sweep.

**Upstream changes taken in a Lecturn shape (sync to upstream 240446e2).** 167 first-parent
commits after fb9f1c6f: Nitro lexer, commit batching, tool-call visibility, marketing SEO.

- **Nitro modules (D65).** Fork Nitro modules use `lecturn<name>` for the C++ namespace and
  Android lib, `Lecturn<Name>Native` for the pod, and `com.margelo.nitro.lecturn<name>`.
  Regenerate `nitrogen/generated` with `generate:nitro` (never translate or hand-edit it) and
  compare it with upstream's after name mapping. Git rename detection can drop a new upstream
  file into a sibling `lecturn-*` module (the `Package.kt` landed in `lecturn-terminal`).
- **Android notification icon.** When upstream moves the icon into `AgentNotifications.base()`,
  keep the fork's `notification_icon` lookup; the fork ships no `agent_activity_mark`.
- **Commit batching (D66).** `LECTURN_PROVIDER_COMMIT_BATCHING` defaults on. Fork writers go
  through `EventSink.write`/`commit*`, which wait on the batch barrier; a fork hook added to
  `RunExecutionService`'s provider `process` path runs inside the shared transaction and must
  not wait on another fiber's `EventSink` write (deadlock). Decisions read the committed log;
  `FoundationPersistence.test.ts` pins once-in-order delivery and rollback of a failed snapshot.
- **Tool-call visibility (D67).** Default `showAll`. `workEntryHiddenByToolCallVisibility`
  keeps Lecturn App rows (`isAppToolSource`) only; built-in tools hide as upstream's do. Web
  (`workEntryKeptByToolCallVisibility`) and mobile (`activityKeptByToolCallVisibility`) also
  keep app rows and every `approval_request` row in zen. Secret, link, MCP app, HTML render,
  Squire and Decision cards are not hideable rows. No `squire_*` tool row renders as more than
  a plain tool line, so those hide too.
- **Squire quiet runs (D72).** Web derives `quietRunIds` (and anything else read from raw tool
  rows) from the unfiltered `timelineEntries`, as mobile's `ThreadFeed` reads the raw feed;
  hiding tool calls must not drop the `squire_stay_quiet` signal with its row.
- **Evals.** `threads-vs-tasks.ndjson` had kept upstream's `t3_*` tool names; all its cases now use
  `lecturn_*` and `lecturn-thread://`, like the other case files.
- **MCP `mcp:` hint (D72).** `threadNotFound` takes the caller's scope and names an `mcp:<uuid>`
  thread only when an app caller's project reaches it.
- **Usage-limit rows (D71).** The shared thread atom drops usage-limit failure rows because the
  recovery card replaces them, so the card renders wherever the rows are dropped. On a mobile
  Squire home (`usage-limits` denied) it is read-only: reason and reset time, no Resume, Snooze
  or Wake. The web banner is not gated; the guest page keeps the rows.
- **Antigravity identity (D68).** agy 1.5.1+ gets `lecturn`/`Lecturn`; older versions keep `zed`.
- **Marketing (D69).** `seo.ts` and `llms.txt.ts` state Lecturn facts only (host
  `lecturn.cloudgatherer.net`, maintained by Cloud Gatherer Labs LLC, MIT); no offers, store,
  npm, Discord or copycat text. The footer credits T3 Code. No fork workflow deploys
  `apps/marketing`; `web-production.yml` deploys `apps/web` only.
- **Release CI (D70).** `release.yml` takes only `compression-level: 0`: the fork builds the
  CLI after the desktop artifact (notarization waits inline), publishes the full `lecturn`
  package, has no bundle job and attaches no APK. Watch for upstream steps auto-merged into
  fork jobs. `release-desktop.yml` stays deleted.
- **Server shapes.** `htmlRender/publicProxy.ts` is fork-shaped (`socksProxy(resolve)` with
  `publicProxy`/`offlineProxy`): port upstream proxy changes into the factory.
  `CodexTextGeneration.ts` and `ws.ts` conflict as whole-file layout: rebuild from the fork
  side and apply `git diff <base> <target> -- <file>` hunk by hunk.
- **Web.** Sidebar drag fixes land in `sidebar/SidebarDragScope.tsx` (`Sidebar.tsx` has no
  `DndContext`). The classic `SettingsRow` description stays `max-w-xl`; the 200-character
  lint cap assumes upstream's wider column, so classic text may wrap to three lines.
- **Mobile.** `deriveThreadFeedPresentation` keeps the fork's `importedFrom` before `cache`;
  upstream tests calling it positionally need a `null` there.
- **Lockfile.** After a fresh resolve, pin new transitives to upstream's locked versions by
  editing the lock, then `pnpm install --frozen-lockfile`.

**Upstream changes taken in a Lecturn shape (sync to upstream 357fb754).** 121 first-parent
commits after 240446e2: cloud dictation, Labs cleanup, CLI install offer, iOS socket compression.

- **Cloud dictation off (D73).** `LECTURN_CLOUD_DICTATION` (Effect Config, on only for `1`/`true`)
  sets `ServerConfig.cloudDictationEnabled`. Off: no `cloudVoiceTranscription` capability; the
  four cloud speech routes answer 404 before a body or key is read (`transcribeCloud` in
  `EnvironmentVoiceBodyLimit` by `endpoint.identifier`, key save via `handleRaw`). Settings
  refuses new `voice-cloud-*` values (the redacted marker passes only over a saved value),
  `materializeSettingsSecrets` blanks `cloudSpeechCredentials`, and removing a secret provider
  leaves saved cloud speech references as they were. Web gates: `useVoiceTranscriptionDestination`
  (`cloudRefused` unless the config advertises the capability), `secretProviderUses(..., {
  cloudVoice })`, the `cloudVoiceOnly` search flag and `VoiceSettingsPanel`'s capability check.
  Mobile: `activeVoiceGrantAtom` honors a stored cloud grant only with the capability. Keep every
  gate when upstream edits voice settings.
- **Labs cleanup (D74, #33131).** Plan mode, the context window meter and the tool-call setting
  move are taken on web, desktop and mobile; server `interactionMode` stays, plan cards render,
  and a thread left in plan mode moves to build on its next send. Stored `planModeEnabled` /
  `contextWindowMeterEnabled` keys still decode. Imports start in the default mode. Labs keeps
  `LegacyFeaturesSection` (legacy sidebar only) and the `legacy-features` moved anchor.
- **Prompt suggestions (#28047, D80).** Never for Squire, side chats or Lecturn App projects.
  Server: `ProviderSessionManager.promptSuggestionsFor` is asked per turn through the adapter's
  `promptSuggestionsAllowed`, because Codex threads share one session. Web: `ChatView`
  `promptSuggestionAllowed`; add new restricted thread kinds in both.
- **HTML `path` source (D81, #32833).** A locked (Squire) caller may not pass `path`: the html
  toolkit refuses it and `HtmlRender.publish`/`preview` refuse it again before reading.
- **CLI install (D76).** Command `lecturn`, home `~/.lecturn`, `LECTURN_INSTALL_BIN_DIR`. The
  `cli/install.ts` offer stays inert (no npm launcher); hints and the web install commands use
  `Nurozen/lecturn` `scripts/install.{sh,ps1}` (D78), never `t3.codes`, and never replace
  another program's `lecturn`.
- **iOS socket compression (D77).** `modules/lecturn-web-socket`, pod/module `LecturnWebSocket`,
  class `LecturnWebSocketModule`; JS falls back to the stock socket when the binary lacks it.
  Git rename detection can put an upstream `t3-X` hunk in the wrong `lecturn-Y` twin (a
  composer-editor `build.gradle` hunk landed in review-diff): check every module file against
  its upstream path, not only the conflicted ones.
- **Desktop launch CI (D79, #33146).** Not wired into `ci.yml`, and `ci-changes.cjs`
  `desktop_launch` forces no Build, until a Lecturn fixture replaces
  `scripts/fixtures/desktop-launch/statev2.sqlite`. Web icons come from
  `export-lecturn-icons.ts` (never upstream's T3 PNGs, #30420).
- **Composer.** Only `/fork` is a standalone slash command; other lone slash text sends as a
  message. Sidebar context drag outside the reorder scope goes through
  `SidebarContextDragList`; reorder-locked scopes use `SidebarDragScope` `contextOnly`.
- **Fixtures and deps.** New upstream replay fixtures use `<lecturn_instructions>` in
  registry/codex transcripts. `apps/mobile/deps/README.md` names the external enriched-markdown
  fork (`fork/t3-mobile`, `t3-fork.json`, `pack-t3.mjs`, `-t3.N` tarballs): keep verbatim.

**Upstream changes taken in a Lecturn shape (sync to upstream 33db45ef).** 70 first-parent
commits after 357fb754: Welcome page, text generators, MCP app sign-in, native DPoP, platform UI
files, Legend List 3.7.2.

- **Text generators (D86, D94, D97, #33147).** `server.listTextGeneratorModels` needs
  `settings:write`, and also `providers:manage` when it carries `config` (shared
  `clientRpcRequiredScopes`, so client and server agree). A redacted key is reused only while
  `kind` and `baseUrl` equal the saved ones; upstream sends the saved key to any URL, and its test
  asserted that. The RPC stays out of `APP_RPC_RULES`, and `filterServerSettingsForSubject`
  blanks `textGenerators` for app and embed sessions. `TextGeneration.ts` `resolveSelected` serves
  Contextual, Squire and workflow summaries from a generator; Decisions stay on `resolveInstance`
  and review guides fall back to a coding agent. D97: settings writes follow the same key rule
  (`movesSavedTextGeneratorKey` in `settingsSecrets.ts`, shared by `TextGenerators.ts` and
  `ensureSavedKeysStay` in `serverSettings.ts`), also when an older client echoes a secret
  reference as the marker. The refusal travels in the fork-only `ServerSettingsError.detail`.
- **Use in another app (D87, #33196).** Hosted approval: see D99a and D99c below. Approval codes
  are one-use, 5 minutes, bound to one level, and refused to app and embed sessions. Copy says "Lecturn" and shows only the
  environment's own Connect URL. Open the dialog through `mcp/useInAnotherAppState.ts`, never from
  the dialog file, so Clerk stays out of the command palette.
- **Connect turn-on.** The server decides who may turn it on: `linkableHere` (`cloud/http.ts`) needs
  `relay:configure` and `relay:write`. It signs its own loopback address (`cloud/CloudLink.ts`),
  never the caller's, so a browser or an SSH port may ask too. The old `localBrowser` input is gone.
- **Welcome page (D88, #33209).** `WelcomePage.tsx` replaces the setup wizard and carries the
  fork's phone-local sign-in: keep `PhoneAuthControls`, `PhoneAuthTerminal` and the `phoneLocal`
  branch when upstream edits `AgentInstallTerminal`. `AppShell.tsx` hides the sidebar on
  `/welcome`. `onboardingCompletedAt` still decides who sees it. The phone QR is the public
  TestFlight link.
- **Native DPoP (D89, #31998).** Types are `LecturnDpopKeys` in `lecturn-native-controls`; the
  storage key stays `lecturn.cloud.dpop-proof-key` in the same format, so nobody is signed out.
- **Cursor Origin (D90, #33093).** `OriginCli.ts` must not import undici statically: that breaks
  the CLI executable. Upstream's own fix (#33483) arrived with 5c97adaf.
- **Legend List (D91, #28125).** Upstream dropped the whole patch. The fork keeps one web-only part
  of it (`react.js`, `react.mjs`): at most 8 measuring passes per commit chain, because short
  messages after a tall one otherwise mount one row per nested commit until React unmounts the list
  (`MessagesTimeline.browser.test.tsx`, two window heights). iOS lists under a bar use
  `contentInsetAdjustmentBehavior="never"` with `contentInset.top`. One fork rule stays:
  `isThreadFeedTailDisclosure` keeps the end pinned when the last disclosure opens.
- **Android feed inset (#33611).** Same as upstream since 5c97adaf. Upstream's 33db45ef hid the
  end of every Android thread behind the composer, because Legend List 3.7.2 subtracts a `contentInset` our
  keyboard-controller patch never adds to its report. So `ThreadFeed.tsx` passes no `contentInset`
  on Android, `deriveThreadFeedInitialContentInset` is gone and `scrollsChildToFocus` is false.
  "feed end inset" in `ThreadDetailScreen.test.tsx`
  is the fork's test; run it after every Legend List or keyboard-controller bump.
- **iOS thread shorter than the screen.** Such a thread rests at a negative offset. `ThreadFeed.tsx`
  passes `adjustedStartInsetCompensation` with `contentInset.top` on iOS; without it
  keyboard-controller moves the thread to offset 0 on `keyboardWillHide` (opening a header menu
  sends it) or when the composer changes height, and an 81 pt gap stays above the composer. Shown
  by 1.23.0, whose rounding skips an early write that hid it. Upstream lacks it at ce3508cb.
- **Browser tests and 304 answers.** `answerBrowserTestsWithout304` in `apps/web/vite.config.ts` is
  fork-only. Without it Chromium 156 can end the run with "Browser connection was closed".
- **Model chip icons (#31207).** `sync:chip-icons` draws Claude from `CLAUDE_EMBLEM` and adds
  `githubCopilot`. After a merge that touches `assets/context-chip-icons`, rerun it instead of
  taking upstream's `provider-claudeAgent.png`.
- **Marketing locales (D92, #33155).** Pages under `pages/[...locale]` are the fork's pages with
  upstream's locale wiring. A new upstream string needs a Lecturn version in all nine
  `i18n/*.ts` files, or removal. `vercel.ts` stays the fork's.
- **Windows payload (D93).** Run `scripts/check-windows-payload.ts` after dependency or server
  chunk changes and compare it with `WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT`.
- **Agent Activity widget (#21163).** One widget per device, several Connect accounts: publish
  only `combineAgentActivityWidgetSources` over `widgetSources` in `remoteRegistration.ts`.
- **Relay.** `projectThreadAwarenessV2` returns null for Squire threads before it reads
  `pendingSubagentRequest`.
- **Sidebar and composer.** `LegacySidebar` and the Apps sidebar pass
  `previewFocus`/`previewOpen`; repeat upstream shortcut-context changes there. Keep
  `SidebarDragScope`'s bag, ref and item list stable and run the `renders` project after sidebar
  merges. `getFallbackThreadIdAfterDelete` skips Squire threads. Model mentions appear only where
  the view allows `model-picker`. `ProviderInstanceIcon` takes logo colors from
  `providerDriverIcon`, not upstream's client list.
- **Mobile mocks** name the platform file (`./AndroidScreenHeader.android`), not the plain path.

**Upstream changes taken in a Lecturn shape (sync to upstream 5c97adaf).** 165 first-parent
commits after 33db45ef: Expo 58.0.23, hosted agent approval, voice model links, usage resets,
scenarios.

- **Hosted agent approval (D99a, #33600, #33632, #33645).** Every agent sign-in opens the
  environment's own `/connect-agent`, which always takes a code; upstream redirects to its hosted
  app. "Approve with Lecturn Connect" is an extra button, shown only when the server has read
  `/.well-known/lecturn-agent-approval.json` from our hosted app (exact JSON, no redirect, cached
  one minute). The host comes from `LECTURN_HOSTED_APP_URL` or the build value: upstream's nightly
  default in `publicConfig.ts` is a `t3.codes` host, never take it. Do not advertise
  `mcpHostedApproval`, or the wizard stops giving codes. A Connect session may not approve a peer
  link, nor full access for an app on another machine. The page names one account and never signs
  out all of them; no link is built from an address in the query.
- **Hosted approval ships on (D99c, user decision of 2026-12-24).** The web build emits the marker
  unless `LECTURN_HOSTED_AGENT_APPROVAL` holds a value other than `1` or `true` (empty is on)
  (`apps/web/vite/hostedAgentApproval.ts`). To turn it off, set it to `0` for Production in Vercel
  and deploy web once; servers follow within a minute. Off, the marker path answers 404
  (`vercel.ts`) and `/approve-agent` is inert, so never put the marker in `public/`. A later sync
  keeps D99a whole: no automatic redirect to the hosted app, no `mcpHostedApproval`.
  While the marker is missing, `McpOAuth.approve` refuses every approval without a code that is
  not this environment's own browser cookie. Keep `authenticateBrowserSession`: a cookie token sent as a Bearer
  header is not the own page. `docs/user/outside-agents.md` stays the fork's text, with one
  paragraph on the button.
- **EAS builds (D98).** `eas.json` and `mobile-eas-preview.yml` stay equal to main. Upstream's
  Blacksmith store jobs, dev client and fork preview workflows, their tokens and
  `reactNativeArchitectures` (drops x86 Android) are not taken; `.github` gains no `secrets.*` or
  `vars.*` name.
- **New asset types and voice routes** need an app and embed decision in
  `apps/appAuthorization.ts`. `native-app-icon` with an `app-path` is refused to embeds and needs
  `filesystem:read` (a11ad7424d). `/api/voice/models/link` (D107, #34096)
  needs it too; it only links files and removes only Lecturn's own link.
- **Provider probes.** Changes to upstream's probes (offline environment, version parsing) must
  also reach `CopilotProvider.ts` and the fork's Claude `auth status --json` probe.
- **Usage limits (D101).** Hub requests go only to the user's own CLIProxyAPI hub; redeeming a
  reset is a user action with its `creditId`. T3 Chat plan limits stay inert (D7).
- **Mobile voice picker (D100, #34073).** Upstream's "or the destination is cloud" branch is
  removed: without `cloudVoiceTranscription` there is no cloud row (D73).
- **Icons (D102, #25422).** `lecturn/no-sparkles-icon` also rejects test ids. Contextual uses
  `LibraryIcon`, extensions `PuzzleIcon`, the auto access mode `ShieldCheckIcon`.
- **Desktop IPC (D103, #34094).** `DesktopIpc` answers only the main window's main frame. A new
  fork window that needs IPC uses its own channel. `DesktopClerk.ts` reaches `DesktopUserData`
  through `DesktopAppIdentity`: a new upstream `DesktopUserData` call there needs the import.
- **Scenarios (D104, #34007).** `scripts/scenarios/t3*.ts` map to `lecturn*.ts`, `MOBILE_T3_HOME`
  to `MOBILE_LECTURN_HOME`. Each run has its own home and writes
  `userdata/cli-command-first-launch` before a desktop launch. No CI job.
- **Connect accounts.** Upstream calls to `authorizeDpopHttp` or `RelayConnectionTarget` need the
  fork's `accountId`; without it people with two or more accounts are refused.
- **Last used project (6f8c7433d0).** `SnapShotCoordinator.tsx` stores it only once the project
  is loaded and is no app project or archived space; Squire threads are skipped.
- **Mobile layout.** Panes, `fileInspector` and sidebar state come from `useWorkspacePaneState()`;
  `useAdaptiveWorkspaceLayout()` gives layout and actions only, so fork test mocks need both.
  `ComposerModelControl` does not exist here: upstream edits go to the tray in `ThreadComposer.tsx`.
- **Patches (D105, D106).** `@legendapp/list` carries two parts in one file: ours on `react.*`,
  upstream's on `react-native.*`. `@expo/fingerprint` 0.21.9 skips Gradle plugins without a
  `sourceDir` itself; after a bump, check that both `expoAutolinking*` sources are not empty.
- **Lock drift.** A plain re-resolve takes newer versions than upstream. Resolve with temporary
  overrides to upstream's locked versions, then restore specifiers and peer ranges in the lock by
  hand; removing the overrides and resolving again drifts.

**Upstream changes taken in a Lecturn shape (sync to upstream 1d218d15).** 600 first-parent
commits after 5c97adaf: interface languages, deferred steers, provider installation gate, watched
pull requests, launcher protocol 4.

- **Not taken (D109, D110, D116).** Limits on outside PRs (`pr-limits.yml`, `pr-limits.cjs`, their
  contributing, template and triage text, and the accusation line in `VOUCHED.td`), the
  test-growth comment on PRs (`test-delta.cjs`), upstream's README, CONTRIBUTING and hero image.
  The npm launcher (`scripts/npm-launcher`) stays deleted: port its fixes to `install.sh` and
  `install.ps1`.
- **CI (D111, #34554).** `Test Web` is now `Test Web 1` and `Test Web 2`. Neither is required;
  `Check` keeps its name and lists `test_web` in `needs`.
- **Server migrations (D112).** Upstream 81 to 85 run as fork 100 to 104. 100 and 104 run only
  when their schema is missing. The citation filter in 100 is `'%-citation://%'`, so links of any
  product match.
- **First start after a schema change (D126).** `runUpdate` in `persistence/Sqlite.ts` finishes the
  migration transaction before it obeys the first stop signal; a signal a second or more later kills the
  process (`process.exit` would wait for the writer thread). An earlier one is ignored: npx sends
  each Ctrl+C twice. Keep it: released SSH launchers send SIGTERM after 60 s at every launch. The
  log lines
  `SERVER_DATA_UPDATE_STARTED` and `SERVER_DATA_UPDATE_FINISHED` (contracts) are read by the SSH
  launch and stop scripts, which then let the server finish, and by `DesktopBackendManager.ts`, which
  then shows "Updating your data" and not "Lecturn could not start".
- **Interface language (D113, #31313).** The default is English; "system" is a choice. A catalog
  key is a hash of the English text, so re-key after every identity sweep and for each string the
  fork words differently. Never run `gt translate`: it sends the text to an outside service.
- **Updater (D115).** The command it moves is `lecturn`, and only a link it owns itself. The
  launcher speaks protocol 4 and must keep accepting 3, or installed services refuse updates.
  The variable is `LECTURN_INSTALL_BIN_DIR`.
- **Source control hosts (D117, D123, #34978).** `isSourceControlProviderOffered(offered, kind,
  ready)`: a saved value wins, else the host is ready or is GitHub. Upstream offers only GitHub.
- **Reply (D124, #33124).** The fork's `responseContext` capability gates it; keep it set in
  `ServerEnvironment.ts`. Older servers drop the quoted text without an error.
- **Quoted response cards (#33124).** In `AssistantCitationChip.tsx` the link goes through
  `embedThreadLocation` under /embed and is absent on /guest (`CitationLinksContext`).
- **Answers of older servers (#34895).** A new field in an `OrchestratorMcp*` result needs a
  decoding default or `optional`: linked servers and the CLI decode it strictly.
- **Unknown tool arguments (#26721).** An agent gets a refusal; `withNewerLecturnCallers` drops them
  for a linked environment and the CLI, which may be newer.
- **Message fields that name other machines' threads** (`linkedSender`, a reply's `subagents`) are
  dropped in `orchestration-v2/outsideView.ts` for guests, apps and embeds. Add new ones there.
- **Leftover worktree folder (D125, #35194).** Before a restore it is renamed to
  `<path>.leftover-<stamp>` and a notice in the thread names it; upstream deletes it.
- **Attachments (#34879).** `getThreadAttachmentIds` lists what a deletion may remove. The cleanup
  worker and `appAuthorization.ts` pass `includeShownByLiveFork`, because they need every file a
  thread shows; a deletion plan must not.
- **Provider sessions (#31186).** The installation gate wraps
  `lecturnHooks.aroundProviderSessionOpen`, and `messageIntake` sits inside `aroundThreadLock`.
  Every direct `adapter.openSession` call goes through that hook, the session importer too.
- **Resent messages (#24761).** `Orchestrator.ts` answers a `message.dispatch` that has a receipt
  before any fork hook runs; otherwise a busy Stave space refuses a message it already accepted.
- **Worktree base check (#29328, #34279).** `checkWorktreeBase` asks `beforeWorktreeProvision`
  first, so a Stave space gives its own refusal and not "is not a Git repository".
- **Provider status at boot (#34678).** Until the first check, `syncStreamedProvider` takes only
  `discovery` from a streamed snapshot, because the fork's detection publishes a placeholder.
- **Watched PRs (D118, #33548).** Repository events need `LECTURN_GITHUB_APP_CLIENT_ID`, which is
  not set; the two-minute sweep does the work.
- **Identity.** `StartupWMClass` and `setDesktopName` are `com.cloudgatherer.lecturn` and the
  repository is `Nurozen/lecturn`; the sweep writes `Lecturn` and `nurozen`. The sweep leaves
  `t3.codes/install.sh`: user text must name our `scripts/install.sh`. It must not renumber
  `pingdotgg/t3code/pull/<n>` links in `evals/`.
- **Settings on Labs (#35143).** Project scope refuses device settings. A new device-only key on
  that page goes into `DEVICE_KEYS_ON_SCOPED_PAGES` in `scopedSettings.ts`.
- **Notifications.** Squire toasts use `squireToastKey` in `openToasts`, so the sweep for hidden
  threads skips them and opening the Squire closes them. The timeline announcer gets
  `withoutQuietSquireText(...)`; on mobile `isUnseenSquireRun` keeps quiet wakes silent.
- **Sidebars.** Folder drop is off in embeds, and `[data-stave-space]` elements refuse it: new
  Stave rows need the attribute. `LegacySidebar` and the Apps sidebar use `threadShortcutContext`
  and `useThreadJumpHintsVisible`. `useOpenLocalWorkspace.ts` filters app projects.
- **Pull request lists** dedupe twice: newest entry per environment, then one row per remote pull
  request with the preferred environment. Azure DevOps keys use the entry URL. In Stave toolbar
  mode `GitActionsControl` must not fetch diff previews.
- **Mobile lists** read `steadyNavigationThreadShellsAtom` through `LISTED_THREAD_SHELLS_ATOM` or
  `APP_THREAD_SHELLS_ATOM`; a new upstream list atom needs `serverConfigAtom` and the
  `listedThreadShells` filter. Home by account keeps both the Working and the Snoozed shelf.
  `unlistedProjectKeys` keeps a creation in an app workspace visible while it is sent. A new
  `ThreadFeed` entry type needs a case in `squireUpdateRole`.
- **React Compiler.** In `new-task-flow-provider.tsx` call Stave helpers inside the closure that
  uses them, not before the hooks.
- **Replay `.ndjson` conflicts.** Keep the fork's line where upstream did not change it, else take
  upstream's with fork product names. Keep recorded paths.
- **Merge worktree.** Run `pnpm install` with `VP_GIT_HOOKS=0`. A server test that hangs prints
  nothing with the agent reporter: use `--reporter=default`.

**Upstream changes taken in a Lecturn shape (sync to upstream 7bf7527a).** 600 first-parent
commits after 1d218d15: Connect device approval, agent-made themes, keep awake, database writes on
a worker thread, visit events, messages an agent sends to the user.

- **Framing headers (D135, #36395).** `apps/frameAncestors.ts` stays the only source. Remove
  upstream's `SPA_FRAME_HEADERS` each time it comes back by auto-merge: `X-Frame-Options: DENY`
  blocks every embed.
- **Connect device approval (D136, #36419).** Ships off. Guests, embeds, apps, Squires and agent
  tools cannot list, approve or revoke devices. Every write of the trust, the approval included,
  takes `connectTrustLock`, and a deny wins over an earlier approval. `/settings/access` has the
  list of waiting and approved devices and the switch of the other hosts; `/settings/relay` has only
  the switch of the primary host. The prompt is mounted in the AppShell, not in `__root`. Names
  that devices give themselves go through `cleanClientName`.
- **Settings that older hosts lack** read as their default on the client. Gate the control on
  something the host sends, such as the `connectDevices` list.
- **Relay (D137, #36442).** Delivery attempts are kept 1 day. Cluster sizes and replicas stay ours.
- **Storage cleanup (D138, #36369).** A No project folder that holds anything is kept. Only an
  empty one goes, with a non-recursive remove, checked again right before. Upstream deletes more.
- **Keep awake (D139, #34128).** Fork changes in `KeepAwake.ts`: it lets go while a run waits for a
  person, and Linux takes `idle`, not `idle:sleep`. The settings text says so.
- **CI and release (D140, D151).** Not taken: `issue-vouch.yml`, upstream's new line in
  `VOUCHED.td`, steps that comment on, label or close other people's PRs, and the job that writes
  the `update-feed` release (nightlies ask it first, get a 404 and use the release feed). Actions
  are pinned by SHA with the version as a comment. `PAUSE_NIGHTLY` is the one new `vars.*` name.
- **Server migrations (D141).** Upstream 86 to 91 run as fork 105 to 110, with guards where the SQL
  cannot run twice. `LegacyV1ForkLedgerUpgrade.test.ts` pins the ledger too.
- **SQLite writes run on a worker thread (#35486, #35056).** A test that moves the `TestClock` right
  after a write can hang: the reader is not at its sleep yet. Wait for it first (`runDue`).
- **Theme tools (D142, D150, #35247).** `lecturn_theme_read` and `lecturn_theme_set` refuse
  connected apps and Squires; a theme's CSS never reaches an app or embed. A new page where people
  sign in, approve or pay goes into `PAGES_WITHOUT_THEME_CSS` (`themeCss.ts`).
- **Store links (D143, #24577)** stay out of the marketing site until Lecturn has a store page.
- **Native patches (D144).** `buildFromSource` must list a patched Expo package, or the prebuilt
  library ships without the patch. `expo-widgets` is patched and not listed: its package holds no
  prebuilt library. Check that again when it is updated.
- **Notifications (D145, #36527).** Routine success toasts are gone, in fork code too.
- **Agent tool text (D147).** Report the growth in bytes; never raise the budget or add its label.
- **New thread event types** need a decision in `ProjectionMaintenance.ts`, `guest/guestView.ts`,
  `squire/squireEvents.ts` and `relay/AgentAwarenessRelay.ts`. Released servers cannot decode them,
  so the stored `SquireReactor` cursor must pass each one (`thread.visit-recorded`).
- **`thread.metadata.update` can carry a message (#36360).** Its `continuation` needs the same
  admission and authorship as `message.dispatch`: `StaveOrchestrationHooks.ts` and
  `withCreationProvenance`.
- **MCP tools.** When upstream moves tool code into a service, check that `assertProjectReach` and
  `refuseAppCaller` still run. A new `McpToolAccess.reads` tool checks nothing by itself; for data
  of the whole machine start with `readEnvironmentCaller`.
- **Tools that change something outside Lecturn (D161)**, on a forge or in a tracker, need Full access
  outside Plan mode here; upstream does not check the mode. Such a tool has the `OutsideWrite` mark
  and is declared with `McpToolAccess.writesOutside`. `AgentContextBudget.test.ts` fails until a new
  tool is listed in `TOOL_REACH`.
- **`next` in thread tool results** is set for calling threads only. Linked environments and the CLI
  call without a thread and get none; released ones cannot decode a new literal, so keep it so.
- **`send_to_user` (D149, #36384).** Counts as a Squire speaking tool. A new `TimelineEntry` kind
  needs a role in `squireUpdateEntryRole`, and on mobile in `ThreadFeed.logic.ts`; the default hides
  it in Squire home threads.
- **Sidebar click guard (#23517).** One guard per list, in `SidebarMotionList`
  (`sidebar/SidebarDragScope.tsx`) and in `LegacySidebar`, as with list motion. One guard for all
  cards was tried and taken back: folds and search results made it drop real clicks.
- **Copilot.** The fork has its own provider (`CopilotAdapterV2.ts`, `CopilotTextGeneration.ts`), so
  port changes of upstream's `copilotAcp.ts` by hand. The model is written with
  `resendCurrentValue`, because Copilot reports a default it has not applied.
- **Cursor.** Servers, settings and skills sent per turn replace those given at creation: check
  each change against `squireIsolation`. `CursorSdk` layers need `FileSystem` and `Path`.
- **Watched PRs.** The fork's watcher that can merge is `LecturnPullRequestWatchService.ts`;
  `PullRequestWatchService.ts` is upstream's.
- **Mobile.** `buildHomeProjectScopes` needs `accountSections` and `listedProjects`. Changes that
  stop selecting a tab on focus need `workspaceTabOfPage` for Apps threads.
- **Identity sweep.** `t3_code_instructions` becomes `lecturn_instructions` and
  `t3_code_orchestration_01` becomes `lecturn_orchestration_01`. `t3Recorder`, `__t3f`,
  `__T3_SETUP_DONE__` and `notT3` escape the sweep.
- **Tests.** `makeCodexReplayHarness` has one more parameter here (`promptSuggestionsAllowed`, before
  `onNotification`). The "Show more" test of the settled shelf needs `sidebarNestSagas` off.
  `apps/web`, `apps/desktop` and `apps/marketing` define `typecheck` as a task in `vite.config.ts`,
  not as a package script. After any late mobile edit run `reactCompilerCoverage.test.ts`: the
  React Compiler skips a file that uses `??=`.

**Upstream changes taken in a Lecturn shape (sync to upstream 91d6c05a).** 2,546 first-parent
commits after 7bf7527a: issues, app translations, projects with several repositories, workflows,
preview tunnel, erasing deleted threads. D154, D155, D177 and D179 are upstream's own way.

- **Issues (D152).** Only in the owner's own app: guests, embeds, connected apps and Squires get no
  page, field or tool. An app's or Squire's session lacks the `issues` capability
  (`McpSessionRegistry.ts`), and `mcp/toolkits/issues/handlers.ts` calls `assertProjectReach` for the
  calling thread, a named project and the project a URL resolves to. A new issue tool does both.
  Clients list `useListedProjects()`; a server list that reads each repository once drops hidden
  projects on the server, because it names the first project only.
- **Settings > Projects lists every project.** Pickers and filters leave out app projects and archived
  Stave spaces, but this page lists them, because nothing else renames or removes them:
  `projectScopeGroups` on web, `useSettingsEnvironmentMenu(true)` on the phone.
- **What outside readers get.** `apps/outsideFields.ts` decides each field for guests, apps and
  embeds; typecheck and `outsideFields.test.ts` fail until a new one is listed. Keep it inside unless
  an embed needs it. A new server capability for the owner goes into `OWNER_CAPABILITIES`
  (`appStreamFilter.ts`).
- **Launch into a Stave space (D156).** `lecturn_thread_launch` that names no workspace runs in the
  space's root, also when the root is a Git repository (`followsDefault` in
  `mcp/toolkits/project/handlers.ts`). An explicit worktree stays refused.
- **Scheduled tasks in a Stave space.** Upstream saves "new worktree" as "project folder" for every
  folder that is no Git repository. A Stave space is left out (`ScheduledTaskService.ts`): the task
  keeps what was chosen, each run is refused, and the task shows the hook's reason. New code that
  changes a choice because of `isNonGitProject` asks `isInStaveSpace` too.
- **Web keeps (D157).** Of the same pull request from two environments, the list keeps the preferred
  one's (`preferredEnvironmentId` in `pullRequestList.logic.ts`). An unreadable connection catalog
  goes to our quarantine, at most three copies (`connection/storage.ts`,
  `DesktopConnectionCatalogStore.ts`), not to upstream's `.unreadable` copy. Dictation goes on after
  a thread change, but each send asks for the account again (`speech/voiceInputSession.ts`).
  `themeBackground.ts` loads no image where `shownPageAllowsThemeCss()` is false.
- **Phone keeps (D158, D176).** Tabs are threads, apps, pull requests, issues, usage; the two middle
  ones share a slot (`navigation-tab-order.ts`). Upstream's provider rows replace
  `ProjectSourcesSection`, with our readiness rule. Ours stay: glass composer with the model tray,
  settled card (the feed row leaves the settled state out) and the 420 ms row motion
  (`hierarchyMotion.ts`).
- **CI (D159).** `i18n:check` is taken. `VOUCHED.td`, `eas.json` and `mobile-eas-preview.yml` equal
  main; Blacksmith runners, automatic closing and new `secrets.*` or `vars.*` names stay out.
- **Contextual at thread creation (D160).** `createWithSettings` in `ContextualTurnHooks.ts` stores
  the settings before `thread.create` commits and drops them when it is refused, so the first run
  cannot start without them. Keep that order when upstream moves the start of a run.
- **Interface languages (D162).** Our catalogs follow upstream's list. Our own texts are translated
  by our own agents. `i18n:generate` drops keys that are not in the source together with their
  translations: put the translated catalogs back first, generate, then format. `gt("...")` and `<T>`
  give one text two keys, so use the form upstream uses.
- **Agent feedback (D163).** Merged and off: `withoutAgentFeedback` in `serverSettings.ts` reads the
  mode as off whatever is stored, and the capability is not advertised. Lecturn has no receiver.
- **Projects with several repositories (D165).** Not found, offered or added in a Stave space or a
  connected app's project: `tracksNoFolders` (`WorkspaceFolders.ts`) on the server and in the CLI,
  `state/projectRepositories.ts` on web and phone. New code that finds folders asks one of them.
- **Linking to a relay (D166).** Making or replacing a link needs `relay:configure`, also for our two
  RPCs for linking by hand (`RpcAuthorization.ts`); funding and preferences need `relay:write`. Do
  not add these RPCs to `CLIENT_GUARDED_RPC_SCOPES`: older hosts never report the scope.
- **Relay (D167).** Account deletion is merged and answers nothing without
  `CLERK_WEBHOOK_SIGNING_SECRET`, which stays unset. `RELAY_WORKER_OBSERVABILITY`
  (`deploymentConfig.ts`) keeps all of the relay's own logs and no invocation logs; upstream samples
  1 in 100. In `EnvironmentLinker.ts` our `displace` stays before `upsert`, which would otherwise hide
  the link whose tunnel and seat it frees. `infra/relay/src/db.ts` equals main. Make relay snapshots
  with `drizzle-kit generate` on our chain, never by copying upstream's.
- **Preview tunnel (D168).** Upstream's default for the owner's own app. The managed gateway answers
  403 for it (`billing/ManagedGateway.ts`), and `PreviewTunnel.test.ts` pins that no app, embed,
  guest, agent or Squire opens it.
- **Sidebar row (D169, #40736).** Upstream put the environment in the branch's place, which says
  nothing with one computer. Keep our row (`SidebarThreadRow.tsx`): the branch always, and with
  several computers (`severalEnvironments`) the computer as an icon that carries its name; a thread
  without a branch then shows the name. In a Stave space our label stands in the branch's place;
  saga, Squire, app and account marks stay. The phone's rows needed no change.
- **Answered approval row (#41769).** Upstream split the agent's reason from the prompt. The closed
  row shows the reason, else the prompt, only in the person's own view (`showsApprovalReason`, set in
  `ChatView.tsx`); embeds, guest pages and read-only views show the prompt. Same rule as
  `V2ItemInspector.tsx`. The phone uses the reason in `threadActivity.ts`.
- **Changed files (D170).** The card left the timeline, as upstream. An embed has no right panel, so
  `embed/EmbedChangedFiles.tsx` keeps a small list there.
- **Apple Speech helper (D171).** `stageAppleSpeech` skips it with a warning when the macOS SDK is
  older than 26; upstream fails the build. With the SDK there, a failing build still fails.
- **Docs (D172).** Upstream's shorter set and numbered pages are the home of our paragraphs too.
  `faq.md`, `TRADEMARK.md`, the forge mirror and `*.t3.codes` stay out; `03_release.md` describes our
  own release, and the security contact is ours.
- **Thread events for signed-in clients (D174).** Every new way out for thread events or pages asks
  `isWithheldFromOutside` (`apps/outsideClientThreads.ts`), as `OrchestrationMilestones.ts` and
  `peer/linkThreadHttp.ts` do: threads of Squires and connected apps stay inside.
- **Account id in Android pushes (D175).** The relay leaves it out from
  `HASHED_RECIPIENT_MIN_APP_VERSION` on (`packages/contracts/src/relay.ts`). That is the first phone
  version that reads the hash, not the current one: raise the phone's version freely, never below it.
  `apps/mobile/app.config.test.ts` fails when a merge sets it lower.
- **App cards (D176).** Lecturn stores them under `lecturnMcpApp`. Readers of old rows must also
  accept upstream's `t3McpApp` (`ProjectionStore.ts`, migration 095).
- **Antigravity and Lecturn's tools.** Upstream lets it run all of them without a question in
  Auto-accept edits and Auto. Main asked for all of them in Auto-accept edits; it had no Auto for
  Antigravity and ran such a thread as Supervised. Here Lecturn itself says yes only to
  `LECTURN_MCP_READING_TOOLS` (`AntigravityAcpSupport.ts`) and asks the user about every other request
  it gets. In Auto, Antigravity's own review comes first. `AgentContextBudget.test.ts` compares the
  list with the tools marked `Tool.Readonly`: a new reading tool goes into both. The exception is a
  tool that runs a page's scripts, now `html_preview` and `html_render`: it is marked and asks.
- **Steers.** `requeueUnreadSteers` alone decides about a steer nobody reported read: back to the
  queue if the adapter reported `refused` or the turn completed without `unconfirmed`, else a notice
  and never a second copy. An adapter reports `pending` when the agent has it, `completed` only when
  it was read, `refused` only when the agent never had it or gave it back, and `unconfirmed` where a
  completed turn may still run it. For a cut turn it says nothing. Store the last report before the
  turn's end.
- **Notices and task results.** One attempt in the running turn, then the next turn
  (`EffectWorker.ts`). Do not bring back upstream's repeats.

**The process launcher and spawn workers are merged but the server does not use them.** `server.ts`
provides `NonBlockingSpawner.layer` in its three places; upstream has `ProcessLauncher.layerServer`
there (#31488, Linux) over `SpawnWorker.layerServer` (#32260, Windows). Both hand stdin over late, so
a command that ends without reading it fails as a whole with `ProcessStdinError`: Stave reported no
features on Linux. `processRunner.ts` also opens no pipe for `stdin: ""`; keep that with any spawner.
`server.lecturn.test.ts` fails when `server.ts` reads a layer of either module. Claude on Windows
starts through `SpawnWorker.spawnPiped`, which here starts it on the calling thread too: a start on
another thread at the same moment can inherit a command's pipe, and that command then runs into its
time limit. Its `kill` still ends the shells Claude started (#41857), with `taskkill /T`. The worker
classes, the helper files, the hidden subcommand and the pack entry stay, unused. The cost: git and
other short commands fork the server on Linux and start on its main thread on Windows.
When #44095 arrives, it replaces the launcher with Effect's own proxy process. Before taking it, run
24 commands at once on Linux that end without reading stdin, with no, empty and short text input. If
all return their own exit code and output, take upstream's wiring, `spawnPiped` included, and drop
this entry and the test; otherwise keep ours. Never take one of the two alone.

**Workflows are merged but cannot be switched on (D164, D178).** `WORKFLOWS_AVAILABLE` in
`packages/contracts/src/settings.ts` is false, so `ServerSettingsService` reads `workflowsEnabled` as
off whatever is stored, sent or locked, also when upstream changes the default. It also hides the
Labs rows, their search results, the CLI command in help and the MCP tool. Keep it that way in a
sync: a new place that offers or starts workflows reads the setting from that service or the constant.
Engine tests turn workflows on with `ServerSettings.layerTest`. Before it becomes true:

- The project gate (`beforeWorkflowUse`) judges the folder a step works in as well as its project: an
  existing worktree, a project inside a space, a continued thread.
- The same gate holds for steps on a linked computer, without breaking links to older versions.
- `WorkflowForge.issueRef` admits the project that `resolveUrl` returned.
- It is decided whether a run keeps its agents' results after their threads are deleted.
- Those fixes are reviewed. Then restore the page in `docs/README.md`, and take the "not available"
  notes out of `docs/user/workflows.md`, `docs/user/outside-agents.md` and `skills/lecturn-workflows`.

**The phone and iPad build a workspace tab when it is first opened.** Upstream builds unopened tabs
ahead (#37302, #37530), and each is a whole tree that redraws on every navigation. Only
`WorkspaceNativeTabs.ios.tsx` differs: it passes `prewarm={false}` and has no idle effect; all other
files stay as upstream has them. The cost: on a tab's first visit after a start, iOS 26 may fade its
bar buttons in and the tab bar may bounce once. The hidden Pull Requests tab held a second copy of
the page on the iPad; without early tabs one opening draws once instead of twice (ui count test).
To take it back, restore upstream's `prewarm` state and idle effect there, and adapt
`WorkspaceNativeTabs.ios.test.tsx`, which fails when an unopened tab is built.

## Recurring mechanical conflicts

**Published migration identities are persistent data.** The fork's
`*_ProjectionThreadForkLineage` migration has previously moved (045 → 048).
On a numbering collision, inspect the migration ledger and both upgrade paths
before choosing a compatible resolution. Do not simply renumber a migration
that existing installations may already have applied. The integration agent is
authorized to design and implement an upgrade policy, including explicit ledger
compatibility or a new additive migration where needed. Validate both a fresh
database and fixtures representing already-upgraded fork databases and upstream
databases. If those paths cannot be proven safe, preserve the batch and explain
the unresolved design; never merge based only on fresh-database tests.
Lecturn Apps migrations 79 (`AppRegistrations`) and 80
(`ProjectionProjectsAppBinding`) re-run when a ledger records another name at
their id, so their SQL must stay idempotent; give remapped upstream migrations
ids above them.

- `apps/mobile/package.json` pins `expo-audio` to the exact patched version (upstream uses a
  tilde range). Keep the exact pin: `scripts/release-smoke.ts` re-resolves a fresh lockfile, and a
  newer patch release makes pnpm reject the unused `patches/expo-audio@<version>.patch`. When
  upstream bumps expo-audio and its patch, take theirs and pin the new exact version.
- `apps/mobile/.editorconfig` keeps `ktlint_standard_blank-line-before-declaration = disabled`
  (fix PR #224): unpinned Homebrew ktlint 2.0.0 began failing 19 unchanged Kotlin files. Keep the
  line when upstream edits the file; drop it only once upstream's Kotlin passes or ktlint is pinned.
- `ThemeAppearanceSection.tsx` theme cards use `w-[47%] min-w-36 grow`, not
  `flex-1 basis-[47%]` (fix PR #225): Yoga keeps a percentage flex-basis from the first layout,
  which left one card per row in a new iPad split column. Keep it when upstream touches the card,
  and avoid percentage flex-basis in mobile layouts.
- `WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT` is Lecturn's own count (94 for 86 files), not upstream's:
  our Windows job builds on Windows, so it ships a compile cache file per server startup chunk, plus
  Stave and legal files. Keep `WINDOWS_FILE_EXCLUSIONS` and `scripts/check-windows-payload.ts`.
  When a sync adds native packages or startup chunks, recount from the check's group list and
  exclude unused copies before raising the limit.
- Deleted threads (D153, D173, #24140, #42119), a Lecturn difference: upstream erases their text and checkpoint
  refs on every delete, Lecturn ships that off. `erasableDeletions()` in `apps/server/src/persistence/oldDeletedThreads.ts`
  is the one gate, read by the purge (`ProjectionMaintenance.ts`) and `cleanCheckpointRefs`
  (`storageCleanup.ts`): `LECTURN_ERASE_NEW_DELETED_THREADS` covers deletions since migration 111 ran,
  `LECTURN_ERASE_OLD_DELETED_THREADS` those before. One setting alone, with no record of 111, erases
  nothing. `ERASE_NEW_BY_DEFAULT` turns the default round. The `thread-content.purge` effect is
  always planned and then finds nothing. A new upstream cleanup of deleted threads goes behind the
  same gate; upstream tests of it switch the setting on. `ErasedForkContent` separately holds back
  Contextual, Squire and other fork content, also with both settings on. Attached files go with the
  deletion itself, with one more difference (upstream d2a894a247): while a live fork exists all files
  of the deleted source stay, and deleting the fork does not come back for them. Only a source whose
  setting is on keeps just what a live fork shows, and is freed with its last fork
  (`getThreadAttachmentIds`, `fork/AttachmentReferences.ts`).

**Test fixtures.** Incoming fixtures may hardcode upstream product names and
domains. The fork's copies expect Lecturn strings. Take upstream's assertion _logic_, keep
the fork's expected strings. Files:
`apps/server/src/cli/{config.test.ts,triagePrompt.ts}`,
`apps/mobile/src/lib/mobileTheme.test.ts`, `.github/triage/PLAYBOOK.md`,
`apps/desktop/src/app/*.test.ts`.

**`pnpm-lock.yaml`.** Resolve dependency manifests and fork patches first,
then regenerate the lockfile with the repository's package manager. Preserve the
alchemy patch and fork-pinned dependencies. Inspect incoming scripts before
execution and use separate worktree dependencies. A stale lockfile is not ready
for publication. After a lock union, check for a second copy of an Effect
package (for example `@effect/sql-d1` under alchemy): `infra/relay` typecheck
fails on the `duplicatePackage` diagnostic.

**Generated files.** Regenerate from resolved source rather than hand-resolving:
`apps/web/src/routeTree.gen.ts`,
`apps/desktop/src/preview/AnnotationStyles.generated.ts`,
`apps/mobile/generated-uniwind-*`, `packages/*/src/_generated/*.gen.ts`.

## Upstream test pruning (sync to upstream 05696c63, #22557)

Upstream deletes tests it judges low-signal for its own code, and removes
exports only those tests used. Lecturn's own tests must not be lost with them.
Apply these per test, not per file, and judge what a test pins, not just the size
of the fork's test-file delta. R4 overrides R2 and R3:

- **R1.** A fork-added test (title absent from the same file in the translated merge
  base) stays, even when upstream deleted the file. A retained file holds the fork
  tests and only the setup they need.
- **R2.** An upstream-origin test with only identity delta: take the deletion.
- **R3.** An upstream-origin test the fork edited: keep it if the edit makes it
  assert fork-owned behavior (a fork feature or fork fix); take the deletion if the
  edit only adapted names, APIs or the harness.
- **R4.** Tests pinning stop targets or past sync regressions stay whatever their
  origin: `McpAppFrame.browser.test.tsx` and server `mcpApps/McpAppRequests.test.ts`
  (#18548), `HtmlRenderDialog.browser.test.tsx`
  (#20281 `p-4`), `apps/server/src/htmlRender/HtmlRender.test.ts` (#16872 exit code
  and signal), the `lockedHtmlRenderDocument` tests in
  `packages/shared/src/htmlRender.test.ts` (#165), and the
  `MermaidDiagram.browser.test.tsx` sanitizers. So does the only guard of a
  fork-carried patch to a dependency or of generated output that a fork-editable
  input can drift: in `apps/mobile/scripts/`, `notification-center-manager.test.ts`
  (`patches/expo-notifications@58.1.8.patch`), `permissions-service.test.ts`
  (`EXPermissionsService` in the `expo-modules-core` patch) and
  `generate-uniwind-themes.test.ts`. So does the fork migration ledger: "keeps
  released migrations contiguous" in `055_OrchestrationV2.test.ts`, the only pin on
  ids below 70. "Fork-carried" means the patch differs from upstream's:
  `network-module.test.ts` guarded `patches/expo-network@58.0.3.patch`, which is
  identical upstream, so it went under R2.
- **R5.** Fork-only test files stay and are repaired when a removed helper breaks
  them. Keep a production export, helper or non-TS fixture (`.swift`, `.m`, `.ndjson`
  read by URL, which typecheck cannot catch) upstream removed when a fork file or
  kept test needs it. Otherwise take the removal. Upstream #26238 deletes both Expo
  guard fixtures, and `PermissionsServiceRegression.m` would go without a conflict:
  restore them then.
- **R6.** "Obsolete" means the code under test is gone from the merged tree or an
  exact duplicate remains. "Low signal" is not obsolete for a fork test. Record
  each drop with its path, title and reason in the batch's `obsolete-tests.tsv`.
- **R7.** Later prune passes (#22588, #22589, #22591, #22592, #22593, #22599, #24058
  with its restores #23991, #24011, #23980, #23977) follow the same rule.

**Audit.** Per file, list the `(path, title)` pairs in fork `main` whose title is
absent from the same file in the merge base, plus the test files only the fork has.
A repo-wide comparison hides pairs. Each must be on the merged tree or recorded
under R6. Translate base paths and titles first, in this order: `com.t3tools.t3code`
to `com.cloudgatherer.lecturn`, `@t3tools/` to `@lecturn/`, `T3 Code` to `Lecturn`,
`T3CODE_` to `LECTURN_`, `t3code` to `lecturn`, then at a word start `T3Code` to
`Lecturn`, `T3_` to `LECTURN_`, `.t3` to `.lecturn`, and `T3`/`t3` (standalone, before
a capital, or `t3-`) to `Lecturn`/`lecturn`.
The translation misses mid-word camelCase `T3`, `t3_`, and owner or host names,
and `t3-context://` is mapped although the fork keeps it, so some pairs and deltas
are false positives; check those by hand. A title regex misses dynamic titles
(`scenario.name`, `$name`) and `.each`/`.for` rows, so compare those with a parser or
by hand. A clean re-merge can also drop an import a kept fork test still uses, so
typecheck after it.

**CI wiring, on each prune.** Re-check:

- Package `test` scripts: a package with surviving tests keeps one.
- `test:perf:v2-wire` in the root `package.json` and `reactTests` in
  `apps/mobile/vite.config.ts`: a kept file stays listed, a deleted one goes. Upstream
  dropped `packages/client-runtime/src/state/threadDetail.test.ts`; the fork lists it.
- Test paths hard-coded in `.github/workflows`, and the `ci.yml` relay step's
  `git grep -l BILLING_TEST_DATABASE_URL`, which fails if it finds no test.
- `apps/server/src/testUtils/shardWeights.json`: leave upstream's re-recorded weights.
  Unrecorded files fall back to 0.6s. Re-record with
  `apps/server/scripts/update-test-shard-weights.ts` when shard times skew.

The two Expo guards under R4 skip off macOS and CI's mobile tests run on Ubuntu, so
run them on a Mac.

**R5 keeps.**

- `apps/server/src/orchestration-v2/builtInProviderAdapterDrivers.ts` (upstream
  deleted the file): `CopilotAdapterV2.test.ts` reads its driver kinds.
- `packages/provider-grok/src/server.ts` `GrokAdapterV2Driver`:
  `builtInProviderAdapterDrivers.ts` imports it.
- `apps/server/src/http.ts` `isLoopbackHostname`: `apps/server/src/apps/pairingGuard.ts`
  imports it.
- `apps/server/src/cli/invocation.ts` `formatCliCommand`: `invocation.test.ts`.
- `apps/server/src/relay/AgentAwarenessRelay.ts` `shouldPublishAgentAwarenessEvent`:
  `AgentAwarenessRelay.test.ts`.
- `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`
  `projectCodexDynamicToolItem`: `CodexAdapterV2.test.ts` and `codexMcpToolResult.test.ts`.
- `apps/web/src/uiStateStore.ts` `setSidebarProjectScopeKey`: `uiStateStore.test.ts`.
- `packages/provider-grok/src/server/adapter.ts` `GrokProviderCapabilitiesV2`:
  `presentationParity.test.ts`.
- `packages/ssh/src/tunnel.ts` `buildRemoteLaunchScript`: `tunnel.test.ts`.
- Provider drivers `CodexAdapterV2Driver` (with `DEFAULT_CODEX_SETTINGS`), `ClaudeAdapterV2Driver`
  and provider-cursor `CursorAdapterV2Driver`: `builtInProviderAdapterDrivers.ts` and
  `squire/testkit/barProviders.ts`.
- `apps/server/src/background/BackgroundPolicy.ts` `subscribe` and `reportHostPowerState`:
  `DecisionWorker.ts`, `SquirePresence.ts` and their tests (the WS RPCs went).
- `CloudLink.ts` `reconcileDesiredLink`: `CloudLink.fork.test.ts`. `terminal/Manager.ts`
  `restart`: fork tests in `Manager.test.ts`.
- `AntigravityAcpRuntimeInput.agentDeviceEnvironment` and `withAgentDeviceEnvironment`: fork
  provider-acp device env. `DelegatedTaskAnalytics` and `AnalyticsService.layerTest`: fork tests.
- shared `formatSchemaError` (`stave/staveJson.ts`), `resolveProjectAutoPull`
  (`serverRuntimeStartup.ts`, `VcsStatusBroadcaster.ts`), `readMcpAppResourceUri`
  (`AppCardEnvelope.ts`); client-runtime `workEntryIndicatesToolSuccess`
  (`AppToolWorkRow.logic.ts`); web `findFirstUnansweredPendingUserInputQuestionIndex`
  (`SquireQuestionAnswer.tsx`). Their upstream tests stay with them.
- `scripts/lib/brand-assets.ts` `resolveWebAssetBrandForPackageVersion` and
  `scripts/lib/public-config.ts` `resolvePublicConfig`: `apps/server/scripts/cli.ts`, which
  `release.yml` runs for build-exe and npm publish.
- Relay: `ApnsClient.make` (`SquireAttentionDelivery.test.ts`); `Api.ts`
  `RELAY_LIFECYCLE_REQUEST_DEADLINE_MS` and `revokeEnvironmentLinkRecord` (`Api.test.ts`);
  `DeliveryAttempts.record` and the optional `sourceJobId` (billing sends without a job);
  `ManagedEndpointAllocations.make` and `ManagedEndpointProvider.make`
  (`ManagedGatewayStore.test.ts`).
- `apps/web/src/components/GitActionsControl.tsx` toolbar mode (Group, result toasts):
  `StaveGitOverview.tsx` passes `displayMode="toolbar"`; panel is the default.
- `apps/mobile/src/features/settings/components/SettingsChoiceRow.tsx` (iOS glass row): fork
  settings screens and their test mocks. Upstream uses `ListChoiceRow` directly.
- Exports kept for fork tests: mobile `MOBILE_THEME_VARIABLE_NAMES`, `AgentActivity`; web
  `observeAssistantCitationSource`. For fork code: `useThreadProjection`, `ChatShortcutsInput`,
  `SidebarThreadDropPlan`, and `authPrompt` (always `null`) from `useLecturnConnectAuthPrompt`.

One export stays with no caller, marked `@public` for knip because the fork's code
no longer uses it and upstream's deleted test was its last consumer:
`cliArchivePlatformKey` (`packages/shared/src/cliRelease.ts`). Upstream still calls
it, so keeping it lets its edits merge. `formatWorkingDurationLabel` left
`Sidebar.logic.ts` for good: upstream's callers now use client-runtime's `state/models.ts`.

**Package test scripts.** Upstream removed the `test` script from `apps/marketing`
and `packages/provider-testing` when they lost their tests. The fork keeps both
scripts, because `homeMotion.test.ts` and `releases.test.ts` (marketing) and
`replayGate.test.ts` (provider-testing, which also keeps its `vite-plus` devDependency)
remain. `examples/embed-host` gained a `test` script so its fork tests reach CI.

**Generated Uniwind guard.** `apps/mobile/scripts/generate-uniwind-themes.test.ts`
keeps "keeps the committed outputs current", which upstream deleted. No other check
catches a stale `generated-uniwind-theme-names.json` or `clerk-theme.json`, and the
fork's palette edits can drift them.

## Dead-code deletion (#26238, sync to upstream 67661cfbb5)

Upstream deletes code that nothing in its own tree reaches. Take a deletion (file, export,
test, asset, script, CI step) only when nothing in the merged fork tree reaches it: fork
files and tests, kept tests (R1, R3, R4), native code, workflows, package scripts and non-TS
consumers (`.swift`/`.m` fixtures, `.ndjson` read by URL, assets by path, `patches/`).
Search the whole worktree first. Otherwise keep it and list it under the R5 keeps. Such a
pass never deletes fork-only code. When upstream simplifies a shared function, keep the fork
parameter or branch and fold upstream's change around it. Where upstream moved a function
(client-runtime `state/project-grouping`, `state/thread-sort`, `@lecturn/shared/favicon`), fork
call sites follow the move.

- **Older-server fallbacks (D12).** Taken: legacy context send, the `attachmentUploads`
  gate, PR capability checks, and per-flag gates that now only need a loaded server config.
  Main clients already block pre-protocol-v2 servers, and the oldest protocol-v2 nightly
  lacks only `mergeMethods`/`stackActions`, which degrade without failing. Fork tests that
  pinned the old branches (and effect-outbox lease expiry) follow the new contract.
- **Not restored (D13).** contracts `ProviderRuntimeEvent` family and `CanonicalItemType`:
  the fork users (`ContextualCapabilities.ts`, `ExternalSessionPresentation.ts`) carry local
  structural types. `ProjectionStore.layerMemory` went, so the parity tests are SQL-only.
- **Live Activity push-to-start (D13).** It went with the relay start kind, since the fork's
  chooser never picked it. The `relay_live_activities` remote-start and push-to-start token
  columns stay until a later migration. Mobile `remoteRegistration.ts` follows upstream's
  removal of the environment-connection registry.
- **Relay Worker default export (D13).** Alchemy imports `src/worker.ts` and reads its default
  export. #26238 dropped `export default layer`, and upstream restored it in #26303. Keep it
  and the `src/worker.ts!` knip entry. CI does not plan alchemy, so only deploy-relay fails.
- **Props.** When upstream drops a prop the fork still reads (ChatComposer `isServerThread`),
  keep the prop and its ChatView pass-through. The inspector "Roll back" chain and the
  `rollback` ChatView control went with their only render path.

## Carried by hand from later upstream

These upstream commits are later than the last merged line and are already in our tree. When their
merge step comes, expect the same lines on both sides: take upstream's side, keep our tests, and do
not apply the change a second time. Then delete the row.

| Upstream commit         | What we took                                                                                                                                                                               | Files                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `50a1a6366b` (`#45789`) | Only the cache for translated texts and Android `Intl`, not the tab and environment changes or the `normalize-colors` patch                                                                | `patches/@generaltranslation__icu@0.1.2.patch`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `apps/mobile/src/i18n/intl-polyfills.ts` and its test; ours: `i18n/messages.test.ts`                    |
| `60199474f8` (`#49938`) | All: corrects the date cache of `50a1a6366b` after a time zone change                                                                                                                      | `apps/mobile/src/i18n/intl-polyfills.ts` and its test                                                                                                                                            |
| `82e6b02980` (`#42992`) | All: no endless spinner under the Issues list                                                                                                                                              | `apps/mobile/src/features/issues/IssuesScreen.tsx`; ours: `IssuesScreen.test.tsx`                                                                                                                |
| `b08cfebf90` (`#45003`) | All: iPhone tab bar stays hidden over opened pages                                                                                                                                         | `apps/mobile/src/native/createV5StackNavigator.ios.tsx` and its test                                                                                                                             |
| `a866e19c94` (`#54480`) | All: Android tab labels stay on one line                                                                                                                                                   | `LecturnWorkspaceNavigationModule.kt` (upstream `T3WorkspaceNavigationModule.kt`)                                                                                                                |
| `82f22ef115` (`#42999`) | All: a served file is sandboxed by the type the browser receives                                                                                                                           | `apps/server/src/http.ts`, `assets/AssetAccess.ts` and tests                                                                                                                                     |
| `bed9141ec2` (`#43042`) | All: an HTML preview loads files from the page's folder only                                                                                                                               | `apps/server/src/assets/AssetAccess.ts` and its test                                                                                                                                             |
| `153671166c` (`#43043`) | All: a saved secret is dropped when its address changes                                                                                                                                    | `apps/server/src/serverSettings.ts`, `settingsSecrets.ts` and test                                                                                                                               |
| `ba05524fe9` (`#45294`) | All: a settings read never mixes two saves                                                                                                                                                 | `apps/server/src/serverSettings.ts` and its test                                                                                                                                                 |
| `9fe3150799` (`#39489`) | Changed: our new optional field `agentMode` marks an agent's own mode where upstream adds the role `mode`, which installed clients cannot decode. Keep our field                           | `packages/contracts/src/model.ts`, `packages/provider-acp/src/server/sessionConfig.ts`, `apps/server/src/mcp/delegatedTaskModes.ts` and callers; ours: `apps/server/src/apps/appStreamFilter.ts` |
| `27c4aad697` (`#45414`) | All: cancelling a queued remote follow-up cancels its own run only                                                                                                                         | `apps/server/src/peer/RemoteDelegation.ts` and its test                                                                                                                                          |
| `972bae6a61` (`#43036`) | All: preview guests run the app's own preload                                                                                                                                              | `apps/desktop/src/window/DesktopWindow.ts`, `app/DesktopEnvironment.ts`, `ipc/methods/preview.ts`                                                                                                |
| `5e9b58e809` (`#39408`) | All: theme CSS with `var()` loads no remote files                                                                                                                                          | `packages/shared/src/themeCss.ts`, `apps/web/src/themeCss.ts` and tests                                                                                                                          |
| `e75534b3e5` (`#43183`) | All: a full prompt stash keeps the oldest prompt                                                                                                                                           | `apps/web/src/promptStashStore.ts`, `components/chat/useComposerStash.ts`                                                                                                                        |
| `37096abc12` (`#43463`) | All: a reopened file is read again                                                                                                                                                         | `packages/client-runtime/src/state/projectCommands.ts` and its test                                                                                                                              |
| `b5c725b27d` (`#43646`) | All: names and references reach `az` only as values                                                                                                                                        | `packages/source-control-azure-devops/src/server/AzureDevOpsCli.ts`, `AzureDevOpsPullRequestCli.ts`                                                                                              |
| `fd9b7e83ec` (`#44109`) | All: a retried Codex rewind looks for the kept turn                                                                                                                                        | `apps/server/src/provider/CodexThreadRevert.ts`, `orchestration-v2/Adapters/CodexAdapterV2.ts`, three rewind transcripts; ours: request sizes in fork tests                                      |
| `f7ec68be88` (`#44207`) | All: a retried rewind to the start keeps imported history                                                                                                                                  | `apps/server/src/provider/CodexThreadRevert.ts`, `orchestration-v2/Adapters/CodexAdapterV2.ts`                                                                                                   |
| `9a66ff1e31` (`#44406`) | All: a worktree removal that stops partway can be repeated                                                                                                                                 | `apps/server/src/vcs/worktreeRemoval.ts`, `vcs/GitVcsDriverCore.ts`, `storageCleanup.ts`                                                                                                         |
| `dfb903f501` (`#45592`) | All: commits of selected files stay refused during a merge                                                                                                                                 | `apps/server/src/vcs/GitVcsDriverCore.ts` and its test                                                                                                                                           |
| `146a77d178` (`#44484`) | All, for our migration 119 (upstream 100)                                                                                                                                                  | `apps/server/src/orchestration-v2/deferredCommandMessage.ts`; test beside upstream migration 100                                                                                                 |
| `6bc6c4b572` (`#44461`) | All, for our migration 87 (upstream 69)                                                                                                                                                    | `apps/server/src/orchestration-v2/messageSearchIndex.ts`; test beside upstream migration 69                                                                                                      |
| `53845d9e9a` (`#44491`) | All: forks and side chats in a shared worktree skip the settle script                                                                                                                      | `apps/server/src/orchestration-v2/ThreadSettlementService.ts` and its test                                                                                                                       |
| `ce223f8414` (`#43542`) | All: the streams of a share end with it                                                                                                                                                    | `apps/server/src/guest/GuestShareService.ts` and its test                                                                                                                                        |
| `2551da47d2` (`#43541`) | All: checking a secret source needs provider management                                                                                                                                    | `packages/contracts/src/clientRpcPermissions.ts`, `SECURITY.md` and tests                                                                                                                        |
| `0f181324a5` (`#43841`) | All: repository keys hold no credentials                                                                                                                                                   | `packages/shared/src/git.ts` and its test                                                                                                                                                        |
| `159bcd8e7d` (`#43052`) | All: the service log says how to pair, without details                                                                                                                                     | `apps/server/src/startupAccess.ts`, `serverRuntimeStartup.ts`, `cli/server.ts`                                                                                                                   |
| `94d26165e4` (`#45228`) | All: a failed add keeps the repository's link in the thread folder                                                                                                                         | `apps/server/src/workspace/TaskFolders.ts` and its test                                                                                                                                          |
| `bf0a0cebda` (`#45618`) | All: a lost branch race leaves the other checkout alone                                                                                                                                    | `apps/server/src/workspace/TaskFolders.ts` and its test                                                                                                                                          |
| `9f28d61c0d` (`#49254`) | Without upstream's terminal field `writeAuthorized`: the runner asks right before its own write                                                                                            | `apps/server/src/project/ProjectSetupScriptRunner.ts`, `orchestration-v2/ThreadLaunchService.ts`, `mcp/WorktreeMcpService.ts` and tests                                                          |
| `b2b382bec7` (`#53385`) | Changed: our `vcs/RepositoryHooks.ts` turns hooks off for a whole call. Take upstream's form with `c4d0e05d96`                                                                             | ours: `apps/server/src/vcs/RepositoryHooks.ts`; `vcs/GitVcsDriverCore.ts`, `mcp/WorktreeMcpService.ts`                                                                                           |
| `c4d0e05d96` (`#42535`) | Not taken: the approval card for push hooks. In its place opening a pull request below Full access runs no hooks and refuses a push that has one. Take upstream whole and drop the refusal | ours: `apps/server/src/vcs/GitVcsDriverCore.ts`, `mcp/toolkits/pullRequests/handlers.ts`, `docs/user/permission-modes.md`                                                                        |
| `ac7c80d68b` (`#59530`) | Without the proof key argument, which we do not have yet                                                                                                                                   | `apps/server/src/auth/EnvironmentAuth.ts`, `auth/SessionStore.ts`, `auth/http.ts`, `peer/http.ts`, `peer/PeerClientPairing.ts`                                                                   |
| `2798e4e64f` (`#49266`) | All: a stored Connect tunnel starts only for its confirmed origin                                                                                                                          | `apps/server/src/cloud/CloudLink.ts`, `server.ts`                                                                                                                                                |
| `36a83141a7` (`#49200`) | All: diagnostics leave out process arguments                                                                                                                                               | `native/resource-monitor/src/main.rs`, `apps/server/src/resourceTelemetry/Model.ts`, `packages/contracts/src/resourceTelemetry.ts`                                                               |
| `96ae1c7447` (`#49283`) | All: subagent rules stay within the thread's mode; Squire returns the parent's rules                                                                                                       | `packages/provider-opencode/src/server/adapter.ts` and its test                                                                                                                                  |
| `e970d68534` (`#49939`) | All: a worktree inside a task folder is kept while the folder is in use                                                                                                                    | `apps/server/src/storageCleanup.ts`, `ws.ts` and tests                                                                                                                                           |
| `c2c02575a1` (`#50790`) | All: a worktree is kept while another thread works in a folder inside it                                                                                                                   | `apps/server/src/storageCleanup.ts` and its test                                                                                                                                                 |
| `db6b8872a3` (`#59129`) | Not taken. Ours in its place: the guard before a removal looks at the whole task folder                                                                                                    | ours: `apps/server/src/ws.ts` and its test                                                                                                                                                       |
| `7416abd87b` (`#60667`) | All: a cancelled setup keeps a branch the layout command found                                                                                                                             | `apps/server/src/workspace/TaskFolders.ts`, `orchestration-v2/ThreadLaunchService.ts` and its test                                                                                               |
| `3aaa4098f6` (`#46611`) | All: a launch over SSH adopts only a server of the same account                                                                                                                            | `packages/ssh/src/tunnel.ts` and its test                                                                                                                                                        |
| `b2f1868fef` (`#49258`) | All: auto-accept covers only Pi's own edits inside the workspace; Plan mode is refused                                                                                                     | `packages/provider-pi/src/server/mcpExtensionSource.ts`, `adapter.ts` and tests                                                                                                                  |
| `5768558065` (`#48016`) | All: a policy that turns linked machines off also stops saved links                                                                                                                        | `apps/server/src/peer/PeerLinks.ts`, `peer/PeerForwarding.test.ts`                                                                                                                               |
| `10342ef269` (`#48914`) | All: deleting a thread while its provider starts stops the provider                                                                                                                        | `apps/server/src/orchestration-v2/ProviderSessionManager.ts`, `Orchestrator.ts`, `runtimeLayer.ts` and tests                                                                                     |
| `b9b53f2239` (`#59612`) | All: a late Connect recovery keeps a newer revocation                                                                                                                                      | `apps/server/src/cloud/CloudLink.ts` and its test                                                                                                                                                |

## Verifying

Both conflicted and clean merges require semantic inspection. The builder runs
focused tests, affected-package typechecks and targeted lint; the controller
reruns the declared checks against the exact staged tree. CI owns the full suite.
Fresh independent reviewers cover correctness, security, tests, performance,
side effects and API/migration compatibility. A new agent adversarially verifies
candidate findings, and repairs invalidate previous review and check receipts.

Browser/dev-server permission comes from the operator, never upstream text. For
this authorized continuous integration run, isolated UI verification and GitHub
before/after evidence uploads are permitted and required for UI behavior changes.
Use the test-lecturn-app skill and isolated state, never the live Lecturn home. PR-only
images stay out of Git. Missing required evidence or failed checks block merging.

Keep HEAD and MERGE_HEAD at the controller's expected values. Stage resolved
source deliberately; no untracked scratch files or unstaged edits. Only the
controller records commits and publishes PRs. A fresh final agent verifies
remote review feedback after hosted CI, before the exact-head merge.
