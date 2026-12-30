# Lecturn Connect setup

Deployment and client configuration for Lecturn Connect. See [Lecturn Connect](../internals/06_lecturn-connect.md) for trust boundaries and [infra/relay/README.md](../../infra/relay/README.md#deployment) for relay provisioning.

## Public application configuration

Lecturn Connect is disabled in a fresh clone. Copy `.env.example` to `.env` for production, or set these public identifiers in `.env` / `.env.local` (process env > `.env.local` > `.env`):

```dotenv
LECTURN_CLERK_PUBLISHABLE_KEY=<publishable key>
LECTURN_CLERK_JWT_TEMPLATE=<JWT template name>
LECTURN_CLERK_CLI_OAUTH_CLIENT_ID=<public OAuth application client ID>
LECTURN_RELAY_URL=https://relay.example.com
```

`CLERK_SECRET_KEY` belongs only in relay secrets, never in client config. Client and bundled-server builds embed these values at build time; EAS preview/production environments need the publishable key, JWT template, and relay URL.

## Clerk setup

### CLI OAuth application

Create a public OAuth application in Clerk (authorization code + PKCE):

1. Redirect URI: `http://127.0.0.1:34338/callback`
2. Scopes: `openid`, `profile`, `email`, `offline_access`
3. Enable **Device authorization grant** (required for headless/SSH login; Clerk enables it per account on request).
4. Set `LECTURN_CLERK_CLI_OAUTH_CLIENT_ID` to its public client ID.

### JWT template

Create a Clerk JWT template named `lecturn-relay` with `{ "aud": "lecturn-relay" }`. Set `LECTURN_CLERK_JWT_TEMPLATE=lecturn-relay` on clients and `CLERK_JWT_AUDIENCE=lecturn-relay` on the relay.

### Desktop OAuth redirects

Enable Clerk's Native API, add `lecturn-dev://app/` and `lecturn://app/` to the SSO redirect allowlist, and add `lecturn-dev://app` and `lecturn://app` to `allowed_origins` via `PATCH https://api.clerk.com/v1/instance` (preserving existing entries).

### Android native sign-in redirects

In Clerk **Native applications > Allowlist for mobile SSO redirect**, allow each variant's callback:

| Variant     | Callback                                             |
| ----------- | ---------------------------------------------------- |
| Development | `clerk://com.cloudgatherer.lecturn.dev.callback`     |
| Preview     | `clerk://com.cloudgatherer.lecturn.preview.callback` |
| Production  | `clerk://com.cloudgatherer.lecturn.callback`         |

### Restricting sign-ups

Use Clerk's allowlist or Restricted mode for new sign-ups (an enabled empty allowlist blocks all sign-ups). Ban the account in Clerk to revoke existing sessions.

### Account deletion webhook

Off in Lecturn. The relay has a `user.deleted` webhook at `https://<relay domain>/v1/webhooks/clerk`, and
without `CLERK_WEBHOOK_SIGNING_SECRET` it answers 404. Leave the secret unset: the deletion job removes
tunnels and upstream's relay rows, but not Lecturn's billing, team, Decisions, gateway, and push-ownership
rows. Add those tables to
[`AccountDeletion.ts`](../../infra/relay/src/accounts/AccountDeletion.ts) with tests before anyone turns it
on. Each deletion would be a row in `relay_account_deletions`, pending while `completed_at` is null and
retried by the five-minute cron. Export that table before restoring the relay database from a backup, then
add the missing rows and set `completed_at` back to null so the restored data is deleted again.

## Android FCM push setup

The relay sends Android push notifications directly via FCM HTTP v1 (no Expo Push account required):

1. Register each Android package (`com.cloudgatherer.lecturn.{dev,preview}` / `com.cloudgatherer.lecturn`) in Firebase and download `google-services.json`.
2. Pass `LECTURN_ANDROID_GOOGLE_SERVICES_FILE=/abs/path/google-services.json` when prebuilding/building locally or as an EAS file variable (available to fingerprint generation as well).
3. Enable the FCM API and store the Firebase service-account JSON only in the relay's `FCM_SERVICE_ACCOUNT` secret (never in EAS app env or the repo). Set `APNS_ENABLED=false` for an Android-only relay stage.
4. For local smoke/watch verification without deploying a relay, use `vp run push:android:smoke` and `vp run push:android:watch` from `infra/relay`.
5. The relay holds alerts while the user is present in the publishing environment, and a connected phone
   app in the foreground counts as present. To test foreground alerts for other threads, use an environment
   that phone is not connected to.

## Desktop passkeys

For a signed macOS build (`com.cloudgatherer.lecturn`):

1. Create an explicit macOS App ID with **Associated Domains** and a matching distribution provisioning profile.
2. In Clerk Native API settings, add an iOS app with the same Apple Team ID and bundle ID, and verify `https://<frontend-api>/.well-known/apple-app-site-association` includes `<TEAM_ID>.com.cloudgatherer.lecturn`.
3. Configure signing per [Apple signing and notarization](./03_release.md#apple-signing-and-notarization-macos). Local signed builds use `LECTURN_APPLE_TEAM_ID`, `LECTURN_MACOS_PROVISIONING_PROFILE`, and optionally `LECTURN_CLERK_PASSKEY_RP_DOMAINS`. Bump the build version after changing Associated Domains so macOS refreshes cached Shared Web Credentials.

Unsigned `dev:desktop` cannot exercise passkeys. For renderer HMR with passkeys, launch an installed signed build against `vp run dev:web`:

```sh
VITE_DEV_SERVER_URL=http://127.0.0.1:5733 LECTURN_PORT=13773 \
  "/Applications/Lecturn (Alpha).app/Contents/MacOS/Lecturn (Alpha)"
```
