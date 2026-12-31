import { beforeEach, vi } from "vite-plus/test";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Layer from "effect/Layer";
import { EnvironmentId } from "@lecturn/contracts";
import { RelayMobileClientId } from "@lecturn/contracts/relay";
import {
  EnvironmentSupervisor,
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "@lecturn/client-runtime/connection";
import { ManagedRelay, selectTeam } from "@lecturn/client-runtime/relay";
import { layerRemoteHttpClient, type RpcSession } from "@lecturn/client-runtime/rpc";
import { HttpClient } from "effect/http";

import * as MobileStorage from "../../persistence/mobile-storage";

import {
  linkEnvironmentToCloudWithPreference,
  updateLinkedEnvironmentLiveActivityPreference,
} from "./linkEnvironment";

const accountMode = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./accountTokenReaders", () => ({
  accountTokenReader: (id: string) => () => accountMode.read(id),
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        relay: {
          url: "https://relay.example.test",
        },
      },
    },
  },
}));

vi.mock("expo-device", () => ({
  deviceType: 1,
  DeviceType: {
    UNKNOWN: 0,
    PHONE: 1,
    TABLET: 2,
    DESKTOP: 3,
    TV: 4,
  },
  osVersion: "18.4.1",
  modelName: "iPhone 15 Pro",
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "ios",
  },
}));

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

const savedConnection = {
  environmentId: EnvironmentId.make("env-1"),
  environmentLabel: "Desktop",
  pairingUrl: "https://desktop.example.test/",
  displayUrl: "https://desktop.example.test/",
  httpBaseUrl: "https://desktop.example.test/",
  wsBaseUrl: "wss://desktop.example.test/ws",
  bearerToken: "local-bearer",
};

const createProofMock = vi.fn(
  (input: { readonly method: string; readonly url: string; readonly accessToken?: string }) =>
    Effect.succeed(`dpop:${input.method}:${input.url}`),
);
const layerTestDpopSigner = Layer.succeed(
  ManagedRelay.ManagedRelayDpopSigner,
  ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("client-proof-key-thumbprint"),
    createProof: (input) => createProofMock(input),
  }),
);

function layerCloudClient() {
  const layerHttpClient = layerRemoteHttpClient((input, init) => globalThis.fetch(input, init));
  return Layer.mergeAll(
    layerHttpClient,
    Layer.succeed(
      MobileStorage.MobileStorage,
      MobileStorage.MobileStorage.of({
        loadOrCreateAgentAwarenessDeviceId: Effect.succeed("device-1"),
        loadOrCreateAnalyticsDeviceId: Effect.succeed("analytics-device-1"),
        loadAgentAwarenessDeviceId: Effect.succeed("device-1"),
        loadAgentAwarenessRegistrationRecord: () => Effect.succeed(null),
        saveAgentAwarenessRegistrationRecord: () => Effect.void,
        clearAgentAwarenessRegistrationRecord: () => Effect.void,
        loadRecentThreadShortcuts: Effect.succeed([]),
        saveRecentThreadShortcuts: () => Effect.void,
      }),
    ),
    ManagedRelay.layer({
      relayUrl: "https://relay.example.test",
      clientId: RelayMobileClientId,
    }).pipe(Layer.provideMerge(layerTestDpopSigner), Layer.provide(layerHttpClient)),
  );
}

const withCloudServices = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | HttpClient.HttpClient
    | ManagedRelay.ManagedRelayClient
    | ManagedRelay.ManagedRelayDpopSigner
    | MobileStorage.MobileStorage
  >,
) => effect.pipe(Effect.provide(layerCloudClient()));

const linkedSupervisor = Effect.gen(function* () {
  const target = new PrimaryConnectionTarget({
    environmentId: savedConnection.environmentId,
    label: savedConnection.environmentLabel,
    httpBaseUrl: savedConnection.httpBaseUrl,
    wsBaseUrl: savedConnection.wsBaseUrl,
  });
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.none<RpcSession>()),
    prepared: yield* SubscriptionRef.make(
      Option.some<PreparedConnection>({
        environmentId: savedConnection.environmentId,
        label: savedConnection.environmentLabel,
        httpBaseUrl: savedConnection.httpBaseUrl,
        socketUrl: savedConnection.wsBaseUrl,
        httpAuthorization: { _tag: "Bearer", token: "local-bearer" },
        target,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
});

const linkPreparedEnvironment = (liveActivitiesEnabled: boolean) =>
  Effect.flatMap(linkedSupervisor, (supervisor) =>
    withCloudServices(
      linkEnvironmentToCloudWithPreference({
        clerkToken: "clerk-token",
        liveActivitiesEnabled,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor)),
    ),
  );

function validLinkProof() {
  return "signed-environment-link-jwt";
}

function validLinkResponse(environmentId = "env-1") {
  return {
    ok: true,
    environmentId,
    endpoint: {
      httpBaseUrl: "https://desktop.example.test/",
      wsBaseUrl: "wss://desktop.example.test/ws",
      providerKind: "manual",
    },
    endpointRuntime: null,
    relayIssuer: "https://relay.example.test",
    cloudUserId: "user_123",
    environmentCredential: "environment-credential",
    cloudMintPublicKey: "cloud-mint-public-key",
  };
}

function linkStateResponse() {
  return {
    linked: false,
    cloudUserId: null,
    relayUrl: null,
    relayIssuer: null,
    publishAgentActivity: true,
  };
}

function validLinkChallengeResponse() {
  return {
    challenge: "link-challenge",
    expiresAt: "2026-05-25T00:05:00.000Z",
  };
}

function requestBodyText(body: BodyInit | null | undefined): string {
  return body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body ?? "");
}

describe("mobile cloud link environment client", () => {
  beforeEach(() => {
    accountMode.read.mockReset().mockResolvedValue("owner-token");
    vi.restoreAllMocks();
    createProofMock.mockClear();
  });

  it.effect("skips Live Activity updates when the environment has no prepared connection", () =>
    Effect.gen(function* () {
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: new PrimaryConnectionTarget({
          environmentId: savedConnection.environmentId,
          label: savedConnection.environmentLabel,
          httpBaseUrl: savedConnection.httpBaseUrl,
          wsBaseUrl: savedConnection.wsBaseUrl,
        }),
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.none<RpcSession>()),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const result = yield* updateLinkedEnvironmentLiveActivityPreference(true).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("unexpected HTTP request")),
        ),
      );
      expect(result).toBe("disconnected");
    }),
  );

  it.effect(
    "rejects relay link credentials for a different environment before persisting relay config",
    () =>
      Effect.gen(function* () {
        const fetchMock = vi.fn((url: string | URL) => {
          if (String(url).endsWith("/api/connect/link-state")) {
            return Promise.resolve(
              Response.json({
                linked: true,
                cloudUserId: "user_123",
                relayUrl: "https://relay.example.test",
                relayIssuer: "https://relay.example.test",
                publishAgentActivity: true,
              }),
            );
          }
          if (String(url).endsWith("/api/connect/preferences")) {
            return Promise.resolve(Response.json(linkStateResponse()));
          }
          if (String(url).endsWith("/v1/client/environment-link-challenges")) {
            return Promise.resolve(Response.json(validLinkChallengeResponse()));
          }
          if (String(url).endsWith("/api/connect/link-proof")) {
            return Promise.resolve(Response.json(validLinkProof()));
          }
          return Promise.resolve(Response.json(validLinkResponse("env-other")));
        });
        vi.stubGlobal("fetch", fetchMock);

        const error = yield* linkPreparedEnvironment(true).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "CloudEnvironmentLinkError",
          message: "Relay returned credentials for a different environment.",
        });
        expect(fetchMock).toHaveBeenCalledTimes(5);
      }),
  );

  it.effect("rejects relay link credentials for a different managed endpoint provider", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((url: string | URL) => {
        if (String(url).endsWith("/api/connect/link-state")) {
          return Promise.resolve(
            Response.json({
              linked: true,
              cloudUserId: "user_123",
              relayUrl: "https://relay.example.test",
              relayIssuer: "https://relay.example.test",
              publishAgentActivity: true,
            }),
          );
        }
        if (String(url).endsWith("/api/connect/preferences")) {
          return Promise.resolve(Response.json(linkStateResponse()));
        }
        if (String(url).endsWith("/v1/client/environment-link-challenges")) {
          return Promise.resolve(Response.json(validLinkChallengeResponse()));
        }
        if (String(url).endsWith("/api/connect/link-proof")) {
          return Promise.resolve(Response.json(validLinkProof()));
        }
        return Promise.resolve(
          Response.json({
            ...validLinkResponse(),
            endpoint: {
              ...validLinkResponse().endpoint,
              providerKind: "cloudflare_tunnel",
            },
          }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      const error = yield* linkPreparedEnvironment(true).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "CloudEnvironmentLinkError",
        message: "Relay returned credentials for a different endpoint provider.",
      });
      expect(fetchMock).toHaveBeenCalledTimes(5);
    }),
  );

  it.effect("preserves disabled Live Activity preferences when linking an environment", () =>
    Effect.gen(function* () {
      const bodies: Array<unknown> = [];
      const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
        if (init?.body) {
          bodies.push(JSON.parse(requestBodyText(init.body)));
        }
        if (String(url).endsWith("/api/connect/link-state")) {
          return Promise.resolve(
            Response.json({
              linked: true,
              cloudUserId: "user_123",
              relayUrl: "https://relay.example.test",
              relayIssuer: "https://relay.example.test",
              publishAgentActivity: true,
            }),
          );
        }
        if (String(url).endsWith("/v1/client/environment-link-challenges")) {
          return Promise.resolve(Response.json(validLinkChallengeResponse()));
        }
        if (String(url).endsWith("/api/connect/link-proof")) {
          return Promise.resolve(Response.json(validLinkProof()));
        }
        if (String(url).endsWith("/v1/client/environment-links")) {
          return Promise.resolve(Response.json(validLinkResponse()));
        }
        if (String(url).endsWith("/api/connect/preferences")) {
          return Promise.resolve(Response.json(linkStateResponse()));
        }
        return Promise.resolve(
          Response.json({ ok: true, endpointRuntimeStatus: { status: "configured" } }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      yield* linkPreparedEnvironment(false);

      expect(bodies[0]).toEqual({ publishAgentActivity: true });
      expect(bodies[2]).toMatchObject({
        endpoint: {
          httpBaseUrl: "https://desktop.example.test/",
          wsBaseUrl: "wss://desktop.example.test/ws",
          providerKind: "manual",
        },
        origin: {
          localHttpHost: "127.0.0.1",
          localHttpPort: 443,
        },
      });
      expect(bodies[3]).toMatchObject({
        deviceId: "device-1",
        notificationsEnabled: true,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: false,
      });
      expect(bodies[4]).toMatchObject({
        cloudUserId: "user_123",
        environmentCredential: "environment-credential",
      });
    }),
  );
});

function jwtPart(value: object): string {
  return btoa(JSON.stringify(value)).replace(/=+$/u, "");
}

describe("multi-account host ownership", () => {
  const publishedHost = {
    linked: true,
    cloudUserId: "user_123",
    relayUrl: "https://relay.example.test",
    relayIssuer: "https://relay.example.test",
    publishAgentActivity: true,
  };
  const linkAs = (input: { readonly accountId?: string }) =>
    Effect.flatMap(linkedSupervisor, (supervisor) =>
      withCloudServices(
        linkEnvironmentToCloudWithPreference({
          clerkToken: "wrong-active-token",
          liveActivitiesEnabled: true,
          ...input,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor)),
      ),
    );

  /** Answers every link request and records the relay credentials and the host's own requests. */
  function stubLink(options: {
    readonly host: object;
    readonly link?: object;
    readonly teams?: object;
  }) {
    const relayTokens: string[] = [];
    const requests: Array<{ readonly path: string; readonly body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string | URL, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        requests.push({ path, body: init?.body ? JSON.parse(requestBodyText(init.body)) : null });
        if (path === "/api/connect/link-state") return Promise.resolve(Response.json(options.host));
        if (path === "/api/connect/preferences")
          return Promise.resolve(Response.json(linkStateResponse()));
        if (path === "/v1/client/environment-link-challenges") {
          relayTokens.push(new Headers(init?.headers).get("authorization") ?? "");
          return Promise.resolve(Response.json(validLinkChallengeResponse()));
        }
        if (path === "/api/connect/link-proof")
          return Promise.resolve(Response.json(validLinkProof()));
        if (path === "/v1/client/environment-links")
          return Promise.resolve(Response.json({ ...validLinkResponse(), ...options.link }));
        if (path === "/v1/teams") return Promise.resolve(Response.json(options.teams));
        return Promise.resolve(
          Response.json({ ok: true, endpointRuntimeStatus: { status: "configured" } }),
        );
      }),
    );
    return { relayTokens, requests };
  }

  beforeEach(() => {
    accountMode.read.mockReset().mockResolvedValue("owner-token");
  });

  it.effect("links a published host as its owner, not as the selected account", () =>
    Effect.gen(function* () {
      const { relayTokens } = stubLink({ host: publishedHost });
      yield* linkAs({ accountId: "selected-other-account" });
      expect(accountMode.read.mock.calls).toEqual([["user_123"]]);
      expect(relayTokens).toEqual(["Bearer owner-token"]);
    }),
  );

  it.effect("requires an explicit account for an unpublished host", () =>
    Effect.gen(function* () {
      const { requests } = stubLink({
        host: { ...linkStateResponse(), publishAgentActivity: false },
      });
      const error = yield* linkAs({}).pipe(Effect.flip);
      expect(error.message).toContain("Choose a Connect account");
      expect(requests.map(({ path }) => path)).toEqual(["/api/connect/link-state"]);
    }),
  );

  it.effect("keeps the tunnel of a host that is linked again", () =>
    Effect.gen(function* () {
      const { requests } = stubLink({
        host: { ...publishedHost, managedTunnelActive: true },
        link: { endpoint: { ...validLinkResponse().endpoint, providerKind: "cloudflare_tunnel" } },
      });
      yield* linkAs({});
      expect(
        requests.find(({ path }) => path === "/v1/client/environment-links")?.body,
      ).toMatchObject({ managedTunnelsEnabled: true });
      expect(requests.find(({ path }) => path === "/api/connect/link-proof")?.body).toMatchObject({
        endpoint: { providerKind: "cloudflare_tunnel" },
      });
    }),
  );

  it.effect("leaves publishing off when the company policy forbids it", () =>
    Effect.gen(function* () {
      const claims = jwtPart({ sub: "user_123" });
      const header = jwtPart({ alg: "EdDSA", typ: "JWT" });
      accountMode.read.mockResolvedValue(`${header}.${claims}.c2lnbmF0dXJl`);
      selectTeam("user_123", "org_1");
      yield* Effect.addFinalizer(() => Effect.sync(() => selectTeam("user_123", null)));
      const { requests } = stubLink({
        host: publishedHost,
        teams: {
          organizations: [
            {
              organizationId: "org_1",
              name: "Company",
              role: "member",
              purchasedSeats: 1,
              assignedSeats: 1,
              hasSeat: true,
              hasAccess: true,
              policy: { allowedProviders: null, publishAgentActivity: false },
            },
          ],
        },
      });
      yield* linkAs({});
      expect(requests.map(({ path }) => path)).not.toContain("/api/connect/preferences");
      expect(
        requests.find(({ path }) => path === "/v1/client/environment-links")?.body,
      ).toMatchObject({
        organizationId: "org_1",
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
      });
    }),
  );
});
