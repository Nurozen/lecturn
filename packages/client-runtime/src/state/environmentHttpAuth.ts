import { msg } from "gt-i18n";
import { translatableMessage } from "../errors/translatable.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  EnvironmentHttpCommonError,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@lecturn/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { withRelayClientTracing } from "@lecturn/shared/relayTracing";
import { FetchHttpClient, HttpClient, HttpClientResponse, type HttpMethod } from "effect/http";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import {
  ConnectionBlockedError,
  type PreparedConnection,
  type PreparedHttpAuthorization,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthTimeoutError,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";

const isConnectionBlockedError = Schema.is(ConnectionBlockedError);

export interface EnvironmentHttpAuthHeaders {
  readonly authorization?: string;
  readonly dpop?: string;
}

export function withOrchestrationProtocolHeader(
  headers: EnvironmentHttpAuthHeaders,
): EnvironmentHttpAuthHeaders & {
  readonly [ORCHESTRATION_PROTOCOL_HEADER]: typeof ORCHESTRATION_PROTOCOL_VERSION_TEXT;
} {
  return {
    ...headers,
    [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  };
}

/**
 * Cookie-authenticated environments need credentialed mode for cross-origin fetches; bearer/DPoP uses headers.
 * `FetchHttpClient` reads `RequestInit` from the fiber context per request.
 */
const withEnvironmentRequestInit = <A, E, R>(
  authorization: PreparedHttpAuthorization | null,
  requestInit: RequestInit | undefined,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  if (authorization !== null && requestInit === undefined) return request;
  return request.pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      ...requestInit,
      ...(authorization === null ? { credentials: "include" as const } : {}),
    }),
  );
};

const buildEnvironmentAuthHeaders = Effect.fn("environmentHttpAuth.buildEnvironmentAuthHeaders")(
  function* (
    authorization: PreparedHttpAuthorization | null,
    method: HttpMethod.HttpMethod,
    url: string,
    signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>,
  ): Effect.fn.Return<EnvironmentHttpAuthHeaders, RemoteEnvironmentAuthFetchError> {
    if (authorization === null) {
      return {};
    }
    if (authorization._tag === "Bearer") {
      return { authorization: `Bearer ${authorization.token}` };
    }
    if (Option.isNone(signer)) {
      return yield* new RemoteEnvironmentAuthFetchError({
        ...translatableMessage(
          msg("No DPoP signer is available to authorize the environment request."),
        ),
        cause: authorization._tag,
      });
    }
    const proof = yield* signer.value
      .createProof({ method, url, accessToken: authorization.accessToken })
      .pipe(
        Effect.mapError(
          (cause) =>
            new RemoteEnvironmentAuthFetchError({
              ...translatableMessage(
                msg("Could not create the environment request authorization proof."),
              ),
              cause,
            }),
        ),
      );
    return { authorization: `DPoP ${authorization.accessToken}`, dpop: proof };
  },
);

/**
 * A DPoP request is Lecturn Connect work, so its span starts an exported trace that
 * the environment continues; its local caller's span would leave that trace
 * without a root.
 */
export const executeAuthenticatedEnvironmentHttpRequest = <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(
  input: Parameters<typeof executeEnvironmentRequest<Group, A, E, R>>[0],
) =>
  input.prepared.httpAuthorization?._tag === "Dpop"
    ? executeEnvironmentRequest(input).pipe(
        Effect.withSpan(ENVIRONMENT_REQUEST_SPAN, { root: true }),
        withRelayClientTracing,
      )
    : executeEnvironmentRequest(input).pipe(Effect.withSpan(ENVIRONMENT_REQUEST_SPAN));

/** Sends the request with this client's own credentials on the supervised environment. */
export const executeConnectedEnvironmentHttpRequest = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentHttpRequest",
)(function* <Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1], A, E, R>(
  input: Omit<
    Parameters<typeof executeEnvironmentRequest<Group, A, E, R>>[0],
    "prepared" | "signer" | "remoteAuthorization"
  >,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) {
    return yield* new RemoteEnvironmentAuthFetchError({
      ...translatableMessage(msg("The environment is not connected.")),
      cause: supervisor.target._tag,
    });
  }
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    prepared: prepared.value,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
  });
});

/**
 * Starts a file download from a route outside the HTTP contract, on the supervised
 * environment. The caller reads the body, so it also bounds the whole download.
 */
export const openConnectedEnvironmentDownload = Effect.fn(
  "clientRuntime.state.openConnectedEnvironmentDownload",
)(function* (input: { readonly path: string; readonly timeoutMs: number }) {
  return yield* executeConnectedEnvironmentHttpRequest({
    // The path is not in any group, so the group's client goes unused.
    group: "auth",
    method: "GET",
    url: (_urls, httpBaseUrl) => environmentEndpointUrl(httpBaseUrl, input.path),
    timeoutMs: input.timeoutMs,
    requestInit: { credentials: "omit", cache: "no-store", redirect: "error" },
    request: Effect.fnUntraced(function* ({ url, headers }) {
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.get(url, { headers: { ...headers } });
      if (response.status >= 200 && response.status < 300) return response;
      // A declared error says whether the credential was rejected and can be renewed.
      const declared = yield* HttpClientResponse.schemaBodyJson(EnvironmentHttpCommonError)(
        response,
      ).pipe(Effect.option);
      if (Option.isSome(declared)) return yield* declared.value;
      return yield* HttpClientResponse.filterStatusOk(response);
    }),
  });
});

/** Why a download did not start, so each export can say it in its own words. */
export function environmentDownloadFailure(
  error: RemoteEnvironmentRequestError,
): "not-found" | "refused" | "unreachable" {
  switch (error._tag) {
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return error.status === 404 ? "not-found" : "refused";
    case "EnvironmentResourceNotFoundError":
      return "not-found";
    case "RemoteEnvironmentAuthFetchError":
      // The account cannot authorize the environment, so nothing was sent.
      return isConnectionBlockedError(error.cause) ? "refused" : "unreachable";
    case "RemoteEnvironmentAuthInvalidJsonError":
    case "RemoteEnvironmentAuthTimeoutError":
      return "unreachable";
    default:
      return "refused";
  }
}

const ENVIRONMENT_REQUEST_SPAN = "clientRuntime.state.executeAuthenticatedEnvironmentHttpRequest";

const executeEnvironmentRequest = Effect.fnUntraced(function* <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(input: {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target" | "accountId"
  >;
  readonly signer: Option.Option<ManagedRelay.ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]
  >;
  readonly method: HttpMethod.HttpMethod;
  /**
   * The URL to sign, from the group's contract URL builder. It encodes path
   * params exactly like the request client, so the DPoP proof matches the
   * URL actually sent. A route outside the contract builds on `httpBaseUrl`.
   */
  readonly url: (
    urls: ReturnType<typeof makeEnvironmentHttpApiUrlBuilder>[Group],
    httpBaseUrl: string,
  ) => string;
  readonly timeoutMs: number;
  /** Extra fetch options, such as refusing redirects for credentialed audio uploads. */
  readonly requestInit?: RequestInit;
  readonly group: Group;
  readonly request: (input: {
    readonly client: Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>>;
    readonly headers: EnvironmentHttpAuthHeaders;
    /** The signed URL, for a route the client does not cover. */
    readonly url: string;
  }) => Effect.Effect<A, E, R>;
  /** Some endpoints report rejected credentials in a successful response. */
  readonly isUnauthorizedResponse?: (response: NoInfer<A>) => boolean;
}): Effect.fn.Return<
  A,
  RemoteEnvironmentRequestError,
  Effect.Services<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>> | R
> {
  let httpBaseUrl = input.prepared.httpBaseUrl;
  const requestUrlFor = (baseUrl: string) =>
    input.url(makeEnvironmentHttpApiUrlBuilder(baseUrl)[input.group], baseUrl);
  return yield* Effect.gen(function* () {
    let rejectedAccessToken: string | undefined;
    for (;;) {
      let authorization = input.prepared.httpAuthorization;
      if (authorization?._tag === "Dpop") {
        const remote = input.remoteAuthorization;
        if (remote === undefined || Option.isNone(remote)) {
          return yield* new RemoteEnvironmentAuthFetchError({
            ...translatableMessage(
              msg("No relay authorization service is available for the environment request."),
            ),
            cause: input.prepared.target._tag,
          });
        }
        const authFetchError = (cause: unknown) =>
          new RemoteEnvironmentAuthFetchError({
            ...translatableMessage(msg("Could not authorize the environment request.")),
            cause,
          });
        const direct = authorization.directConnection;
        if (direct !== undefined) {
          authorization = yield* remote.value
            .authorizeDirectDpopHttp(direct, rejectedAccessToken)
            .pipe(Effect.mapError(authFetchError));
        } else {
          const target = input.prepared.target;
          // A direct route learned through Lecturn Connect carries the relay route's account.
          const accountId =
            target._tag === "RelayConnectionTarget" ? target.accountId : input.prepared.accountId;
          const current = yield* remote.value
            .authorizeDpopHttp({
              expectedEnvironmentId: input.prepared.environmentId,
              ...(accountId === undefined ? {} : { accountId }),
              ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken }),
            })
            .pipe(Effect.mapError(authFetchError));
          // A learned direct route keeps its own origin; only the token renews.
          if (target._tag === "RelayConnectionTarget") {
            httpBaseUrl = current.httpBaseUrl;
          }
          authorization = current.httpAuthorization;
        }
      }

      const requestUrl = requestUrlFor(httpBaseUrl);
      const client = yield* makeEnvironmentHttpApiGroupClient(httpBaseUrl, input.group);
      const headers = yield* buildEnvironmentAuthHeaders(
        authorization,
        input.method,
        requestUrl,
        input.signer,
      );
      const result = yield* executeEnvironmentHttpRequest(
        requestUrl,
        input.timeoutMs,
        withEnvironmentRequestInit(
          authorization,
          input.requestInit,
          input.request({ client, headers, url: requestUrl }),
        ),
      ).pipe(Effect.result);

      if (Result.isFailure(result)) {
        if (
          authorization?._tag === "Dpop" &&
          rejectedAccessToken === undefined &&
          result.failure._tag === "EnvironmentAuthInvalidError" &&
          result.failure.reason === "invalid_credential"
        ) {
          rejectedAccessToken = authorization.accessToken;
          continue;
        }
        return yield* result.failure;
      }

      if (
        authorization?._tag === "Dpop" &&
        input.isUnauthorizedResponse?.(result.success) === true
      ) {
        if (rejectedAccessToken === undefined) {
          rejectedAccessToken = authorization.accessToken;
          continue;
        }
        return yield* new RemoteEnvironmentAuthFetchError({
          ...translatableMessage(
            msg("The environment rejected the renewed session authorization."),
          ),
          cause: result.success,
        });
      }
      return result.success;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: input.timeoutMs,
      orElse: () =>
        Effect.fail(
          new RemoteEnvironmentAuthTimeoutError({
            requestUrl: requestUrlFor(httpBaseUrl),
            timeoutMs: input.timeoutMs,
          }),
        ),
    }),
  );
});
