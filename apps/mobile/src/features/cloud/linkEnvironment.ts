import {
  selectedTeam,
  createTeamsClient,
  ManagedRelay,
  relayClientErrorDetail,
} from "@lecturn/client-runtime/relay";
import { decodeRelayJwt } from "@lecturn/shared/relayJwt";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Schema from "effect/Schema";
import type { HttpClientResponse } from "effect/http";
import {
  EnvironmentCloudEndpointUnavailableError,
  EnvironmentHttpBadRequestError,
  EnvironmentHttpConflictError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
} from "@lecturn/contracts";
import {
  RelayOkResponse,
  type RelayEnvironmentLinkResponse as RelayEnvironmentLinkResponseType,
  type RelayManagedEndpointProviderKind,
} from "@lecturn/contracts/relay";
import { EnvironmentSupervisor } from "@lecturn/client-runtime/connection";
import { findErrorTraceId } from "@lecturn/client-runtime/errors";

import { executeConnectedEnvironmentHttpRequest } from "@lecturn/client-runtime/state/environmentHttpAuth";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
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
    relayLinkCommitted: Schema.optionalKey(Schema.Literal(true)),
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

// Live Activities need only agent activity, so a phone never starts a tunnel on the host.
const PUBLISH_ONLY_PROVIDER_KIND = "manual" satisfies RelayManagedEndpointProviderKind;
const MANAGED_ENDPOINT_PROVIDER_KIND =
  "cloudflare_tunnel" satisfies RelayManagedEndpointProviderKind;

function cloudEnvironmentLinkError(
  message: string,
  withDetail: (detail: string) => string,
  options?: { readonly relayLinkCommitted: true },
) {
  return (cause: unknown) => {
    const environmentError = findEnvironmentCloudApiError(cause);
    const traceId = findErrorTraceId(cause);
    const detail = environmentError
      ? withDetail(environmentError.message)
      : withDevCause(message, cause);
    return new CloudEnvironmentLinkError({
      message: detail,
      cause,
      ...options,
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

const decodeRelayOkResponse = Schema.decodeUnknownEffect(RelayOkResponse);

export const updateLinkedEnvironmentLiveActivityPreference = Effect.fn(
  "linkEnvironment.updateLinkedEnvironmentLiveActivityPreference",
)(function* (liveActivitiesEnabled: boolean) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  if (Option.isNone(yield* SubscriptionRef.get(supervisor.prepared))) {
    return "disconnected" as const;
  }

  return yield* executeConnectedEnvironmentHttpRequest<
    "connect",
    HttpClientResponse.HttpClientResponse,
    unknown,
    never
  >({
    group: "connect",
    method: "POST",
    url: (urls) => urls.liveActivityPreference(),
    timeoutMs: 8_000,
    requestInit: { redirect: "error" },
    isUnauthorizedResponse: (response) => response.status === 401,
    request: ({ client, headers }) =>
      client.liveActivityPreference({
        headers,
        payload: { liveActivitiesEnabled },
        responseMode: "response-only",
      }),
  }).pipe(
    Effect.flatMap((response) =>
      Effect.gen(function* () {
        if (response.status === 404) return "unsupported" as const;
        if (response.status === 200) {
          const json = yield* response.json;
          const result = yield* decodeRelayOkResponse(json);
          return result.ok ? ("updated" as const) : ("unlinked" as const);
        }
        return yield* new CloudEnvironmentLinkError({
          message: m(msg("Environment returned HTTP {status}."), { status: response.status }),
        });
      }),
    ),
    Effect.mapError(
      cloudEnvironmentLinkError(
        m(msg("Could not update the environment's Live Activity preference.")),
        (detail) =>
          m(msg("Could not update the environment's Live Activity preference: {detail}"), {
            detail,
          }),
      ),
    ),
  );
});

// Linking can install the relay client and start a managed tunnel before it answers.
const CLOUD_LINK_REQUEST_TIMEOUT_MS = 60_000;

/** Links the supervised environment, signing its requests with this device's own credential. */
export const linkEnvironmentToCloudWithPreference = Effect.fn(
  "linkEnvironment.linkEnvironmentToCloudWithPreference",
)(function* (input: {
  readonly clerkToken: string;
  readonly accountId?: string;
  readonly liveActivitiesEnabled: boolean;
}) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) {
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("The environment is not connected.")),
    });
  }
  const { environmentId, httpBaseUrl, target } = prepared.value;
  const wsBaseUrl =
    target._tag === "PrimaryConnectionTarget"
      ? target.wsBaseUrl
      : httpBaseUrl.replace(/^http/, "ws");
  // The account that owns the host signs the link, whichever account is active.
  const host = yield* executeConnectedEnvironmentHttpRequest({
    group: "connect",
    method: "GET",
    url: (urls) => urls.linkState(),
    timeoutMs: CLOUD_LINK_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.linkState({ headers }),
  }).pipe(
    Effect.mapError(
      cloudEnvironmentLinkError(
        m(msg("Could not check the environment's owning account.")),
        (detail) =>
          m(msg("Could not check the environment's owning account: {detail}", { detail })),
      ),
    ),
  );
  const ownerAccountId = host.cloudUserId ?? input.accountId;
  if (!ownerAccountId)
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("Choose a Connect account before linking this environment.")),
    });
  const clerkToken = yield* Effect.tryPromise({
    try: accountTokenReader(ownerAccountId),
    catch: cloudEnvironmentLinkError(
      m(msg("Could not read the environment owner's token.")),
      (detail) => m(msg("Could not read the environment owner's token: {detail}", { detail })),
    ),
  });
  if (!clerkToken)
    return yield* new CloudEnvironmentLinkError({
      message: m(
        msg("Sign in to the environment's owning account before changing Live Activities."),
      ),
    });
  // A host too old to change the preference itself is linked again; its tunnel must survive that.
  const managedTunnelsEnabled = host.linked && host.managedTunnelActive === true;
  const providerKind = managedTunnelsEnabled
    ? MANAGED_ENDPOINT_PROVIDER_KIND
    : PUBLISH_ONLY_PROVIDER_KIND;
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
  // Publishing is a host-local setting, so enable it before committing a link a retry would skip,
  // but only after the company policy has allowed it.
  if (notificationsEnabled)
    yield* executeConnectedEnvironmentHttpRequest({
      group: "connect",
      method: "POST",
      url: (urls) => urls.preferences(),
      timeoutMs: CLOUD_LINK_REQUEST_TIMEOUT_MS,
      request: ({ client, headers }) =>
        client.preferences({ headers, payload: { publishAgentActivity: true } }),
    }).pipe(
      Effect.mapError(
        cloudEnvironmentLinkError(
          m(msg("Could not turn on agent activity publishing.")),
          (detail) => m(msg("Could not turn on agent activity publishing: {detail}", { detail })),
        ),
      ),
    );
  const liveActivitiesEnabled = input.liveActivitiesEnabled && notificationsEnabled;
  const challenge = yield* relayClient
    .createEnvironmentLinkChallenge({
      clerkToken,
      payload: {
        notificationsEnabled,
        liveActivitiesEnabled,
        managedTunnelsEnabled,
      },
    })
    .pipe(
      Effect.mapError(
        decodedRelayClientError(`${relayUrl}/v1/client/environment-link-challenges failed`),
      ),
    );
  const proof = yield* executeConnectedEnvironmentHttpRequest({
    group: "connect",
    method: "POST",
    url: (urls) => urls.linkProof(),
    timeoutMs: CLOUD_LINK_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) =>
      client.linkProof({
        headers,
        payload: {
          challenge: challenge.challenge,
          relayIssuer: relayUrl,
          endpoint: { httpBaseUrl, wsBaseUrl, providerKind },
          origin: endpointOrigin(httpBaseUrl),
        },
      }),
  }).pipe(
    Effect.mapError(
      cloudEnvironmentLinkError(m(msg("Could not obtain environment link proof.")), (detail) =>
        m(msg("Could not obtain environment link proof: {detail}", { detail })),
      ),
    ),
  );
  const link = yield* relayClient
    .linkEnvironment({
      clerkToken,
      payload: {
        deviceId,
        ...funding,
        proof,
        notificationsEnabled,
        liveActivitiesEnabled,
        managedTunnelsEnabled,
      },
    })
    .pipe(
      Effect.mapError(decodedRelayClientError(`${relayUrl}/v1/client/environment-links failed`)),
    );
  if (link.cloudUserId !== ownerAccountId)
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("Relay returned link credentials for a different account.")),
    });
  yield* ensureLinkedEnvironmentMatches({
    expectedEnvironmentId: environmentId,
    expectedProviderKind: providerKind,
    link,
  });

  yield* executeConnectedEnvironmentHttpRequest({
    group: "connect",
    method: "POST",
    url: (urls) => urls.relayConfig(),
    timeoutMs: CLOUD_LINK_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) =>
      client.relayConfig({
        headers,
        payload: {
          relayUrl,
          relayIssuer: link.relayIssuer,
          cloudUserId: link.cloudUserId,
          ...(link.organizationId ? { organizationId: link.organizationId } : {}),
          environmentCredential: link.environmentCredential,
          cloudMintPublicKey: link.cloudMintPublicKey,
          endpointRuntime: link.endpointRuntime,
        },
      }),
  }).pipe(
    Effect.mapError(
      cloudEnvironmentLinkError(
        m(msg("Could not configure environment relay access.")),
        (detail) => m(msg("Could not configure environment relay access: {detail}", { detail })),
        { relayLinkCommitted: true },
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
