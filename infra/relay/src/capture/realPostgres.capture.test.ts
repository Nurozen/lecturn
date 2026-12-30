// Throwaway check: the relay's three new migrations and its routes on a real Postgres server.
// Runs only with RELAY_CAPTURE_DATABASE_URL, an empty database. Everything in it is made up;
// Clerk, Cloudflare and APNs are stubs in this file and nothing leaves the machine.
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { RelayApi } from "@lecturn/contracts/relay";
import { computeDpopAccessTokenHash } from "@lecturn/shared/dpop";
import { RELAY_ACTIVITY_PUBLISH_TYP, RELAY_LINK_PROOF_TYP } from "@lecturn/shared/relayJwt";

import * as AccountDeletion from "../accounts/AccountDeletion.ts";
import * as AgentActivityPublisher from "../agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "../agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "../agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "../agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "../agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "../agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";
import * as Devices from "../agentActivity/Devices.ts";
import * as FcmAssertionSigner from "../agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "../agentActivity/FcmClient.ts";
import * as FcmDeliveries from "../agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "../agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "../agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "../agentActivity/MobileRegistrations.ts";
import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import { parseBillingConfig } from "../billing/BillingConfig.ts";
import * as BillingService from "../billing/BillingService.ts";
import * as ManagedAccess from "../billing/ManagedAccess.ts";
import * as ManagedReservations from "../billing/ManagedReservations.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import { parseDecisionsConfig } from "../decisions/DecisionsConfig.ts";
import { decisionsLayer } from "../decisions/DecisionsService.ts";
import { managedEndpointTunnelNameForKey } from "../deploymentConfig.ts";
import * as CloudflareApiPause from "../environments/CloudflareApiPause.ts";
import * as EnvironmentConnector from "../environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as EnvironmentPublishSignatures from "../environments/EnvironmentPublishSignatures.ts";
import * as EnvironmentRelinks from "../environments/EnvironmentRelinks.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "../environments/ManagedEndpointReaper.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import { parseExtensionsConfig } from "../extensions/ExtensionsConfig.ts";
import { extensionsLayer } from "../extensions/ExtensionsService.ts";
import * as HeldHooks from "../hooks/HeldHooks.ts";
import * as HookForwarder from "../hooks/HookForwarder.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import * as RelayHttpApi from "../http/Api.ts";
import { decisionsApi } from "../http/DecisionsApi.ts";
import { extensionsApi } from "../http/ExtensionsApi.ts";
import * as MobileTelemetry from "../mobileTelemetry/MobileTelemetry.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";
import { TeamBillingService } from "../teams/TeamBillingService.ts";
import * as WebCrypto from "../WebCrypto.ts";

// The bearer is the made-up account id itself.
vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(),
  verifyToken: vi.fn(async (token: string) => {
    if (!token.startsWith("acct_")) throw new Error("unknown token");
    return { sub: token, aud: "lecturn-relay" };
  }),
}));

const url = process.env.RELAY_CAPTURE_DATABASE_URL ?? "";
const here = NodePath.dirname(NodeUrl.fileURLToPath(import.meta.url));
const headMigrations =
  process.env.RELAY_CAPTURE_HEAD_MIGRATIONS ??
  NodePath.resolve(here, "../../migrations/postgres");
const mainMigrations = process.env.RELAY_CAPTURE_MAIN_MIGRATIONS ?? "";
const newMigrations = [
  "20261118203809_relay_write_churn",
  "20261124174410_account_deletions",
  "20261124194802_account_deletion_trail",
];
const issuer = "https://relay.example.test";
const DAY = 86_400_000;
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

const pem = {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
} as const;
const mintKeys = NodeCrypto.generateKeyPairSync("ed25519", pem);
const oldKeys = NodeCrypto.generateKeyPairSync("ed25519", pem);
const newKeys = NodeCrypto.generateKeyPairSync("ed25519", pem);
const otherKeys = NodeCrypto.generateKeyPairSync("ed25519", pem);
const apnsKeys = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256", ...pem });
const phoneKeys = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const signEnvironment = (payload: object, typ: string, privateKey: string) => {
  const input = `${b64({ alg: "EdDSA", typ })}.${b64(payload)}`;
  return `${input}.${NodeCrypto.sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
};
const dpopProof = (method: string, htu: string, accessToken?: string) => {
  const { crv, kty, x, y } = phoneKeys.publicKey.export({ format: "jwk" });
  const input = `${b64({ typ: "dpop+jwt", alg: "ES256", jwk: { crv, kty, x, y } })}.${b64({
    htm: method,
    htu,
    jti: NodeCrypto.randomUUID(),
    iat: Math.floor(Date.now() / 1_000),
    ...(accessToken ? { ath: computeDpopAccessTokenHash(accessToken) } : {}),
  })}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(input), {
    key: phoneKeys.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${input}.${signature.toString("base64url")}`;
};

// ---- Alchemy's own migration runner, the one a deploy uses, on a plain connection ----

const requireFromPlanetscale = NodeModule.createRequire(
  NodeFs.realpathSync(
    NodeModule.createRequire(NodePath.resolve(headMigrations, "../../package.json")).resolve(
      "@alchemy.run/planetscale",
    ),
  ),
);
const migrate = async (dir: string) => {
  const sqlMigrations = await import(
    NodeUrl.pathToFileURL(requireFromPlanetscale.resolve("@alchemy.run/sql/Migrations")).href
  );
  await Effect.runPromise(
    sqlMigrations
      .runMigrations({
        input: { dir, table: "relay_migrations" },
        stamped: { table: "relay_migrations" },
        withExecutor: (apply: unknown) =>
          sqlMigrations.withPgExecutor({ connectionString: url }, apply),
      })
      .pipe(Effect.provide(NodeServices.layer)),
  );
};

const layerDatabase = Layer.effect(RelayDb.RelayDb, PgDrizzle.makeWithDefaults()).pipe(
  // `prepare: false` as in worker.ts.
  Layer.provide(
    PgClient.layer({ url: Redacted.make(url), prepare: false, connectTimeout: "5 seconds" } as never),
  ),
);
const database = ManagedRuntime.make(layerDatabase);
const query = (text: string) =>
  database.runPromise(
    Effect.gen(function* () {
      const { $client: sql } = yield* RelayDb.RelayDb;
      return (yield* sql.unsafe(text)) as ReadonlyArray<Record<string, unknown>>;
    }),
  );
const one = async (text: string) => Object.values((await query(text))[0] ?? {})[0];

const checksums = async () => {
  const tables = await query(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('relay_migrations','relay_account_deletions') ORDER BY 1",
  );
  const result: Record<string, unknown> = {};
  for (const { tablename } of tables) {
    result[String(tablename)] = await one(
      `SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') FROM "${String(tablename)}" t`,
    );
  }
  return result;
};
const applied = () => query("SELECT t::text AS row FROM relay_migrations t ORDER BY 1");
const shape = () =>
  query(
    `SELECT 'c' AS kind, table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default,'') AS item
       FROM information_schema.columns WHERE table_schema='public'
     UNION ALL SELECT 'i', indexdef FROM pg_indexes WHERE schemaname='public'
     UNION ALL SELECT 'o', relname || ' ' || coalesce(reloptions::text,'') FROM pg_class WHERE relnamespace='public'::regnamespace
     ORDER BY 1, 2`,
  );

// ---- Made-up accounts ----

const oldCredential = "lecturnenv_madeup_old_credential";
const oldTunnel = managedEndpointTunnelNameForKey("prod", "0123456789abcdef");
const seed = async () => {
  const now = iso();
  const preferences = JSON.stringify({
    liveActivitiesEnabled: true,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  });
  const oldKey = oldKeys.publicKey.trim();
  const hash = NodeCrypto.createHash("sha256").update(oldCredential).digest("base64url");
  const statements = [
    `INSERT INTO relay_mobile_devices(user_id,device_id,label,platform,ios_major_version,app_version,bundle_id,aps_environment,push_token,push_to_start_token,preferences_json,created_at,updated_at)
       VALUES('acct_old','iphone-old','Old iPhone','ios',26,'1.0.4','com.example.lecturn','sandbox','aa11','bb22','${preferences}','${now}','${now}')`,
    `INSERT INTO relay_mobile_devices(user_id,device_id,label,platform,android_api_level,app_version,preferences_json,created_at,updated_at)
       VALUES('acct_old','android-old','Old Android','android',36,'1.0.4','${preferences}','${now}','${now}')`,
    `INSERT INTO relay_push_token_owners VALUES('push','aa11','iphone-old'),('push-to-start','bb22','iphone-old')`,
    `INSERT INTO relay_live_activities(user_id,device_id,activity_push_token,created_at,updated_at) VALUES('acct_old','iphone-old','cc33','${now}','${now}')`,
    `INSERT INTO relay_environment_links(user_id,environment_id,environment_label,environment_public_key,endpoint_http_base_url,endpoint_ws_base_url,endpoint_provider_kind,managed_tunnels_enabled,created_at,updated_at)
       VALUES('acct_old','env-old','Old Mac','${oldKey}','https://old.connect.example.test/','wss://old.connect.example.test/','cloudflare_tunnel',true,'${now}','${now}')`,
    `INSERT INTO relay_environment_link_owners(environment_id) VALUES('env-old')`,
    `INSERT INTO relay_managed_endpoint_allocations(user_id,environment_id,hostname,tunnel_id,tunnel_name,dns_record_id,ready_at,origin,created_at,updated_at)
       VALUES('acct_old','env-old','old.connect.example.test','tunnel-old','${oldTunnel}','dns-old','${now}','{"localHttpHost":"127.0.0.1","localHttpPort":3773}','${now}','${now}')`,
    `INSERT INTO relay_managed_tunnel_limits VALUES('acct_old',5,'${now}','${now}')`,
    `INSERT INTO relay_environment_credentials(credential_id,environment_id,environment_public_key,credential_hash,created_at,updated_at)
       VALUES('madeup_old','env-old','${oldKey}','${hash}','${now}','${now}')`,
    `INSERT INTO relay_dpop_proofs SELECT 'thumb'||i, 'jti'||i, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM generate_series(1,20000) i`,
    `INSERT INTO relay_delivery_attempts(id,created_at,user_id,environment_id,thread_id,device_id,kind,source_job_id,apns_status)
       SELECT 'old-'||i, '${now}', 'acct_old', 'env-old', 'thread-'||(i%40), 'iphone-old', 'push_notification', 'job-'||i, 200 FROM generate_series(1,20000) i`,
  ];
  for (const statement of statements) await query(statement);
};
const activity = (environmentId: string, threadId: string, phase: string) => ({
  environmentId,
  threadId,
  projectTitle: "Made-up project",
  threadTitle: `Thread ${threadId}`,
  phase,
  headline: phase === "running" ? "Working" : "Approval needed",
  modelTitle: "Example model",
  updatedAt: iso(),
  deepLink: `lecturn://threads/${environmentId}/${threadId}`,
});

// ---- The relay as worker.ts puts it together, with Cloudflare, APNs and Clerk stubbed ----

const providerCalls: string[] = [];
const tunnels = new Map<string, { id: string; name: string }>([
  ["tunnel-old", { id: "tunnel-old", name: oldTunnel }],
]);
const configurations = new Map<string, unknown>();
const records = new Map<string, string>([["dns-old", "old.connect.example.test"]]);
const call = <A>(name: string, run: () => A) =>
  Effect.sync(() => {
    providerCalls.push(name);
    return run();
  });
const layerTunnels = ManagedEndpointProvider.layerTunnelClient({
  get: (id: string) =>
    Effect.suspend(() => {
      const tunnel = tunnels.get(id);
      return tunnel
        ? Effect.succeed({ ...tunnel, status: "down", connsInactiveAt: iso(-DAY) })
        : Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "get",
              tunnelId: id,
              cause: { _tag: "NotFound" },
            }),
          );
    }),
  list: (request: { name?: string }) =>
    call("tunnel.list", () => ({
      result: [...tunnels.values()].filter((t) => !request.name || t.name === request.name),
    })),
  create: (request: { name: string }) =>
    call("tunnel.create", () => {
      const tunnel = { id: `tunnel-${NodeCrypto.randomUUID()}`, name: request.name };
      tunnels.set(tunnel.id, tunnel);
      return tunnel;
    }),
  putConfiguration: (id: string, configuration: unknown) =>
    call("tunnel.put", () => void configurations.set(id, configuration)),
  getConfiguration: (id: string) =>
    Effect.sync(() => configurations.get(id) ?? { ingress: [] }),
  getToken: () => Effect.succeed("made-up-connector-token"),
  delete: (id: string) => call("tunnel.delete", () => void tunnels.delete(id)),
  disconnect: () => call("tunnel.disconnect", () => undefined),
} as never);
const layerDns = ManagedEndpointProvider.layerDnsClient({
  listRecords: (hostname: string) =>
    Effect.sync(() =>
      [...records].filter(([, name]) => name === hostname).map(([id]) => ({ id })),
    ),
  createRecord: (request: { name: string }) =>
    call("dns.create", () => {
      const id = `dns-${NodeCrypto.randomUUID()}`;
      records.set(id, request.name);
      return { id };
    }),
  updateRecord: () => call("dns.update", () => undefined),
  deleteRecord: (id: string) => call("dns.delete", () => void records.delete(id)),
} as never);

const apnsRequests: string[] = [];
const layerNoNetwork = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.sync(() => {
      apnsRequests.push(request.url);
      const ok = new URL(request.url).hostname.endsWith("push.apple.com");
      return HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: ok ? 200 : 599, headers: { "apns-id": "made-up" } }),
      );
    }),
  ),
);
const queue: unknown[] = [];

const origin = "https://app.example.test";
const billing = parseBillingConfig({ BILLING_MODE: "disabled", BILLING_APP_ORIGIN: origin });
const disabled = () => Effect.die("Teams are off here");
const layerCrypto = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const layerRuntime = Layer.empty.pipe(
  Layer.provideMerge(Layer.merge(BillingService.layer(billing), MobileRegistrations.layer)),
  Layer.provideMerge(AgentActivityPublisher.layer),
  Layer.provideMerge(EnvironmentConnector.layer),
  Layer.provideMerge(EnvironmentLinker.layer.pipe(Layer.provideMerge(EnvironmentRelinks.layer))),
  Layer.provideMerge(
    Layer.mergeAll(
      EnvironmentPublishSignatures.layer,
      ManagedEndpointReaper.layer,
      HeldHooks.layer,
      AccountDeletion.layer,
    ),
  ),
  Layer.provideMerge(
    ManagedEndpointProvider.layer.pipe(Layer.provideMerge(Layer.merge(layerTunnels, layerDns))),
  ),
  Layer.provideMerge(DpopProofs.layer),
  Layer.provideMerge(ApnsDeliveries.layer),
  Layer.provideMerge(
    FcmDeliveries.layer.pipe(
      Layer.provide(
        Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
          send: () => Effect.die("Android push is off here"),
        } as never),
      ),
      Layer.provideMerge(
        FcmClient.layer.pipe(
          Layer.provide(FcmAssertionSigner.layer),
          Layer.provide(
            Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle } as never),
          ),
        ),
      ),
    ),
  ),
  Layer.provideMerge(ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer))),
  Layer.provideMerge(
    ApnsDeliveryQueue.layer.pipe(
      Layer.provide(
        Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
          send: (body) =>
            Effect.sync(() => {
              // Through JSON, as a Cloudflare queue would carry it.
              queue.push(JSON.parse(JSON.stringify(body)));
            }),
        }),
      ),
    ),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      AgentActivityRows.layer,
      Devices.layer,
      Layer.succeed(HookInbox.HookInbox, {
        hold: () => Effect.succeed(true),
        wake: () => Effect.succeed(false),
        clear: () => Effect.void,
      }),
    ),
  ),
  Layer.provideMerge(EnvironmentCredentials.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      CloudflareApiPause.layer,
      EnvironmentLinks.layer,
      ManagedEndpointAllocations.layer,
      ManagedTunnelLimits.layer,
      ManagedAccess.layer(false, undefined, false, false),
      ManagedReservations.layer({ enabled: false }),
    ),
  ),
  Layer.provideMerge(
    Layer.merge(
      Layer.succeed(TeamBillingService, {
        checkout: disabled,
        preview: disabled,
        confirm: disabled,
        reconcile: disabled,
        portal: disabled,
        receiveWebhook: disabled,
        closeOrganization: disabled,
        processPending: () => Effect.void,
      } as never),
      decisionsLayer(parseDecisionsConfig({}), origin),
    ).pipe(
      Layer.provideMerge(
        extensionsLayer(parseExtensionsConfig({}), origin, Effect.succeed(undefined)),
      ),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(LiveActivities.layer, T3ChatAccounts.layer)),
  Layer.provideMerge(DeliveryAttempts.layer),
  Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
  Layer.provideMerge(RelayDb.RelayTransactions.layer.pipe(Layer.provideMerge(layerDatabase))),
  Layer.provideMerge(
    Layer.succeed(RelayConfiguration.RelayConfiguration, {
      relayIssuer: issuer,
      apns: {
        teamId: "TEAMMADEUP",
        keyId: "KEYMADEUP1",
        privateKey: Redacted.make(apnsKeys.privateKey),
        bundleId: "com.example.lecturn",
        environment: "sandbox",
      },
      apnsDeliveryJobSigningSecret: Redacted.make("made-up-job-secret"),
      clerkSecretKey: Redacted.make("made-up"),
      clerkPublishableKey: "pk_test_made_up",
      clerkJwtAudience: "lecturn-relay",
      cloudMintPrivateKey: Redacted.make(mintKeys.privateKey),
      cloudMintPublicKey: mintKeys.publicKey,
      managedEndpointBaseDomain: "connect.example.test",
      managedEndpointNamespace: "prod",
      managedEndpointCleanupMode: "off",
      legacyManagedEndpointCleanupMode: "off",
    }),
  ),
  Layer.provideMerge(layerCrypto),
  Layer.provideMerge(layerNoNetwork),
);

const runtime = ManagedRuntime.make(layerRuntime as unknown as Layer.Layer<never>);
const run = <A>(effect: Effect.Effect<A, unknown, never>) => runtime.runPromise(effect);
const use = <A>(effect: unknown) => run(effect as Effect.Effect<A, unknown, never>);

const layerApp = Layer.mergeAll(
  RelayHttpApi.layerHealthApi,
  RelayHttpApi.layerMetadataApi,
  RelayHttpApi.layerMobileApi,
  RelayHttpApi.layerClientApi,
  RelayHttpApi.layerTokenApi,
  RelayHttpApi.layerDpopClientApi,
  RelayHttpApi.layerServerApi,
  HookForwarder.layerApi.pipe(
    Layer.provide(HookForwarder.layer),
    Layer.provide(
      Layer.succeed(HookForwarder.HookRateLimiter, {
        allowHook: () => Effect.succeed(true),
        allowEndpoint: () => Effect.succeed(true),
      }),
    ),
  ),
  decisionsApi({ appOrigin: origin, additionalAppOrigins: [] }),
  extensionsApi({ appOrigin: origin, additionalAppOrigins: [] }),
  MobileTelemetry.layerApiDisabled,
  AccountDeletion.layerApi,
).pipe(
  Layer.provideMerge(RelayHttpApi.layerClientAuth),
  Layer.provideMerge(RelayHttpApi.layerDpopClientAuth),
  Layer.provideMerge(RelayHttpApi.layerEnvironmentAuth),
);

let app: { handler: (request: Request) => Promise<Response>; dispose: () => Promise<void> };
const request = async (
  method: string,
  path: string,
  options: { bearer?: string; dpop?: string; proof?: string; json?: unknown; form?: object } = {},
) => {
  // Cloudflare always sends the host; the proof check compares the full URL.
  const headers = new Headers({ host: new URL(issuer).host });
  if (options.bearer) headers.set("authorization", `Bearer ${options.bearer}`);
  if (options.dpop) headers.set("authorization", `DPoP ${options.dpop}`);
  if (options.dpop || options.proof || options.form)
    headers.set("dpop", options.proof ?? dpopProof(method, `${issuer}${path}`, options.dpop));
  if (options.json !== undefined) headers.set("content-type", "application/json");
  if (options.form) headers.set("content-type", "application/x-www-form-urlencoded");
  const response = await app.handler(
    new Request(`${issuer}${path}`, {
      method,
      headers,
      ...(options.json !== undefined ? { body: JSON.stringify(options.json) } : {}),
      ...(options.form
        ? { body: new URLSearchParams(options.form as Record<string, string>).toString() }
        : {}),
    }),
  );
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {}
  console.log(`${response.status} ${method} ${path}`);
  return { status: response.status, body };
};

const link = async (
  account: string,
  environmentId: string,
  keys: { publicKey: string; privateKey: string },
  managedTunnelsEnabled: boolean,
) => {
  const wants = { notificationsEnabled: true, liveActivitiesEnabled: true, managedTunnelsEnabled };
  const challenge = await request("POST", "/v1/client/environment-link-challenges", {
    bearer: account,
    json: wants,
  });
  expect(challenge.status, JSON.stringify(challenge.body)).toBe(200);
  const nowSeconds = Math.floor(Date.now() / 1_000);
  const proof = signEnvironment(
    {
      iss: `lecturn-env:${environmentId}`,
      aud: issuer,
      sub: environmentId,
      jti: NodeCrypto.randomUUID(),
      iat: nowSeconds,
      exp: nowSeconds + 300,
      challenge: challenge.body.challenge,
      environmentId,
      descriptor: {
        environmentId,
        label: "Made-up Mac",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "0.0.52",
        capabilities: { repositoryIdentity: true },
      },
      environmentPublicKey: keys.publicKey.trim(),
      endpoint: {
        httpBaseUrl: "http://127.0.0.1:3773/",
        wsBaseUrl: "ws://127.0.0.1:3773/",
        providerKind: "manual",
      },
      origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      scopes: [
        "agent_activity_notifications",
        ...(managedTunnelsEnabled ? ["managed_tunnels"] : []),
      ],
    },
    RELAY_LINK_PROOF_TYP,
    keys.privateKey,
  );
  return request("POST", "/v1/client/environment-links", {
    bearer: account,
    json: { proof, ...wants },
  });
};
const publish = (
  environmentId: string,
  threadId: string,
  phase: string,
  credential: string,
  privateKey: string,
) => {
  const nowSeconds = Math.floor(Date.now() / 1_000);
  const state = activity(environmentId, threadId, phase);
  const proof = signEnvironment(
    {
      iss: `lecturn-env:${environmentId}`,
      aud: issuer,
      sub: environmentId,
      jti: NodeCrypto.randomUUID(),
      iat: nowSeconds,
      exp: nowSeconds + 300,
      environmentId,
      threadId,
      state,
    },
    RELAY_ACTIVITY_PUBLISH_TYP,
    privateKey,
  );
  return request("POST", `/v1/environments/${environmentId}/threads/${threadId}/agent-activity`, {
    bearer: credential,
    json: { state, proof },
  });
};

describe.skipIf(!url)("relay on a real Postgres", () => {
  beforeAll(() => {
    app = HttpRouter.toWebHandler(
      HttpApiBuilder.layer(RelayApi).pipe(
        Layer.provide(layerApp),
        Layer.provide(layerRuntime),
        Layer.provide(HttpServer.layerServices),
      ) as never,
      { disableLogger: true },
    ) as never;
  });
  afterAll(async () => {
    await app.dispose();
    await runtime.dispose();
    await database.dispose();
  });

  it("migrates main's database with rows in it, changes no row, and does nothing twice", async () => {
    console.log(await one("SELECT version()"));
    expect(await one("SELECT count(*)::int FROM pg_tables WHERE schemaname='public'")).toBe(0);
    const names = NodeFs.readdirSync(mainMigrations).sort();
    expect(NodeFs.readdirSync(headMigrations).sort()).toEqual([...names, ...newMigrations]);

    await migrate(mainMigrations);
    expect(await applied()).toHaveLength(names.length);
    await seed();
    const before = await checksums();
    expect(before.relay_dpop_proofs).toMatch(/^20000:/);

    const started = Date.now();
    await migrate(headMigrations);
    console.log(`three migrations took ${Date.now() - started} ms`);
    expect(await checksums()).toEqual(before);
    expect(await applied()).toHaveLength(names.length + 3);
    expect(await one("SELECT to_regclass('idx_relay_dpop_proofs_expires_at')")).toBeNull();
    expect(
      await one("SELECT reloptions::text FROM pg_class WHERE relname='relay_delivery_attempts'"),
    ).toBe("{fillfactor=80}");
    expect(await one("SELECT count(*)::int FROM relay_account_deletions")).toBe(0);

    const [rows, objects] = [await applied(), await shape()];
    await migrate(headMigrations);
    expect(await applied()).toEqual(rows);
    expect(await shape()).toEqual(objects);
  });

  it("serves an account and a server linked before the migration", async () => {
    expect((await request("GET", "/health")).status).toBe(200);
    const v1 = await request("GET", "/v1/client/devices", { bearer: "acct_old" });
    expect(v1.body.devices.map((d: any) => d.deviceId)).toEqual(["iphone-old"]);
    const v2 = await request("GET", "/v2/client/devices", { bearer: "acct_old" });
    expect(v2.body.devices).toHaveLength(2);
    const environments = await request("GET", "/v1/environments", { bearer: "acct_old" });
    expect(environments.body.environments).toHaveLength(1);
    expect((await request("GET", "/v1/environments", { bearer: "nobody" })).status).toBe(401);

    // The new route, with the old credential.
    for (const enabled of [false, true]) {
      const preference = await request("POST", "/v1/environments/env-old/live-activity-preference", {
        bearer: oldCredential,
        json: { cloudUserId: "acct_old", liveActivitiesEnabled: enabled },
      });
      expect(preference).toEqual({ status: 200, body: { ok: true } });
      expect(
        await one("SELECT live_activities_enabled FROM relay_environment_links WHERE environment_id='env-old'"),
      ).toBe(enabled);
    }
    const foreign = await request("POST", "/v1/environments/env-other/live-activity-preference", {
      bearer: oldCredential,
      json: { cloudUserId: "acct_old", liveActivitiesEnabled: true },
    });
    expect(foreign.status).toBe(401);
  });

  it("publishes activity, queues it and records the delivery", async () => {
    const published = await publish(
      "env-old",
      "thread-live",
      "waiting_for_approval",
      oldCredential,
      oldKeys.privateKey,
    );
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(
      await one("SELECT state_json->>'phase' FROM relay_agent_activity_rows WHERE thread_id='thread-live'"),
    ).toBe("waiting_for_approval");
    expect(queue.length).toBeGreaterThan(0);
    const jobs = queue.splice(0);
    const deliver = () =>
      use(
        Effect.flatMap(ApnsDeliveries.ApnsDeliveries, (deliveries) =>
          deliveries.processBatch(Stream.fromIterable(jobs.map((body) => ({ body })))),
        ),
      );
    await deliver();
    const sent = apnsRequests.length;
    console.log(`${jobs.length} queued job(s), ${sent} request(s) to the APNs stub`);
    expect(sent).toBeGreaterThan(0);
    expect(apnsRequests.every((target) => new URL(target).hostname.endsWith("push.apple.com"))).toBe(
      true,
    );
    // The queue may deliver twice; the source job row must stop the second send.
    await deliver();
    expect(apnsRequests).toHaveLength(sent);
  });

  it("exchanges a phone token and registers a device; a replayed proof is refused", async () => {
    const form = {
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: "acct_new",
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      resource: issuer,
      scope: "mobile:registration environment:status environment:connect",
      client_id: "lecturn-mobile",
    };
    const proof = dpopProof("POST", `${issuer}/v1/client/dpop-token`);
    const token = await request("POST", "/v1/client/dpop-token", { form, proof });
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    expect((await request("POST", "/v1/client/dpop-token", { form, proof })).status).toBe(401);
    const dpop = token.body.access_token as string;
    const device = {
      deviceId: "iphone-new",
      label: "New iPhone",
      platform: "ios",
      iosMajorVersion: 26,
      appVersion: "1.0.4",
      bundleId: "com.example.lecturn",
      apsEnvironment: "sandbox",
      pushToken: "dd44",
      pushToStartToken: "ee55",
      preferences: {
        liveActivitiesEnabled: true,
        notificationsEnabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
      },
    };
    expect((await request("POST", "/v1/mobile/devices", { dpop, json: device })).status).toBe(200);
    expect((await request("POST", "/v1/mobile/devices", { dpop, json: device })).status).toBe(200);
    const live = await request("POST", "/v1/mobile/live-activities", {
      dpop,
      json: { deviceId: "iphone-new", activityPushToken: "ff66" },
    });
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    expect((await request("GET", "/v1/mobile/agent-activity", { dpop })).status).toBe(200);
    const devices = await request("GET", "/v1/client/devices", { bearer: "acct_new" });
    expect(devices.body.devices).toHaveLength(1);
    expect((await request("DELETE", "/v1/mobile/devices/iphone-new", { dpop })).status).toBe(200);
  });

  it("links with a tunnel, moves the port, refuses another key, releases and unlinks", async () => {
    const linked = await link("acct_new", "env-new", newKeys, true);
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(linked.body.endpoint.httpBaseUrl).toContain(".connect.example.test");
    const credential = linked.body.environmentCredential as string;
    const moved = await request("PUT", "/v1/environments/env-new/managed-endpoint-origin", {
      bearer: credential,
      json: { origin: { localHttpHost: "127.0.0.1", localHttpPort: 4884 } },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.updatedTunnels).toBe(1);
    expect(JSON.stringify([...configurations.values()])).toContain("4884");

    const stolen = await link("acct_new", "env-new", otherKeys, true);
    expect(stolen.status).toBeGreaterThanOrEqual(400);
    expect(stolen.body.reason).toBe("environment_key_mismatch");
    const again = await link("acct_new", "env-new", newKeys, true);
    expect(again.status, JSON.stringify(again.body)).toBe(200);

    const released = await request("DELETE", "/v1/client/environment-links/env-new/tunnel", {
      bearer: "acct_new",
    });
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    const unlinked = await request("DELETE", "/v1/client/environment-links/env-new", {
      bearer: "acct_new",
    });
    expect(unlinked).toEqual({ status: 200, body: { ok: true } });
    expect(
      (await publish("env-new", "thread-x", "running", credential, newKeys.privateKey)).status,
    ).toBe(401);
    expect([...tunnels.keys()]).toEqual(["tunnel-old"]);
  });

  it("moves a server to another account and releases the first one", async () => {
    const taken = await link("acct_new", "env-old", oldKeys, false);
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    const before = await request("GET", "/v1/environments", { bearer: "acct_old" });
    expect(before.body.environments).toEqual([]);
    const after = await request("GET", "/v1/environments", { bearer: "acct_new" });
    expect(after.body.environments).toHaveLength(1);
    expect(tunnels.size).toBe(0);
    expect(records.size).toBe(0);
  });

  it("links the same server from two accounts at once without a deadlock", async () => {
    const results = await Promise.all([
      link("acct_a", "env-race", otherKeys, true),
      link("acct_b", "env-race", otherKeys, true),
    ]);
    console.log("race", results.map((result) => result.status).join(" "));
    expect(results.some((result) => result.status === 200)).toBe(true);
    expect(
      await one("SELECT count(*)::int FROM relay_environment_links WHERE environment_id='env-race' AND revoked_at IS NULL"),
    ).toBe(1);
  });

  it("keeps account deletion off over HTTP", async () => {
    const webhook = await request("POST", "/v1/webhooks/clerk", {
      json: { type: "user.deleted", data: { id: "acct_old" } },
    });
    expect(webhook.status).toBe(404);
    expect(await one("SELECT count(*)::int FROM relay_account_deletions")).toBe(0);
  });

  it("runs every part of the five-minute sweep", async () => {
    await use(Effect.flatMap(DpopProofs.DpopProofReplay, (proofs) => proofs.pruneExpired));
    expect(
      await one("SELECT count(*)::int FROM relay_dpop_proofs WHERE expires_at < '2026-06'"),
    ).toBe(0);
    await use(
      Effect.flatMap(AgentActivityRows.AgentActivityRows, (rows) =>
        rows.pruneTerminal({ updatedBefore: iso(-30 * 60_000) }),
      ),
    );
    await use(Effect.flatMap(EnvironmentRelinks.EnvironmentRelinks, (relinks) => relinks.drain()));
    await use(Effect.flatMap(DeliveryAttempts.DeliveryAttempts, (attempts) => attempts.pruneExpired));
    await use(Effect.flatMap(ManagedEndpointReaper.ManagedEndpointReaper, (reaper) => reaper.sweep));
    await use(
      Effect.flatMap(
        AgentActivityPublisher.AgentActivityPublisher,
        (publisher) => publisher.endIdleLiveActivities,
      ),
    );
    const idle = await use(
      Effect.flatMap(AccountDeletion.AccountDeletion, (accounts) => accounts.processPending),
    );
    expect(idle).toEqual({ completed: 0, failed: 0 });
  });

  it("carries out a deletion once it is switched on, and keeps the trail", async () => {
    await use(
      Effect.flatMap(AccountDeletion.AccountDeletion, (accounts) =>
        accounts.request({ userId: "acct_old" }),
      ),
    );
    await query(`UPDATE relay_account_deletions SET requested_at='${iso(-DAY)}'`);
    const result = await use(
      Effect.flatMap(AccountDeletion.AccountDeletion, (accounts) => accounts.processPending),
    );
    expect(result).toEqual({ completed: 1, failed: 0 });
    for (const table of ["relay_mobile_devices", "relay_live_activities", "relay_delivery_attempts"])
      expect(await one(`SELECT count(*)::int FROM ${table} WHERE user_id='acct_old'`)).toBe(0);
    expect(await one("SELECT completed_at IS NOT NULL FROM relay_account_deletions")).toBe(true);
    // The other account's server stays linked.
    const other = await request("GET", "/v1/environments", { bearer: "acct_new" });
    expect(other.body.environments).toHaveLength(1);
  });
});
