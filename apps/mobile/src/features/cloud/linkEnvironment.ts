import { selectedTeam, createTeamsClient } from "@lecturn/client-runtime/relay";
import { decodeRelayJwt } from "@lecturn/shared/relayJwt";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import {
  EnvironmentCloudEndpointUnavailableError,
  EnvironmentHttpBadRequestError,
  EnvironmentHttpConflictError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
} from "@lecturn/contracts";
import {
  type RelayEnvironmentLinkResponse as RelayEnvironmentLinkResponseType,
  type RelayManagedEndpointProviderKind,
} from "@lecturn/contracts/relay";
import { findErrorTraceId } from "@lecturn/client-runtime/errors";
import { ManagedRelay, relayClientErrorDetail } from "@lecturn/client-runtime/relay";
import { makeEnvironmentHttpApiClient } from "@lecturn/client-runtime/rpc";

import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import type { SavedRemoteConnection } from "../../lib/connection";
import * as MobileStorage from "../../persistence/mobile-storage";
import { accountTokenReader } from "./accountTokenReaders";
import { resolveCloudPublicConfig } from "./publicConfig";

function readRelayUrl(): string | null {
  return resolveCloudPublicConfig().relay.url;
}

export class CloudEnvironmentLinkError extends Schema.TaggedError<CloudEnvironmentLinkError>()(
  "CloudEnvironmentLinkError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    traceId: Schema.optional(Schema.String),
  },
) {}

const isEnvironmentCloudApiError = Schema.is(
  Schema.Union([
    EnvironmentHttpBadRequestError,
    EnvironmentHttpUnauthorizedError,
    EnvironmentHttpForbiddenError,
    EnvironmentHttpConflictError,
    EnvironmentHttpInternalServerError,
    EnvironmentCloudEndpointUnavailableError,
  ]),
);

const MANAGED_ENDPOINT_PROVIDER_KIND =
  "cloudflare_tunnel" satisfies RelayManagedEndpointProviderKind;

function cloudEnvironmentLinkError(message: string, withDetail: (detail: string) => string) {
  return (cause: unknown) => {
    const environmentError = findEnvironmentCloudApiError(cause);
    const traceId = findErrorTraceId(cause);
    const detail = environmentError
      ? withDetail(environmentError.message)
      : withDevCause(message, cause);
    return new CloudEnvironmentLinkError({
      message: detail,
      cause,
      ...(traceId === null ? {} : { traceId }),
    });
  };
}

function isDevRuntime(): boolean {
  return typeof __DEV__ !== "undefined" && __DEV__;
}

function causeMessage(cause: unknown): string | null {
  if (cause instanceof Error && cause.message) {
    return cause.message;
  }
  if (typeof cause === "object" && cause !== null) {
    const record = cause as { readonly message?: unknown; readonly cause?: unknown };
    if (typeof record.message === "string" && record.message.length > 0) {
      const nested = causeMessage(record.cause);
      return nested ? `${record.message}: ${nested}` : record.message;
    }
  }
  return null;
}

function withDevCause(message: string, cause: unknown): string {
  if (!isDevRuntime()) {
    return message;
  }
  const detail = causeMessage(cause);
  return detail ? `${message} (${detail})` : message;
}

function decodedRelayClientError(url: string) {
  return (cause: ManagedRelay.ManagedRelayClientError) => {
    const traceId = "traceId" in cause ? cause.traceId : undefined;
    const detail = relayClientErrorDetail(cause, m);
    return new CloudEnvironmentLinkError({
      message: detail
        ? m(msg("{url} failed: {detail}", { url, detail }))
        : m(msg("{url} failed", { url })),
      cause,
      ...(traceId ? { traceId } : {}),
    });
  };
}

function findEnvironmentCloudApiError(cause: unknown): { readonly message: string } | null {
  if (isEnvironmentCloudApiError(cause)) {
    return cause;
  }
  if (typeof cause !== "object" || cause === null) {
    return null;
  }
  return "cause" in cause ? findEnvironmentCloudApiError(cause.cause) : null;
}

function requireRelayUrl(): Effect.Effect<string, CloudEnvironmentLinkError> {
  const relayUrl = readRelayUrl();
  return relayUrl
    ? Effect.succeed(relayUrl)
    : Effect.fail(
        new CloudEnvironmentLinkError({ message: m(msg("Relay URL is not configured.")) }),
      );
}

function endpointOrigin(httpBaseUrl: string) {
  const url = new URL(httpBaseUrl);
  return {
    localHttpHost: "127.0.0.1",
    localHttpPort: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  };
}

function ensureLinkedEnvironmentMatches(input: {
  readonly expectedEnvironmentId: string;
  readonly expectedProviderKind: RelayManagedEndpointProviderKind;
  readonly link: RelayEnvironmentLinkResponseType;
}): Effect.Effect<void, CloudEnvironmentLinkError> {
  if (input.link.environmentId !== input.expectedEnvironmentId) {
    return new CloudEnvironmentLinkError({
      message: m(msg("Relay returned credentials for a different environment.")),
    });
  }
  if (input.link.endpoint.providerKind !== input.expectedProviderKind) {
    return new CloudEnvironmentLinkError({
      message: m(msg("Relay returned credentials for a different endpoint provider.")),
    });
  }
  return Effect.void;
}

interface LinkEnvironmentToCloudInput {
  readonly accountId?: string;
  readonly connection: SavedRemoteConnection;
  readonly clerkToken: string;
}

type LinkEnvironmentToCloudRequirements =
  | HttpClient.HttpClient
  | ManagedRelay.ManagedRelayClient
  | MobileStorage.MobileStorage;

export const linkEnvironmentToCloudWithPreference = Effect.fn(
  "linkEnvironment.linkEnvironmentToCloudWithPreference",
)(function* (
  input: LinkEnvironmentToCloudInput & { readonly liveActivitiesEnabled: boolean },
): Effect.fn.Return<void, CloudEnvironmentLinkError, LinkEnvironmentToCloudRequirements> {
  if (!input.connection.bearerToken) {
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("Only a locally paired bearer connection can be linked to the cloud.")),
    });
  }
  const localBearerToken = input.connection.bearerToken;
  const environmentClient = yield* makeEnvironmentHttpApiClient(input.connection.httpBaseUrl);
  const host = yield* environmentClient.connect
    .linkState({ headers: { authorization: `Bearer ${localBearerToken}` } })
    .pipe(
      Effect.mapError(
        cloudEnvironmentLinkError(
          m(msg("Could not check the environment's owning account.")),
          (detail) =>
            m(msg("Could not check the environment's owning account: {detail}", { detail })),
        ),
      ),
    );
  const owner = host.cloudUserId ?? input.connection.accountId ?? input.accountId;
  const ownerAccountId = owner;
  if (!owner)
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("Choose a Connect account before linking this environment.")),
    });
  const token = yield* Effect.tryPromise({
    try: accountTokenReader(owner),
    catch: cloudEnvironmentLinkError(
      m(msg("Could not read the environment owner's token.")),
      (detail) => m(msg("Could not read the environment owner's token: {detail}", { detail })),
    ),
  });
  if (!token)
    return yield* new CloudEnvironmentLinkError({
      message: m(
        msg("Sign in to the environment's owning account before changing Live Activities."),
      ),
    });
  const clerkToken = token;
  const relayUrl = yield* requireRelayUrl();
  const relayClient = yield* ManagedRelay.ManagedRelayClient;
  const storage = yield* MobileStorage.MobileStorage;
  const deviceId = yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
    Effect.mapError(
      cloudEnvironmentLinkError(m(msg("Could not load the mobile device id.")), (detail) =>
        m(msg("Could not load the mobile device id: {detail}", { detail })),
      ),
    ),
  );
  const funding: { organizationId?: string } = yield* teamLinkFunding(clerkToken);
  let notificationsEnabled = true;
  if (funding.organizationId) {
    const teams = yield* Effect.tryPromise({
      try: () => createTeamsClient({ relayUrl, getToken: async () => clerkToken }).list(),
      catch: cloudEnvironmentLinkError(
        m(msg("Could not check company publishing policy.")),
        (detail) => m(msg("Could not check company publishing policy: {detail}", { detail })),
      ),
    });
    const company = teams.organizations.find(
      (org) => org.organizationId === funding.organizationId,
    );
    if (!company?.hasAccess)
      return yield* new CloudEnvironmentLinkError({
        message: m(msg("Company Connect access is not active.")),
      });
    notificationsEnabled = company.policy.publishAgentActivity;
  }
  const liveActivitiesEnabled = input.liveActivitiesEnabled && notificationsEnabled;
  const challenge = yield* relayClient
    .createEnvironmentLinkChallenge({
      clerkToken: clerkToken,
      payload: {
        notificationsEnabled,
        liveActivitiesEnabled,
        managedTunnelsEnabled: true,
      },
    })
    .pipe(
      Effect.mapError(
        decodedRelayClientError(`${relayUrl}/v1/client/environment-link-challenges failed`),
      ),
    );
  const proof = yield* environmentClient.connect
    .linkProof({
      headers: { authorization: `Bearer ${localBearerToken}` },
      payload: {
        challenge: challenge.challenge,
        relayIssuer: relayUrl,
        endpoint: {
          httpBaseUrl: input.connection.httpBaseUrl,
          wsBaseUrl: input.connection.wsBaseUrl,
          providerKind: MANAGED_ENDPOINT_PROVIDER_KIND,
        },
        origin: endpointOrigin(input.connection.httpBaseUrl),
      },
    })
    .pipe(
      Effect.mapError(
        cloudEnvironmentLinkError(m(msg("Could not obtain environment link proof.")), (detail) =>
          m(msg("Could not obtain environment link proof: {detail}", { detail })),
        ),
      ),
    );
  const link = yield* relayClient
    .linkEnvironment({
      clerkToken: clerkToken,
      payload: {
        deviceId,
        ...funding,
        proof,
        notificationsEnabled,
        liveActivitiesEnabled,
        managedTunnelsEnabled: true,
      },
    })
    .pipe(
      Effect.mapError(decodedRelayClientError(`${relayUrl}/v1/client/environment-links failed`)),
    );
  if (ownerAccountId && link.cloudUserId !== ownerAccountId)
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("Relay returned link credentials for a different account.")),
    });
  yield* ensureLinkedEnvironmentMatches({
    expectedEnvironmentId: input.connection.environmentId,
    expectedProviderKind: MANAGED_ENDPOINT_PROVIDER_KIND,
    link,
  });

  yield* environmentClient.connect
    .relayConfig({
      headers: { authorization: `Bearer ${localBearerToken}` },
      payload: {
        relayUrl,
        relayIssuer: link.relayIssuer,
        cloudUserId: link.cloudUserId,
        ...(link.organizationId ? { organizationId: link.organizationId } : {}),
        environmentCredential: link.environmentCredential,
        cloudMintPublicKey: link.cloudMintPublicKey,
        endpointRuntime: link.endpointRuntime,
      },
    })
    .pipe(
      Effect.mapError(
        cloudEnvironmentLinkError(
          m(msg("Could not configure environment relay access.")),
          (detail) => m(msg("Could not configure environment relay access: {detail}", { detail })),
        ),
      ),
    );
});

// An undecodable token funds the link personally, as before.
const teamLinkFunding = Effect.fn("linkEnvironment.teamLinkFunding")(function* (token: string) {
  const claims = yield* decodeRelayJwt(token).pipe(Effect.option);
  const userId = Option.isSome(claims) ? claims.value.sub : undefined;
  const organizationId = typeof userId === "string" ? selectedTeam(userId) : null;
  return organizationId ? { organizationId } : {};
});
