import { extensionsLayer, ExtensionsService } from "./extensions/ExtensionsService.ts";
import { extensionsApi } from "./http/ExtensionsApi.ts";
import {
  registerExtensionEvaluatorBinding,
  EXTENSIONS_EVALUATOR_BINDING,
} from "./extensions/ExtensionsEvaluatorBinding.ts";
import type { ExtensionEvaluatorBinding } from "./extensions/ExtensionsEvaluatorClient.ts";
import { extensionEnvironmentKeys, parseExtensionsConfig } from "./extensions/ExtensionsConfig.ts";
import { parseDecisionsConfig } from "./decisions/DecisionsConfig.ts";
import { DecisionsService, decisionsLayer } from "./decisions/DecisionsService.ts";
import { decisionsApi } from "./http/DecisionsApi.ts";
import * as EnvironmentRelinks from "./environments/EnvironmentRelinks.ts";
import { TeamStore, makeTeamStore, TeamError } from "./teams/TeamStore.ts";
import { TeamDirectory, makeTeamDirectory } from "./teams/TeamDirectory.ts";
import { TeamRuntime } from "./teams/TeamRuntime.ts";
import {
  TeamBillingService,
  makeTeamBillingService,
  makeTeamBillingRepository,
} from "./teams/TeamBillingService.ts";
import { createTeamStripeClient } from "./teams/TeamStripeClient.ts";
import { teamsRoutes, TeamGatewaySync } from "./http/TeamsApi.ts";
import {
  ManagedGatewayHttpClient,
  makeManagedGatewayHttpClient,
} from "./environments/ManagedGatewayHttpClient.ts";
import * as HttpClient from "effect/http/HttpClient";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Postgres";
import * as Config from "effect/Config";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { parseBillingConfig } from "./billing/BillingConfig.ts";
import { parseManagedGatewayConfig } from "./billing/ManagedGatewayConfig.ts";
import { makeManagedGatewayStore } from "./billing/ManagedGatewayStore.ts";
import { GATEWAY_ORIGIN_PATH, managedGatewayOriginHop } from "./billing/ManagedGateway.ts";
import {
  ManagedGateway,
  ManagedGatewayLive,
  ManagedGatewaySecret,
  gatewayHttpResponse,
  mutableGatewayBindingResponse,
} from "./environments/ManagedGatewayBinding.ts";
import { ManagedGatewayEnrollment } from "./environments/ManagedGatewayEnrollment.ts";
import * as ManagedReservations from "./billing/ManagedReservations.ts";
import * as ManagedAccess from "./billing/ManagedAccess.ts";
import * as BillingService from "./billing/BillingService.ts";
import { makeBillingStore } from "./billing/BillingStore.ts";
import { makeBillingOperations, clerkIdentityLookup } from "./billing/BillingOperations.ts";
import { makeManagedSuspensions } from "./billing/ManagedSuspensions.ts";
import { bindManagedSuspensionProvider } from "./environments/ManagedSuspensionBinding.ts";
import { billingRoutes } from "./http/BillingApi.ts";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiScalar from "effect/http-api/HttpApiScalar";

import { RelayApi } from "@lecturn/contracts/relay";

import {
  RELAY_HTTP_ROUTER_CONFIG,
  traceRelayHttpRequestWith,
  withoutCapturedParentSpan,
} from "./http/Api.ts";
import * as CloudMintSigner from "./auth/CloudMintSigner.ts";
import * as RelayHttpApi from "./http/Api.ts";
import { ManagedEndpointZone, RelayApiZone, RelayDeploymentConfig } from "./zone.ts";
import { RELAY_WORKER_OBSERVABILITY, relayStageSlug } from "./deploymentConfig.ts";
import { makeRelayTraceLayer, RelayObservability } from "./observability.ts";
import { reportBillingHealth, traceBillingMaintenance } from "./billing/BillingHealthTelemetry.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as Devices from "./agentActivity/Devices.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as RelayTokens from "./auth/RelayTokens.ts";
import * as EnvironmentCredentials from "./environments/EnvironmentCredentials.ts";
import * as EnvironmentLinks from "./environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "./environments/ManagedEndpointAllocations.ts";
import * as LiveActivities from "./agentActivity/LiveActivities.ts";
import * as RelayDb from "./db.ts";
import {
  RelayApnsDeliveryDeadLetterQueue,
  RelayApnsDeliveryQueue,
  RelayFcmDeliveryQueue,
  RelayFcmDeliveryDeadLetterQueue,
} from "./queues.ts";
import * as WebCrypto from "./WebCrypto.ts";
import * as FcmAssertionSigner from "./agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "./agentActivity/FcmClient.ts";
import * as FcmDeliveryQueueSender from "./agentActivity/FcmDeliveryQueueSender.ts";
import * as FcmDeliveries from "./agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueConsumer from "./agentActivity/FcmDeliveryQueueConsumer.ts";
import * as RelayConfiguration from "./Config.ts";
import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as ApnsClient from "./agentActivity/ApnsClient.ts";
import * as ApnsProviderTokens from "./agentActivity/ApnsProviderTokens.ts";
import * as ApnsDeliveryQueue from "./agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsDeliveries from "./agentActivity/ApnsDeliveries.ts";
import * as CloudflareApiPause from "./environments/CloudflareApiPause.ts";
import * as EnvironmentConnector from "./environments/EnvironmentConnector.ts";
import * as EnvironmentLinker from "./environments/EnvironmentLinker.ts";
import * as EnvironmentPublishSignatures from "./environments/EnvironmentPublishSignatures.ts";
import * as ManagedEndpointProvider from "./environments/ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";
import * as ManagedTunnelLimits from "./environments/ManagedTunnelLimits.ts";
import * as T3ChatAccounts from "./t3chat/T3ChatAccounts.ts";
import * as MobileRegistrations from "./agentActivity/MobileRegistrations.ts";
import * as HookForwarder from "./hooks/HookForwarder.ts";
import * as ManagedTunnelBinding from "./environments/ManagedTunnelBinding.ts";
import * as AccountDeletion from "./accounts/AccountDeletion.ts";
import * as HeldHooks from "./hooks/HeldHooks.ts";
import * as HookInbox from "./hooks/HookInbox.ts";
import * as HookInboxObject from "./hooks/HookInboxObject.ts";
import * as MobileTelemetry from "./mobileTelemetry/MobileTelemetry.ts";

const layerWebcrypto = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const layerHttpPlatformNotSupported = Layer.succeed(HttpPlatform.HttpPlatform, {
  platform: "web",
  compression: {
    algorithms: new Set<HttpPlatform.CompressionAlgorithm>(),
    compressResponse: (response) => Effect.succeed(response),
  },
  fileResponse: Effect.fn("HttpPlatform.fileResponse")(function () {
    return Effect.die("Relay API does not serve filesystem responses");
  }),
  fileWebResponse: Effect.fn("HttpPlatform.fileWebResponse")(function () {
    return Effect.die("Relay API does not serve file responses");
  }),
});

const teamsDisabled = Effect.fn("TeamBillingService.teamsDisabled")(function () {
  return Effect.fail(new TeamError({ code: "unavailable", message: "Teams disabled" }));
});

const layerRelayApi = Layer.mergeAll(
  RelayHttpApi.layerHealthApi,
  RelayHttpApi.layerMetadataApi,
  RelayHttpApi.layerMobileApi,
  RelayHttpApi.layerClientApi,
  RelayHttpApi.layerTokenApi,
  RelayHttpApi.layerDpopClientApi,
  RelayHttpApi.layerServerApi,
);

const CloudMintKeyPair = Alchemy.KeyPair("CloudMintKeyPair");
const ApnsDeliveryJobSigningSecret = Alchemy.makeRandom("ApnsDeliveryJobSigningSecret", {
  bytes: 32,
});

class ManagedGatewayOriginHopError extends Schema.TaggedError<ManagedGatewayOriginHopError>()(
  "ManagedGatewayOriginHopError",
  { cause: Schema.Defect() },
) {}

class ManagedGatewayRuntime extends Context.Service<
  ManagedGatewayRuntime,
  {
    readonly store: Effect.Success<ReturnType<typeof makeManagedGatewayStore>>;
    readonly sync: (userId: string) => Effect.Effect<void, ManagedAccess.ManagedAccessUnavailable>;
  }
>()("lecturn-relay/worker/ManagedGatewayRuntime") {}

export class Api extends Cloudflare.Worker<Api, {}>()("Api") {}

export const layer = Api.make(
  RelayDeploymentConfig.pipe(
    Effect.map(({ relayPublicDomain }) => ({
      main: import.meta.filename,
      // Requires Workers Paid; cap each invocation at one second of CPU time.
      limits: { cpuMs: 1_000 },
      compatibility: {
        date: "2026-05-22",
        flags: ["nodejs_compat"],
      },
      // Requests run several Postgres queries in sequence. At the user's edge
      // each one paid the round trip to the database (~300 ms from JNB); next
      // to PlanetScale `us-west` the request pays that distance once.
      placement: { region: "aws:us-west-2" },
      domain: relayPublicDomain,
      observability: RELAY_WORKER_OBSERVABILITY,
    })),
    Effect.orDie,
  ),
  Effect.gen(function* () {
    const { relayPublicOrigin, stage } = yield* RelayDeploymentConfig;
    const apnsDeliveryQueue = yield* RelayApnsDeliveryQueue;
    const apnsDeliveryDeadLetterQueue = yield* RelayApnsDeliveryDeadLetterQueue;
    const fcmDeliveryQueue = yield* RelayFcmDeliveryQueue;
    const fcmDeliveryDeadLetterQueue = yield* RelayFcmDeliveryDeadLetterQueue;
    const cloudMintKeyPair = yield* CloudMintKeyPair;
    const relayApiZone = yield* RelayApiZone;
    const managedEndpointZone = yield* ManagedEndpointZone;
    const randomApnsDeliveryJobSigningSecret = yield* ApnsDeliveryJobSigningSecret;
    const gatewayNamespace = yield* ManagedGateway;
    const randomGatewaySecret = yield* ManagedGatewaySecret;
    const observability = yield* RelayObservability;

    const apnsEnabled = yield* Config.Boolean("APNS_ENABLED").pipe(Config.withDefault(true));
    const apnsCredentials = apnsEnabled
      ? {
          environment: yield* Config.schema(RelayConfiguration.ApnsEnvironment, "APNS_ENVIRONMENT"),
          teamId: yield* Config.String("APNS_TEAM_ID"),
          keyId: yield* Config.String("APNS_KEY_ID"),
          bundleId: yield* Config.String("APNS_BUNDLE_ID"),
          privateKey: yield* Config.Redacted("APNS_PRIVATE_KEY"),
        }
      : null;
    const fcmServiceAccount = Option.getOrUndefined(
      Option.filter(
        yield* Config.option(Config.Redacted("FCM_SERVICE_ACCOUNT")),
        (value) => Redacted.value(value).trim().length > 0,
      ),
    );
    const apnsDeliveryJobSigningSecret = yield* randomApnsDeliveryJobSigningSecret;
    const gatewaySecret = yield* randomGatewaySecret;
    const apnsDeliveryQueueSender = yield* Cloudflare.Queues.WriteQueue(apnsDeliveryQueue);
    const fcmDeliveryQueueSender = yield* Cloudflare.Queues.WriteQueue(fcmDeliveryQueue);

    const axiomDatasetName = yield* observability.traces.name;
    const axiomIngestToken = yield* observability.workerIngestToken.token;
    const axiomTracesEndpoint = yield* observability.traces.otelTracesEndpoint;

    const clerkSecretKey = yield* Config.Redacted("CLERK_SECRET_KEY");
    const clerkPublishableKey = yield* Config.String("CLERK_PUBLISHABLE_KEY");
    const clerkJwtAudience = yield* Config.String("CLERK_JWT_AUDIENCE");
    const clerkWebhookSigningSecret = Option.getOrUndefined(
      Option.filter(
        yield* Config.option(Config.Redacted("CLERK_WEBHOOK_SIGNING_SECRET")),
        (value) => Redacted.value(value).trim().length > 0,
      ),
    );
    const billingMode = yield* Config.String("BILLING_MODE").pipe(Config.withDefault("disabled"));
    const billingCheckout = yield* Config.String("BILLING_CHECKOUT_ENABLED").pipe(
      Config.withDefault("false"),
    );
    const sandboxManagedAccess = yield* Config.String(
      "BILLING_SANDBOX_MANAGED_ACCESS_ENABLED",
    ).pipe(Config.withDefault("false"));
    const billingAppOrigin = yield* Config.String("BILLING_APP_ORIGIN").pipe(
      Config.withDefault("https://lecturn.cloudgatherer.net"),
    );
    const billingGrace = yield* Config.String("BILLING_RENEWAL_GRACE_SECONDS").pipe(
      Config.withDefault("0"),
    );
    const stripeSecret = yield* Config.Redacted("STRIPE_SECRET_KEY").pipe(
      Config.withDefault(Redacted.make("")),
    );
    const stripeWebhook = yield* Config.Redacted("STRIPE_WEBHOOK_SECRET").pipe(
      Config.withDefault(Redacted.make("")),
    );
    const clerkBillingWebhook = yield* Config.Redacted("CLERK_BILLING_WEBHOOK_SECRET").pipe(
      Config.withDefault(Redacted.make("")),
    );
    const monthlyPrice = yield* Config.String("STRIPE_MONTHLY_PRICE_ID").pipe(
      Config.withDefault(""),
    );
    const annualPrice = yield* Config.String("STRIPE_ANNUAL_PRICE_ID").pipe(Config.withDefault(""));
    const portalConfiguration = yield* Config.String("STRIPE_PORTAL_CONFIGURATION_ID").pipe(
      Config.withDefault(""),
    );
    const billingExtra = yield* Effect.all(
      Object.fromEntries(
        [
          "STRIPE_LIVEMODE",
          "STRIPE_ACCOUNT_ID",
          "BILLING_PRODUCTION_READY",
          "BILLING_SUSPENSION_ENABLED",
          "BILLING_AUTOMATIC_TAX",
          "BILLING_ALLOWED_COUNTRIES",
          "BILLING_COUNTRY_POLICY",
          "BILLING_COUNTRY_RESTRICTION_VERIFIED",
          "BILLING_ENFORCEMENT_USERS",
          "BILLING_CHECKOUT_USERS",
          "BILLING_ADDITIONAL_APP_ORIGINS",
        ].map((key) => [key, Config.String(key).pipe(Config.withDefault(""))]),
      ),
    );
    const identityReconciliation = yield* Config.Boolean(
      "BILLING_IDENTITY_RECONCILIATION_ENABLED",
    ).pipe(Config.withDefault(false));
    // A malformed billing config must stop the worker, so a parse throw stays a defect.
    const billingConfig = yield* Effect.sync(() =>
      parseBillingConfig({
        ...Object.fromEntries(Object.entries(billingExtra).filter(([, value]) => value !== "")),
        BILLING_MODE: billingMode,
        BILLING_SANDBOX_MANAGED_ACCESS_ENABLED: sandboxManagedAccess,
        BILLING_CHECKOUT_ENABLED: billingCheckout,
        BILLING_APP_ORIGIN: billingAppOrigin,
        BILLING_RENEWAL_GRACE_SECONDS: billingGrace,
        STRIPE_SECRET_KEY: Redacted.value(stripeSecret),
        STRIPE_WEBHOOK_SECRET: Redacted.value(stripeWebhook),
        STRIPE_MONTHLY_PRICE_ID: monthlyPrice,
        STRIPE_ANNUAL_PRICE_ID: annualPrice,
        STRIPE_PORTAL_CONFIGURATION_ID: portalConfiguration,
      }),
    );
    const decisionsSettings = yield* Effect.all(
      Object.fromEntries(
        extensionEnvironmentKeys.map((key) => [
          key,
          Config.String(key).pipe(Config.withDefault("")),
        ]),
      ),
    );
    const extensionSettings = Object.fromEntries(
      Object.entries(decisionsSettings).filter(([, value]) => value !== ""),
    );
    const extensionsConfig = parseExtensionsConfig(extensionSettings);
    const evaluatorWorker = yield* Config.String("EXTENSIONS_EVALUATOR_WORKER").pipe(
      Config.withDefault(""),
    );
    if (evaluatorWorker) yield* registerExtensionEvaluatorBinding(evaluatorWorker);
    const decisionsConfig = parseDecisionsConfig({
      ...Object.fromEntries(Object.entries(decisionsSettings).filter(([, value]) => value !== "")),
      EXTENSIONS_EVALUATOR_WORKER: evaluatorWorker,
    });
    const teamsEnabled = yield* Config.Boolean("TEAMS_ENABLED").pipe(Config.withDefault(false));
    const teamMonthlyPrice = yield* Config.String("STRIPE_TEAM_MONTHLY_PRICE_ID").pipe(
      Config.withDefault(""),
    );
    const teamAnnualPrice = yield* Config.String("STRIPE_TEAM_ANNUAL_PRICE_ID").pipe(
      Config.withDefault(""),
    );
    const teamPortal = yield* Config.String("STRIPE_TEAM_PORTAL_CONFIGURATION_ID").pipe(
      Config.withDefault(""),
    );
    const teamStripeWebhook = yield* Config.Redacted("STRIPE_TEAM_WEBHOOK_SECRET").pipe(
      Config.withDefault(Redacted.make("")),
    );
    const teamClerkWebhook = yield* Config.Redacted("CLERK_TEAM_WEBHOOK_SECRET").pipe(
      Config.withDefault(Redacted.make("")),
    );
    if (
      teamsEnabled &&
      (!teamMonthlyPrice ||
        !teamAnnualPrice ||
        !teamPortal ||
        !Redacted.value(teamStripeWebhook) ||
        !Redacted.value(teamClerkWebhook) ||
        billingConfig.mode === "disabled")
    )
      return yield* Effect.die(
        "Teams requires configured prices, portal, signed webhooks and enabled billing.",
      );
    const teamBillingConfig = {
      secretKey: Redacted.value(stripeSecret),
      webhookSecret: Redacted.value(teamStripeWebhook),
      livemode: billingConfig.livemode,
      appOrigin: billingConfig.appOrigin,
      monthlyPriceId: teamMonthlyPrice,
      annualPriceId: teamAnnualPrice,
      portalConfigurationId: teamPortal,
      minimumSeats: 5,
      ...(billingConfig.automaticTax === undefined
        ? {}
        : { automaticTax: billingConfig.automaticTax }),
      ...(billingConfig.accountId === undefined ? {} : { accountId: billingConfig.accountId }),
    };
    const gatewayFlags = yield* Effect.all(
      Object.fromEntries(
        [
          "MANAGED_GATEWAY_ENABLED",
          "MANAGED_GATEWAY_ORIGIN_GUARD_VERIFIED",
          "MANAGED_GATEWAY_ROUTE_VERIFIED",
        ].map((name) => [name, Config.String(name).pipe(Config.withDefault("false"))]),
      ),
    );
    const gatewayConfig = yield* Effect.sync(() =>
      parseManagedGatewayConfig(gatewayFlags, billingConfig, stage),
    );
    if (billingConfig.checkoutEnabled && !Redacted.value(clerkBillingWebhook)) {
      return yield* Effect.die(
        "Checkout requires a dedicated Clerk billing lifecycle webhook secret",
      );
    }
    if (stage === "prod" && billingConfig.mode !== "disabled" && !billingConfig.livemode) {
      return yield* Effect.die("Sandbox billing must use an isolated relay stage and database");
    }

    if (stage !== "prod" && billingConfig.livemode)
      return yield* Effect.die("Live Stripe resources require the production stage");
    if (
      billingConfig.mode !== "disabled" &&
      !Redacted.value(clerkSecretKey).startsWith(billingConfig.livemode ? "sk_live_" : "sk_test_")
    )
      return yield* Effect.die("Clerk and Stripe environment mismatch");

    // Lecturn has no T3 Chat counterpart, so the relay never configures the T3 Chat
    // account link: T3ChatAccounts stays unavailable and tunnel caps keep their defaults.
    const cloudMintPrivateKey = yield* cloudMintKeyPair.privateKey;
    const cloudMintPublicKey = yield* cloudMintKeyPair.publicKey;
    const hyperdrive = yield* Cloudflare.Hyperdrive.Connect(yield* RelayDb.RelayHyperdrive);
    // Named statements collide behind Hyperdrive transaction pooling (Effect-TS/effect#8320); use unnamed statements.
    const db = yield* Drizzle.Postgres(hyperdrive.connectionString, {
      client: { prepare: false },
    });

    const managedEndpointTunnelBinding = yield* ManagedTunnelBinding.ManagedTunnel();
    const suspensionProvider = yield* bindManagedSuspensionProvider;
    // Keep Worker custom-domain reconciliation ordered after API zone provisioning.
    yield* yield* relayApiZone.zoneId;
    const managedEndpointDnsBinding = yield* Cloudflare.DNS.ReadWriteDns(managedEndpointZone);
    const managedEndpointZoneName = yield* managedEndpointZone.name;
    const managedEndpointCleanupMode = yield* RelayConfiguration.managedEndpointCleanupModeConfig;
    const legacyManagedEndpointCleanupMode =
      yield* RelayConfiguration.legacyManagedEndpointCleanupModeConfig;
    const legacyTunnelGraceMinutes = Option.getOrUndefined(
      yield* RelayConfiguration.legacyTunnelGraceMinutesConfig,
    );
    // Endpoint keys and their hashes differ by stage, including in shared accounts.
    const hookRateLimit = yield* Cloudflare.RateLimit("HOOK_RATE_LIMIT", {
      namespaceId: 1001,
      simple: {
        limit: HookForwarder.RELAY_HOOK_RATE_LIMIT.limit,
        period: HookForwarder.RELAY_HOOK_RATE_LIMIT.periodSeconds,
      },
    });
    const hookEndpointRateLimit = yield* Cloudflare.RateLimit("HOOK_ENDPOINT_RATE_LIMIT", {
      namespaceId: 1002,
      simple: {
        limit: HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT.limit,
        period: HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT.periodSeconds,
      },
    });
    const hookInboxes = yield* HookInboxObject.HookInboxObject;
    // Bound only with MOBILE_TELEMETRY_ENABLED; off, the route answers 404 (see observability.ts).
    const mobileTelemetryResources = observability.mobileTelemetry;
    const mobileTelemetryBindings =
      mobileTelemetryResources === undefined
        ? undefined
        : {
            rateLimit: yield* Cloudflare.RateLimit("MOBILE_TELEMETRY_RATE_LIMIT", {
              namespaceId: 1003,
              simple: {
                limit: MobileTelemetry.MOBILE_TELEMETRY_RATE_LIMIT.limit,
                period: MobileTelemetry.MOBILE_TELEMETRY_RATE_LIMIT.periodSeconds,
              },
            }),
            sourceMaps: yield* Cloudflare.R2.ReadBucket(mobileTelemetryResources.mobileSourceMaps),
            token: yield* mobileTelemetryResources.mobileTelemetryIngestToken.token,
            tracesUrl: yield* observability.traces.otelTracesEndpoint,
            tracesDataset: yield* observability.traces.name,
            logsUrl: yield* mobileTelemetryResources.mobileLogs.otelLogsEndpoint,
            logsDataset: yield* mobileTelemetryResources.mobileLogs.name,
            metricsUrl: yield* mobileTelemetryResources.mobileMetrics.otelMetricsEndpoint,
            metricsDataset: yield* mobileTelemetryResources.mobileMetrics.name,
          };

    const alchemyRuntimeContext: Alchemy.BaseRuntimeContext = yield* Cloudflare.Worker;

    const gatewayUnavailable = () =>
      new ManagedAccess.ManagedAccessUnavailable({
        message: "Managed gateway state is unavailable. Retry shortly.",
      });
    const gatewayRuntimeLayer = Layer.effect(
      ManagedGatewayRuntime,
      Effect.gen(function* () {
        const store = yield* makeManagedGatewayStore({
          ...gatewayConfig,
          teamsEnabled,
          stage,
          baseDomain: yield* managedEndpointZoneName,
        });
        const sync = Effect.fn("ManagedGateway.sync")(
          function* (userId: string) {
            const snapshot = yield* store.capture(userId);
            yield* gatewayNamespace.getByName(userId).update(snapshot);
          },
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          Effect.timeout("5 seconds"),
          Effect.catchCause(() => Effect.fail(gatewayUnavailable())),
        );
        return { store, sync };
      }).pipe(Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext)),
    );
    // Keep the adapter installed when enrollment is disabled so existing gateway allocations
    // can be closed and removed, and can never silently downgrade to direct tunnels.
    const gatewayEnrollmentLayer = Layer.effect(
      ManagedGatewayEnrollment,
      Effect.gen(function* () {
        const { store, sync } = yield* ManagedGatewayRuntime;
        const available = <A, E>(effect: Effect.Effect<A, E>) =>
          effect.pipe(Effect.mapError(gatewayUnavailable));
        const mappingFor = (userId: string, environmentId: string) =>
          available(store.get(userId, environmentId)).pipe(
            Effect.map((mapping) =>
              mapping ? { ...mapping, originDnsRecordId: mapping.originDnsRecordId ?? null } : null,
            ),
          );
        return ManagedGatewayEnrollment.of({
          enabledFor: Effect.fn("ManagedGateway.enabledFor")(function (userId) {
            return Effect.succeed(
              gatewayConfig.enabled &&
                (gatewayConfig.enforcementUsers.includes("*") ||
                  gatewayConfig.enforcementUsers.includes(userId)),
            );
          }),
          get: Effect.fn("ManagedGateway.get")(function ({ userId, environmentId }) {
            return mappingFor(userId, environmentId);
          }),
          registerPending: Effect.fn("ManagedGateway.registerPending")(function (input) {
            return available(store.registerPending(input)).pipe(
              Effect.map((mapping) => ({
                ...mapping,
                originDnsRecordId: mapping.originDnsRecordId ?? null,
              })),
            );
          }),
          recordOriginDns: Effect.fn("ManagedGateway.recordOriginDns")(function (input) {
            return available(store.recordOriginDns(input));
          }),
          checkpointAllocation: Effect.fn("ManagedGateway.checkpointAllocation")(function (input) {
            return available(store.checkpointAllocation(input));
          }),
          withAllocation: Effect.fn("ManagedGateway.withAllocation")(function <A, E, R>(
            input: Parameters<ManagedGatewayEnrollment["Service"]["withAllocation"]>[0],
            effect: Effect.Effect<A, E, R>,
          ) {
            return store
              .withAllocation(input, effect)
              .pipe(Effect.catchTags({ BillingError: () => Effect.fail(gatewayUnavailable()) }));
          }),
          markReady: Effect.fn("ManagedGateway.markReady")(function* (input) {
            const mapping = yield* mappingFor(input.userId, input.environmentId);
            if (!mapping || mapping.deleting || mapping.generation !== input.generation)
              return false;
            return yield* available(store.markReady(mapping));
          }),
          pause: Effect.fn("ManagedGateway.pause")(function (input) {
            return available(store.pause(input)).pipe(
              Effect.map((mapping) => mapping !== undefined),
            );
          }),
          remove: Effect.fn("ManagedGateway.remove")(function* (input) {
            const mapping = yield* mappingFor(input.userId, input.environmentId);
            if (!mapping || mapping.generation !== input.generation) return false;
            return (
              (yield* available(
                store.remove(
                  input.userId,
                  input.environmentId,
                  mapping.originHostname,
                  input.generation,
                ),
              )) !== undefined
            );
          }),
          finalizeRemove: Effect.fn("ManagedGateway.finalizeRemove")(function (input) {
            return available(store.finalizeRemove(input));
          }),
          sync,
        });
      }),
    );

    const loadSettings = Effect.gen(function* () {
      return RelayConfiguration.RelayConfiguration.of({
        relayIssuer: relayPublicOrigin,
        ...(fcmServiceAccount ? { fcmServiceAccount } : {}),
        apns: apnsCredentials,
        apnsDeliveryJobSigningSecret: yield* apnsDeliveryJobSigningSecret,
        clerkSecretKey,
        clerkPublishableKey,
        clerkJwtAudience,
        ...(clerkWebhookSigningSecret ? { clerkWebhookSigningSecret } : {}),
        cloudMintPrivateKey: yield* cloudMintPrivateKey,
        cloudMintPublicKey: yield* cloudMintPublicKey,
        managedEndpointBaseDomain: yield* managedEndpointZoneName,
        managedEndpointNamespace: stage,
        managedEndpointCleanupMode,
        legacyManagedEndpointCleanupMode,
        ...(legacyTunnelGraceMinutes === undefined ? {} : { legacyTunnelGraceMinutes }),
      });
    });

    const inboxCall =
      <A>(operation: HookInbox.HookInboxError["operation"], endpointKey: string) =>
      (effect: Effect.Effect<A, never, Alchemy.RuntimeContext>) =>
        effect.pipe(
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          Effect.catchCause((cause) =>
            Effect.fail(
              new HookInbox.HookInboxError({
                operation,
                endpointKey,
                cause: Cause.squash(cause),
              }),
            ),
          ),
        );
    const layerHookInbox = Layer.succeed(HookInbox.HookInbox, {
      hold: Effect.fn("HookInbox.hold")(function ({ endpointKey, baseUrl, hook }) {
        return hookInboxes
          .getByName(endpointKey)
          .hold(hook, baseUrl)
          .pipe(inboxCall("hold", endpointKey));
      }),
      wake: Effect.fn("HookInbox.wake")(function ({ endpointKey, baseUrl }) {
        return hookInboxes
          .getByName(endpointKey)
          .wake(baseUrl)
          .pipe(inboxCall("wake", endpointKey));
      }),
      clear: Effect.fn("HookInbox.clear")(function ({ endpointKey }) {
        return hookInboxes.getByName(endpointKey).clear().pipe(inboxCall("clear", endpointKey));
      }),
    });

    const relayTraceLayer = Layer.unwrap(
      Effect.all({
        tracesDatasetName: axiomDatasetName,
        tracesEndpoint: axiomTracesEndpoint,
        ingestToken: axiomIngestToken,
      }).pipe(Effect.map(makeRelayTraceLayer)),
    );

    const gatewayHttpClientLayer = Layer.effect(
      ManagedGatewayHttpClient,
      Effect.gen(function* () {
        const fallback = yield* HttpClient.HttpClient;
        const { store, sync } = yield* ManagedGatewayRuntime;
        const baseDomain = yield* managedEndpointZoneName;
        return makeManagedGatewayHttpClient({
          fallback,
          hostnameSuffix: `-g-${relayStageSlug(stage)}.${baseDomain}`,
          dispatch: Effect.fn("ManagedGateway.dispatch")(
            function* (request) {
              const mapping = yield* store.lookupPublicHostname(new URL(request.url).hostname);
              if (!mapping) return new Response("Unknown managed environment", { status: 404 });
              yield* sync(mapping.userId);
              const response = yield* gatewayNamespace
                .getByName(mapping.userId)
                .fetch(HttpServerRequest.fromWeb(request));
              return HttpServerResponse.toWeb(mutableGatewayBindingResponse(response));
            },
            Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          ),
        });
      }),
    ).pipe(Layer.provide(gatewayRuntimeLayer));

    const teamLayer = teamsEnabled
      ? Layer.mergeAll(
          TeamRuntime.layer,
          Layer.effect(
            TeamBillingService,
            Effect.gen(function* () {
              const store = yield* TeamStore;
              const gateway = yield* TeamGatewaySync;
              return makeTeamBillingService(
                teamBillingConfig,
                yield* makeTeamBillingRepository,
                createTeamStripeClient(teamBillingConfig),
                (organizationId) =>
                  store
                    .inventory(organizationId)
                    .pipe(
                      Effect.flatMap((environments) =>
                        Effect.forEach(
                          new Set(environments.map((env) => env.user_id)),
                          (userId) => gateway.sync(userId),
                          { concurrency: 4, discard: true },
                        ),
                      ),
                    ),
              );
            }),
          ),
        ).pipe(
          Layer.provideMerge(Layer.effect(TeamStore, makeTeamStore)),
          Layer.provideMerge(
            Layer.succeed(TeamDirectory, makeTeamDirectory(Redacted.value(clerkSecretKey))),
          ),
          Layer.provideMerge(
            Layer.effect(
              TeamGatewaySync,
              Effect.gen(function* () {
                const runtime = yield* ManagedGatewayRuntime;
                return {
                  sync: Effect.fn("TeamGatewaySync.sync")(function (userId: string) {
                    return runtime.sync(userId).pipe(
                      Effect.mapError(
                        () =>
                          new TeamError({
                            code: "unavailable",
                            message: "Team connection update is pending. Please retry.",
                          }),
                      ),
                    );
                  }),
                };
              }),
            ).pipe(Layer.provide(gatewayRuntimeLayer)),
          ),
        )
      : Layer.succeed(TeamBillingService, {
          checkout: teamsDisabled,
          preview: teamsDisabled,
          confirm: teamsDisabled,
          reconcile: teamsDisabled,
          portal: teamsDisabled,
          receiveWebhook: teamsDisabled,
          closeOrganization: teamsDisabled,
          processPending: Effect.fn("TeamBillingService.processPending")(function () {
            return Effect.void;
          }),
        });

    const layerRuntime = Layer.empty
      .pipe(
        Layer.provideMerge(
          Layer.merge(BillingService.layer(billingConfig), MobileRegistrations.layer),
        ),
        Layer.provideMerge(AgentActivityPublisher.layer),
        Layer.provideMerge(EnvironmentConnector.layer.pipe(Layer.provide(gatewayHttpClientLayer))),
        Layer.provideMerge(
          EnvironmentLinker.layer.pipe(Layer.provideMerge(EnvironmentRelinks.layer)),
        ),
        Layer.provideMerge(
          Layer.mergeAll(
            EnvironmentPublishSignatures.layer,
            ManagedEndpointReaper.layer,
            HeldHooks.layer,
            AccountDeletion.layer,
          ),
        ),
        Layer.provideMerge(
          ManagedEndpointProvider.layerCloudflareBindings(
            managedEndpointTunnelBinding,
            managedEndpointDnsBinding,
            alchemyRuntimeContext,
          ).pipe(
            Layer.provideMerge(gatewayEnrollmentLayer),
            Layer.provideMerge(gatewayRuntimeLayer),
          ),
        ),
        Layer.provideMerge(DpopProofs.layer),
        Layer.provideMerge(ApnsDeliveries.layer),
        Layer.provideMerge(
          FcmDeliveries.layer.pipe(
            Layer.provide(
              Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
                send: Effect.fn("FcmDeliveryQueueSender.send")(
                  function* (body) {
                    return yield* fcmDeliveryQueueSender.send(body);
                  },
                  Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
                ),
              }),
            ),
            Layer.provideMerge(
              FcmClient.layer.pipe(
                Layer.provide(FcmAssertionSigner.layer),
                Layer.provide(
                  Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
                ),
              ),
            ),
          ),
        ),
        Layer.provideMerge(ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer))),
        Layer.provideMerge(
          ApnsDeliveryQueue.layerCloudflareQueues(apnsDeliveryQueueSender, alchemyRuntimeContext),
        ),
        Layer.provideMerge(Layer.mergeAll(AgentActivityRows.layer, Devices.layer, layerHookInbox)),
        Layer.provideMerge(EnvironmentCredentials.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            CloudflareApiPause.layer,
            EnvironmentLinks.layer,
            ManagedEndpointAllocations.layer,
            ManagedTunnelLimits.layer,
            ManagedAccess.layer(
              billingConfig.mode !== "disabled",
              billingConfig.mode === "enforce" ? billingConfig.enforcementUsers : undefined,
              billingConfig.managedAccessEnabled === true,
              teamsEnabled,
            ),
            ManagedReservations.layer({
              teamsEnabled,
              enabled: billingConfig.managedAccessEnabled === true,
              enforcementUsers:
                billingConfig.mode === "enforce" ? billingConfig.enforcementUsers : undefined,
            }),
          ),
        ),
        Layer.provideMerge(
          Layer.merge(teamLayer, decisionsLayer(decisionsConfig, billingConfig.appOrigin)).pipe(
            Layer.provideMerge(
              extensionsLayer(
                extensionsConfig,
                billingConfig.appOrigin,
                alchemyRuntimeContext.get<ExtensionEvaluatorBinding>(EXTENSIONS_EVALUATOR_BINDING),
              ),
            ),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(LiveActivities.layer, T3ChatAccounts.layer)),
        Layer.provideMerge(DeliveryAttempts.layer),
        Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
        Layer.provideMerge(
          RelayDb.RelayTransactions.layer.pipe(
            Layer.provideMerge(Layer.succeed(RelayDb.RelayDb, db)),
          ),
        ),
        Layer.provideMerge(Layer.effect(RelayConfiguration.RelayConfiguration, loadSettings)),
      )
      .pipe(Layer.provideMerge(layerWebcrypto));

    // Fails open: a limiter outage must not drop webhooks or app telemetry.
    const allowWith =
      (
        limiter: typeof hookRateLimit,
        failedOpenAttribute = "relay.hook.rate_limiter_failed_open",
      ) =>
      (key: string): Effect.Effect<boolean> =>
        limiter.limit({ key }).pipe(
          Effect.map((result) => result.success),
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          Effect.catch((error) =>
            Effect.logWarning("Rate limiter unavailable", { error: error.message }).pipe(
              Effect.andThen(Effect.annotateCurrentSpan({ [failedOpenAttribute]: true })),
              Effect.as(true),
            ),
          ),
        );
    const layerHookRateLimiter = Layer.succeed(HookForwarder.HookRateLimiter, {
      allowHook: allowWith(hookRateLimit),
      allowEndpoint: allowWith(hookEndpointRateLimit),
    });
    // Forwarded webhooks reach gateway-routed endpoints through the gateway binding,
    // like every other internal request; a same-zone fetch would not reach them.
    const layerHookHttpClient = Layer.effect(
      HttpClient.HttpClient,
      Effect.service(ManagedGatewayHttpClient),
    ).pipe(Layer.provide(gatewayHttpClientLayer));

    const layerMobileTelemetryApi =
      mobileTelemetryBindings === undefined
        ? MobileTelemetry.layerApiDisabled
        : yield* Effect.gen(function* () {
            // `fetch` rebuilds its layers per request; the source map cache must outlive one.
            const mobileSourceMapLookups = yield* MobileTelemetry.SourceMaps.pipe(
              Effect.provide(MobileTelemetry.layerSourceMaps),
              Effect.provideService(MobileTelemetry.SourceMapObjects, {
                get: (key) =>
                  mobileTelemetryBindings.sourceMaps.get(key).pipe(
                    Effect.map((object) =>
                      object === null
                        ? undefined
                        : {
                            size: object.size,
                            text: object.text().pipe(
                              Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
                              Effect.mapError(
                                (cause) => new MobileTelemetry.SourceMapObjectError({ key, cause }),
                              ),
                            ),
                          },
                    ),
                    Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
                    Effect.mapError(
                      (cause) => new MobileTelemetry.SourceMapObjectError({ key, cause }),
                    ),
                  ),
              }),
            );
            const layerMobileTelemetry = MobileTelemetry.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.effect(
                    MobileTelemetry.MobileTelemetrySettings,
                    Effect.gen(function* () {
                      return MobileTelemetry.MobileTelemetrySettings.of({
                        axiomToken: yield* mobileTelemetryBindings.token,
                        destinations: {
                          traces: {
                            url: yield* mobileTelemetryBindings.tracesUrl,
                            dataset: yield* mobileTelemetryBindings.tracesDataset,
                          },
                          logs: {
                            url: yield* mobileTelemetryBindings.logsUrl,
                            dataset: yield* mobileTelemetryBindings.logsDataset,
                          },
                          metrics: {
                            url: yield* mobileTelemetryBindings.metricsUrl,
                            dataset: yield* mobileTelemetryBindings.metricsDataset,
                          },
                        },
                      });
                    }),
                  ),
                  Layer.succeed(MobileTelemetry.MobileTelemetryRateLimiter, {
                    allow: allowWith(
                      mobileTelemetryBindings.rateLimit,
                      "relay.mobile_telemetry.rate_limiter_failed_open",
                    ),
                  }),
                  Layer.succeed(MobileTelemetry.SourceMaps, mobileSourceMapLookups),
                ),
              ),
            );
            return MobileTelemetry.layerApi.pipe(Layer.provide(layerMobileTelemetry));
          });

    const layerApp = Layer.mergeAll(
      layerRelayApi,
      HookForwarder.layerApi.pipe(
        Layer.provide(HookForwarder.layer.pipe(Layer.provide(layerHookHttpClient))),
        Layer.provide(layerHookRateLimiter),
      ),
      decisionsApi({
        appOrigin: billingConfig.appOrigin,
        additionalAppOrigins: billingConfig.additionalAppOrigins ?? [],
      }),
      extensionsApi({
        appOrigin: billingConfig.appOrigin,
        additionalAppOrigins: billingConfig.additionalAppOrigins ?? [],
      }),
      layerMobileTelemetryApi,
      AccountDeletion.layerApi,
    ).pipe(
      Layer.provideMerge(RelayHttpApi.layerClientAuth),
      Layer.provideMerge(RelayHttpApi.layerDpopClientAuth),
      Layer.provideMerge(RelayHttpApi.layerEnvironmentAuth),
      Layer.provide(layerRuntime),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<unknown>(
      apnsDeliveryQueue,
      {
        batchSize: 10,
        maxRetries: 5,
        maxWaitTime: "5 seconds",
        retryDelay: "30 seconds",
        deadLetterQueue: apnsDeliveryDeadLetterQueue.queueName as unknown as string,
      },
      (stream) =>
        Effect.flatMap(ApnsDeliveries.ApnsDeliveries, (deliveries) =>
          deliveries.processBatch(stream),
        ).pipe(Effect.provide(layerRuntime)),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<unknown>(
      fcmDeliveryQueue,
      {
        batchSize: 10,
        maxRetries: 5,
        maxWaitTime: "1 second",
        retryDelay: "30 seconds",
        deadLetterQueue: fcmDeliveryDeadLetterQueue.queueName as unknown as string,
      },
      (stream) =>
        stream.pipe(
          Stream.withSpan("relay.fcm_delivery_queue.process_batch"),
          Stream.runForEach(FcmDeliveryQueueConsumer.processMessage),
          Effect.provide(layerRuntime),
        ),
    );

    yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
      Effect.all(
        [
          DpopProofs.DpopProofReplay.pipe(
            Effect.flatMap((dpopProofs) => dpopProofs.pruneExpired),
            Effect.andThen(
              Effect.all([AgentActivityRows.AgentActivityRows, DateTime.now]).pipe(
                Effect.flatMap(([activityRows, now]) =>
                  activityRows.pruneTerminal({
                    updatedBefore: DateTime.formatIso(DateTime.subtract(now, { minutes: 30 })),
                  }),
                ),
              ),
            ),
            Effect.andThen(
              EnvironmentRelinks.EnvironmentRelinks.pipe(
                Effect.flatMap((relinks) => relinks.drain()),
              ),
            ),
            Effect.andThen(
              DeliveryAttempts.DeliveryAttempts.pipe(
                Effect.flatMap((attempts) => attempts.pruneExpired),
              ),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Failed to prune expired relay state", { cause }),
            ),
          ),
          AccountDeletion.AccountDeletion.pipe(
            Effect.flatMap((accounts) => accounts.processPending.pipe(Effect.timeout("2 minutes"))),
            Effect.tap((result) =>
              result.failed > 0
                ? Effect.logError("Account deletions failed; retrying next sweep", result)
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logError("Failed to process account deletions", { cause }),
            ),
          ),
          ManagedEndpointReaper.ManagedEndpointReaper.pipe(
            Effect.flatMap((reaper) => reaper.sweep.pipe(Effect.timeout("2 minutes"))),
            Effect.tap((result) =>
              result.scanned > 0
                ? Effect.logInfo("Finished managed tunnel cleanup", result)
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Failed to clean up inactive managed tunnels", { cause }),
            ),
          ),
          AgentActivityPublisher.AgentActivityPublisher.pipe(
            Effect.flatMap((publisher) => publisher.endIdleLiveActivities),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Failed to end idle Live Activities", { cause }),
            ),
          ),
        ],
        { concurrency: 4, discard: true },
      ).pipe(
        Effect.withSpan("relay.cron.prune_expired_state"),
        // Export cron spans to Axiom like HTTP spans; the scope flushes them before the run ends.
        Effect.provide(Layer.merge(layerRuntime, relayTraceLayer)),
      ),
    );

    if (billingConfig.mode !== "disabled") {
      yield* Cloudflare.Workers.cron("* * * * *", () =>
        Effect.gen(function* () {
          const store = yield* makeBillingStore;
          const operations = yield* makeBillingOperations({
            store,
            identity: clerkIdentityLookup(Redacted.value(clerkSecretKey)),
          });
          const billing = yield* BillingService.BillingService;
          const tasks = [
            billing.processPending(20).pipe(
              Effect.timeout("45 seconds"),
              Effect.catch(() => Effect.logWarning("Billing provider reconciliation deferred")),
            ),
            reportBillingHealth(operations.health()),
          ];
          if (teamsEnabled) {
            const teams = yield* TeamBillingService;
            tasks.push(
              teams.processPending().pipe(
                Effect.timeout("45 seconds"),
                Effect.catch(() => Effect.logWarning("Team billing reconciliation deferred")),
              ),
            );
          }

          if (billingConfig.suspensionEnabled) {
            const suspensions = yield* makeManagedSuspensions({
              teamsEnabled,
              enabled: () =>
                Effect.succeed(
                  billingConfig.mode === "enforce" && billingConfig.suspensionEnabled === true,
                ),
              enforcementUsers: billingConfig.enforcementUsers,
              provider: suspensionProvider(alchemyRuntimeContext),
            });
            tasks.push(
              suspensions.drain().pipe(
                Effect.timeout("50 seconds"),
                Effect.catch(() => Effect.logWarning("Billing suspension drain deferred")),
              ),
            );
          }
          // Independent deadlines keep provider outages from starving cutoff and health reporting.
          yield* Effect.forEach(
            tasks,
            (task) =>
              task.pipe(
                Effect.catch(() =>
                  Effect.logWarning("An independent billing maintenance task failed"),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          );
        }).pipe(Effect.provide(layerRuntime), (maintenance) =>
          traceBillingMaintenance(maintenance, relayTraceLayer),
        ),
      );
    }

    // Identity deletion invalidates extension consent even when billing maintenance is disabled.
    if (identityReconciliation)
      yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
        Effect.gen(function* () {
          const store = yield* makeBillingStore;
          const operations = yield* makeBillingOperations({
            store,
            identity: clerkIdentityLookup(Redacted.value(clerkSecretKey)),
          });
          yield* operations.reconcileIdentities(5);
        }).pipe(
          Effect.timeout("45 seconds"),
          Effect.catch(() => Effect.logWarning("Identity reconciliation deferred")),
          Effect.provide(layerRuntime),
        ),
      );

    // Admission may be disabled while dispatched attempts still need durable reconciliation.
    yield* Cloudflare.Workers.cron("* * * * *", () =>
      DecisionsService.pipe(
        Effect.flatMap((service) =>
          service.usage.reconcile().pipe(
            Effect.andThen(
              ExtensionsService.pipe(
                Effect.flatMap((extensions) =>
                  extensions
                    .reconcilePrivate()
                    .pipe(Effect.andThen(extensions.usage.contextual.reconcile())),
                ),
              ),
            ),
            Effect.andThen(service.usage.health),
            Effect.flatMap((health) =>
              health.anomaly ||
              health.overdueAttempts > 0 ||
              health.exposureNanoUsd >= decisionsConfig.globalExposureNanoUsd
                ? Effect.logWarning("Decisions operational alert", health)
                : Effect.logInfo("Decisions operational health", health),
            ),
          ),
        ),
        Effect.timeout("45 seconds"),
        Effect.catchCause(() => Effect.logWarning("Decisions reconciliation deferred")),
        Effect.provide(layerRuntime),
      ),
    );

    yield* Cloudflare.Workers.cron("*/10 * * * *", () =>
      ExtensionsService.pipe(
        Effect.flatMap((service) => service.cleanupPrivate()),
        Effect.timeout("45 seconds"),
        Effect.catch(() => Effect.logWarning("Extensions evaluator cleanup deferred")),
        Effect.provide(layerRuntime),
      ),
    );

    // Always reconcile existing objects, including after billing/enrollment is disabled.
    yield* Cloudflare.Workers.cron("* * * * *", () =>
      Effect.gen(function* () {
        const { store, sync } = yield* ManagedGatewayRuntime;
        const users = yield* store.claimDue(20);
        yield* Effect.forEach(
          users,
          (userId) =>
            sync(userId).pipe(
              Effect.catch(() => Effect.logWarning("Managed gateway reconciliation deferred")),
            ),
          { concurrency: 4, discard: true },
        );
      }).pipe(
        Effect.timeout("45 seconds"),
        Effect.catchCause(() => Effect.logWarning("Managed gateway maintenance deferred")),
        Effect.withSpan("relay.gateway.reconcile"),
        Effect.provide(layerRuntime),
      ),
    );

    const fetch = Layer.merge(
      Layer.mergeAll(
        HttpApiBuilder.layer(RelayApi, { openapiPath: "/openapi.json" }).pipe(
          Layer.provide(layerApp),
        ),
        HttpApiScalar.layer(RelayApi, { path: "/docs" }),
        RelayHttpApi.layerDocsRedirectRoute,
        ...(teamsEnabled
          ? [
              teamsRoutes({
                appOrigin: billingConfig.appOrigin,
                additionalAppOrigins: billingConfig.additionalAppOrigins ?? [],
                clerkWebhookSecret: Redacted.value(teamClerkWebhook),
                checkoutEnabled: billingConfig.checkoutEnabled,
              }).pipe(Layer.provide(layerRuntime)),
            ]
          : []),
        billingRoutes(billingConfig, Redacted.value(clerkBillingWebhook)).pipe(
          Layer.provide(layerRuntime),
        ),
      ).pipe(
        Layer.provide([
          Etag.layerWeak,
          layerHttpPlatformNotSupported,
          RelayHttpApi.layerCorsFor(billingConfig.appOrigin, billingConfig.additionalAppOrigins),
        ]),
      ),
      RelayHttpApi.layerNotFoundRoute,
    ).pipe(
      HttpRouter.toHttpEffect,
      Effect.provideService(HttpRouter.RouterConfig, RELAY_HTTP_ROUTER_CONFIG),
      withoutCapturedParentSpan,
      Effect.flatMap((httpEffect) =>
        traceRelayHttpRequestWith(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const webRequest = yield* HttpServerRequest.toWeb(request);
            const url = new URL(webRequest.url);
            const baseDomain = yield* managedEndpointZoneName;
            const managedHostname = url.hostname.endsWith(`.${baseDomain}`);
            const originHop = url.pathname === GATEWAY_ORIGIN_PATH;
            const gatewaySuffix = `-g-${relayStageSlug(stage)}.${baseDomain}`;
            const gatewayHostname =
              managedHostname &&
              (url.hostname.endsWith(gatewaySuffix) ||
                url.hostname.startsWith("g-") ||
                /-g-[a-z0-9-]+\./.test(url.hostname));
            if (managedHostname && url.hostname.startsWith("gw-origin-"))
              return HttpServerResponse.text("Forbidden", { status: 403 });
            if (!originHop && !gatewayHostname) return yield* httpEffect;
            return yield* Effect.gen(function* () {
              if (originHop) {
                const secret = Redacted.value(yield* gatewaySecret);
                const response = yield* Effect.tryPromise({
                  try: () =>
                    managedGatewayOriginHop(webRequest, {
                      secret,
                      originSuffix: baseDomain,
                      fetch: globalThis.fetch,
                    }),
                  catch: (cause) => new ManagedGatewayOriginHopError({ cause }),
                });
                return gatewayHttpResponse(response);
              }
              if (
                !url.hostname.endsWith(gatewaySuffix) ||
                !/^[a-f0-9]{16}$/.test(url.hostname.slice(0, -gatewaySuffix.length)) ||
                url.protocol !== "https:" ||
                url.port
              )
                return HttpServerResponse.text("Unknown managed environment", { status: 404 });
              return yield* Effect.gen(function* () {
                const { store, sync } = yield* ManagedGatewayRuntime;
                const mapping = yield* store.lookupPublicHostname(url.hostname);
                if (!mapping)
                  return HttpServerResponse.text("Unknown managed environment", { status: 404 });
                yield* sync(mapping.userId);
                return mutableGatewayBindingResponse(
                  yield* gatewayNamespace.getByName(mapping.userId).fetch(request),
                );
              }).pipe(Effect.provide(layerRuntime));
            }).pipe(
              Effect.catchCause(() =>
                Effect.succeed(
                  HttpServerResponse.text("Managed connection unavailable", { status: 503 }),
                ),
              ),
            );
          }).pipe(Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext)),
          relayTraceLayer,
        ),
      ),
    );

    return { fetch };
  }).pipe(
    Effect.provide(
      Layer.empty.pipe(
        Layer.provideMerge(Cloudflare.Hyperdrive.ConnectBinding),
        Layer.provideMerge(Cloudflare.Workers.CronEventSourceLive),
        Layer.provideMerge(Cloudflare.Queues.WriteQueueBinding),
        Layer.provideMerge(Cloudflare.Queues.EventSourceLive),
        Layer.provideMerge(ManagedTunnelBinding.ManagedTunnelBinding),
        Layer.provideMerge(Cloudflare.DNS.ReadWriteDnsHttp),
        Layer.provideMerge(Cloudflare.Workers.RateLimitBinding),
        Layer.provideMerge(Cloudflare.R2.ReadBucketBinding),
        Layer.provideMerge(HookInboxObject.layer),
        Layer.provideMerge(ManagedGatewayLive),
      ),
    ),
  ),
);

export default layer;
