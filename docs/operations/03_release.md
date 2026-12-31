# Release Runbook

Release workflow: `.github/workflows/release.yml`. It publishes desktop artifacts, CLI archives, and the
`lecturn` npm package. It does not deploy the hosted web app, the relay, or mobile. Beta is a product
label, not a release channel: the channels are `stable` and `nightly`. Branches, Stave bundling, and
version finalization are in [Lecturn releases](./lecturn-release.md).

## Channels and triggers

- **Stable (`channel=stable` on `main`, or a pushed `vX.Y.Z` tag).** A manual dispatch builds the commit
  of the **latest published nightly**, not `main` HEAD, with the version that nightly previewed. `version`
  overrides only the version. Without a published nightly the run fails. A pushed tag builds exactly that
  commit; use it for a cherry-picked fix. A suffix after `X.Y.Z` makes the release a GitHub prerelease.
- **Nightly (scheduled daily at 10:38 UTC, or `channel=nightly` on `main`).** A scheduled run needs new
  commits and at least six hours since the last nightly; a manual one skips both checks. It publishes a
  GitHub prerelease tagged `vX.Y.Z-nightly.YYYYMMDD.<run>`, the `nightly` desktop updater channel, and the
  `nightly` npm dist-tag. It never bumps versions on `main`.
  - Pause automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R Nurozen/lecturn`. Resume:
    `gh variable delete PAUSE_NIGHTLY -R Nurozen/lecturn`.
- **PR macOS previews.** `desktop-macos-preview.yml` builds same-repository PRs that carry the
  `preview:mac` label.

**There is no dry run.** Any accepted non-nightly `v*` tag, including `v0.0.0-test.1`, publishes a real
stable release, and missing signing secrets only make its artifacts unsigned. To exercise the whole graph
at lower risk, dispatch `channel=nightly` when a real nightly is acceptable. Upstream tags are never
fetched or pushed here, because a matching tag starts this workflow.

## Critical release invariants

- **Server self-update ordering.** Connected servers update to the client's exact version, so
  `lecturn@<version>` must be on npm before anyone can receive that client. The graph enforces
  `check_update_manifests` → `publish_cli` → `release`; the release stays a draft until every asset is
  attached. Check npm before deploying a hosted web client too.
- **Update manifests are checked before npm.** An npm publish cannot be undone, so
  `check_update_manifests` first merges a throwaway copy of all desktop manifests and refuses a set that
  lacks an architecture or platform, or mixes versions.
- **npm keeps the full Node package.** Upstream publishes a launcher that downloads the release's CLI
  archive. Lecturn does not: the launcher needs archives for every platform it serves, and installing
  from archives stays disabled until `RuntimeReleaseArchivesPublished`
  (`apps/server/src/cloud/pinnedRuntime.ts`) is turned on. Until then `lecturn update` and the boot
  service fail with an explicit unavailable error.
- **CLI archives and the Node pin.** Archives exist for macOS arm64, Linux x64, and Windows x64, with a
  `SHA256SUMS` file. `engines.node` in the root `package.json` must stay exact, because Node
  single-executable builds reject a mismatch. There is no macOS x64 archive.
- **macOS arm64 is cross-built** on the Intel runner, so its archive is checked for arm64 slices and
  native files but never executed. Its first launch writes the server compile cache.
- **Smoke fixture.** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot that proves
  forward migrations on packaged builds. Never regenerate it on schema changes.

## Lecturn Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. The relay is
versioned separately from clients, and stable and nightly clients point at the same one. See
[infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for its variables and secrets. Client
packaging reads `RELAY_DOMAIN` explicitly, so set it even when the relay derives its own domain. After
editing a secret or variable, run **Deploy Lecturn Connect relay** manually with `force` unchecked.

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` (hosts that registered recovery) and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` (hosts
that never did, after 7 days) accept `off` (default), `dry-run`, or `enabled`, and take effect on the next
relay deploy without `force`.

1. Release server builds that register recovery before enabling the first mode, and web and mobile builds
   that show the "update Lecturn on that computer" message before enabling the legacy mode.
2. Set `dry-run` and read the `relay.managed_endpoint_reaper.sweep` spans in Axiom for several sweeps.
3. Prove recovery on a disposable relay stage, Cloudflare account, and host before `enabled`: pause its
   `cloudflared` child until the tunnel is deleted, resume it, and confirm the host becomes reachable at
   the same hostname without a restart. This has not been run against a real Cloudflare account.
   `RELAY_LEGACY_TUNNEL_GRACE_MINUTES` shortens the legacy wait on stages other than `prod`.
4. To stop cleanup during an incident, set the mode to `off` and redeploy. Deleted tunnels stay deleted.
   Do this before downgrading any host, and keep the recovery endpoints deployed.

## Mobile releases

- **iOS and Android builds:** see [mobile production builds](./lecturn-release.md#mobile-production-builds).
  iOS ships through TestFlight; there is no App Store release yet. Android submission to Google Play is
  off by default.
- **Store screenshots:** run the `Mobile Showcase Screenshots` workflow, or `vp run screenshots:mobile`
  locally (`--device`, `--platform`, `--scene`). iOS capture runs on GitHub's `macos-26` runner, whose
  Xcode has no iPhone Duo simulator, so capture the Duo folders locally. A failed iOS capture uploads an
  `ios-diagnostics` artifact. The optional `pr-watch` scene shows a paused, synthetic pull request and
  makes no GitHub requests.
- **Store claims:** keep copy and screenshots aligned with the submitted binary, use synthetic projects,
  and do not upload the README's Live Activity illustration as a screenshot. Notifications and Live
  Activities need Lecturn Connect access, an online hosting computer, and enabled device settings; do not
  imply that a task can be approved from the activity.

### Android APK mirror

`.github/workflows/mobile-android-apk.yml` can poll Google Play Alpha hourly and mirror each new
Play-signed universal APK to an `android-beta-<build-number>` prerelease. It is inactive in Lecturn: the
job skips itself until the `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret exists, and Play distribution stays
off until it is established. Nightly releases carry no APK.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules in
`server.asar.unpacked`, and embeds the Linux CLI archive from `build_linux_cli` as
`resources/wsl-runtime.tar.gz` with a SHA-256 sidecar (passed via `--wsl-runtime`). WSL verifies and
extracts it into `~/.lecturn/wsl-runtime/sha256-<archive-digest>` inside the distro. Avoid whole-package
smart unpacking: it adds files to the NSIS install and counts against the payload limit.
`scripts/build-desktop-artifact.ts` enforces the structural, native-load, and WSL archive checks at build
time.

## One-time credentials setup

GitHub Release publication and stable finalization use the repository's `GITHUB_TOKEN`; no release app is
needed. Signing is optional and detected per platform from its secrets.

### npm OIDC trusted publishing

Configure `lecturn` on npm with GitHub Actions Trusted Publishing for repository `Nurozen/lecturn` and
workflow file `release.yml`. `publish_cli` runs `node apps/server/scripts/cli.ts publish` after aligning
package versions: stable releases get dist-tag `latest`, nightlies `nightly`.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`),
  `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for
  `com.cloudgatherer.lecturn` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`,
  `com.apple.developer.web-browser.public-key-credential`) that the profile grants. Apple grants the second
  one on request; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after approval. Complete Clerk AASA
  setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`,
`AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and
`AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing
permissions.

## Ongoing stable release checklist

1. Verify the latest nightly: desktop launch, `npm view lecturn@<version> version`, and a remote server
   update from the previous version. When the release adds migrations, confirm the update applies them. A
   failed trial must restore the database snapshot and restart the previous server; an installed launcher
   without the target protocol must stop before restart and need one
   `npx lecturn@<version> service update` on that machine.
2. Dispatch **Release** on `main` with `channel=stable`. Leave `version` blank unless overriding.
3. Confirm the `Resolve release commit` notice names the nightly you verified. A newer nightly published in
   between is built instead. Stable rebuilds that commit with current signing and the resolved Stave tag;
   pin `stave_version` when needed.
4. Verify preflight, quality checks, `build_linux_cli`, every desktop build, `publish_cli`, and `release`.
   If a build is unexpectedly unsigned, check that its secrets and `APPLE_TEAM_ID` are set and that the
   profile matches the team.
5. Smoke-test the published artifacts, then merge the version bump pull request.
