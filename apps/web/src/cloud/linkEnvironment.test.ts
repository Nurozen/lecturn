import {
  type DesktopBridge,
  EnvironmentId,
  type RelayClientInstallProgressEvent,
  WS_METHODS,
} from "@lecturn/contracts";
import { RelayWebClientId } from "@lecturn/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  EnvironmentSupervisor,
} from "@lecturn/client-runtime/connection";
import { type RpcSession } from "@lecturn/client-runtime/rpc";
import { EnvironmentRegistry } from "@lecturn/client-runtime/connection";
import { ManagedRelay } from "@lecturn/client-runtime/relay";
import { layerRemoteHttpClient } from "@lecturn/client-runtime/rpc";
import { __resetDesktopPrimaryAuthForTests } from "../environments/primary/desktopAuth";

import {
  linkEnvironmentToCloud,
  readCloudLinkState,
  type CloudLinkTarget,
  unlinkEnvironmentFromCloud,
  unpublishPrimaryEnvironmentBeforeSignOut,
} from "./linkEnvironment";

const TARGET = {
  environmentId: "environment-1",
  label: "Desktop",
  httpBaseUrl: "http://127.0.0.1:3000",
  wsBaseUrl: "ws://127.0.0.1:3000",
};

const LINK_TARGET: CloudLinkTarget = { environmentId: EnvironmentId.make(TARGET.environmentId) };

const SAVED_SERVICE_TARGET = {
  environmentId: "saved-service",
  label: "Service",
  httpBaseUrl: "http://127.0.0.1:3773",
  wsBaseUrl: "ws://127.0.0.1:3773",
};

const relayClientInstallDialog = vi.hoisted(() => ({
  requestConfirmation: vi.fn(),
  reportProgress: vi.fn(),
  finish: vi.fn(),
}));

vi.mock("./relayClientInstallDialog", () => ({
  requestRelayClientInstallConfirmation: relayClientInstallDialog.requestConfirmation,
  reportRelayClientInstallProgress: relayClientInstallDialog.reportProgress,
  finishRelayClientInstall: relayClientInstallDialog.finish,
}));

const createProof = vi.fn(() => Effect.succeed("dpop-proof"));
const layerDpopSigner = Layer.succeed(
  ManagedRelay.ManagedRelayDpopSigner,
  ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("thumbprint"),
    createProof,
  }),
);

function layerRelay() {
  const layerHttp = layerRemoteHttpClient(globalThis.fetch);
  return Layer.mergeAll(
    layerHttp,
    ManagedRelay.layer({
      relayUrl: "https://relay.example.test",
      clientId: RelayWebClientId,
    }).pipe(Layer.provideMerge(layerDpopSigner), Layer.provide(layerHttp)),
  );
}

function layerRegistry(options?: {
  readonly status?: { readonly status: "available"; readonly version: string };
  readonly installEvents?: ReadonlyArray<RelayClientInstallProgressEvent>;
}) {
  return Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const client = {
        [WS_METHODS.cloudGetRelayClientStatus]: () =>
          Effect.succeed(options?.status ?? { status: "available", version: "2026.6.0" }),
        [WS_METHODS.cloudInstallRelayClient]: () =>
          Stream.fromIterable(options?.installEvents ?? []),
      } as unknown as RpcSession["client"];
      const session: RpcSession = {
        client,
        initialConfig: Effect.never,
        subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
        ready: Effect.void,
        probe: Effect.void,
        inboundFrames: Effect.succeed(0),
        closed: Effect.never,
      };
      const makeSupervisor = Effect.fn(function* (prepared: Option.Option<PreparedConnection>) {
        return EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: new PrimaryConnectionTarget({
            environmentId: EnvironmentId.make(TARGET.environmentId),
            label: TARGET.label,
            httpBaseUrl: TARGET.httpBaseUrl,
            wsBaseUrl: TARGET.wsBaseUrl,
          }),
          state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
          session: yield* SubscriptionRef.make(Option.some(session)),
          prepared: yield* SubscriptionRef.make(prepared),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      });
      const supervisors = new Map([
        [
          TARGET.environmentId,
          yield* makeSupervisor(
            Option.some({
              environmentId: EnvironmentId.make(TARGET.environmentId),
              label: TARGET.label,
              httpBaseUrl: TARGET.httpBaseUrl,
              socketUrl: `${TARGET.wsBaseUrl}/ws`,
              httpAuthorization: { _tag: "Bearer", token: "desktop-bearer-token" },
              target: new PrimaryConnectionTarget({
                environmentId: EnvironmentId.make(TARGET.environmentId),
                label: TARGET.label,
                httpBaseUrl: TARGET.httpBaseUrl,
                wsBaseUrl: TARGET.wsBaseUrl,
              }),
            }),
          ),
        ],
        [
          SAVED_SERVICE_TARGET.environmentId,
          yield* makeSupervisor(
            Option.some({
              environmentId: EnvironmentId.make(SAVED_SERVICE_TARGET.environmentId),
              label: SAVED_SERVICE_TARGET.label,
              httpBaseUrl: SAVED_SERVICE_TARGET.httpBaseUrl,
              socketUrl: `${SAVED_SERVICE_TARGET.wsBaseUrl}/ws`,
              httpAuthorization: { _tag: "Bearer", token: "saved-service-token" },
              target: new BearerConnectionTarget({
                environmentId: EnvironmentId.make(SAVED_SERVICE_TARGET.environmentId),
                label: SAVED_SERVICE_TARGET.label,
                connectionId: "saved-service-connection",
              }),
            }),
          ),
        ],
      ]);
      const supervisorFor = (environmentId: EnvironmentId) => supervisors.get(environmentId)!;
      const registry = {
        run: <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(
            effect,
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisorFor(environmentId),
          ),
        runStream: <A, E, R>(environmentId: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
          Stream.provideService(
            stream,
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisorFor(environmentId),
          ),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
      return EnvironmentRegistry.EnvironmentRegistry.of(registry);
    }),
  );
}

function layerServices(options?: Parameters<typeof layerRegistry>[0]) {
  return Layer.mergeAll(layerRelay(), layerRegistry(options));
}

function withServices<A, E>(
  effect: Effect.Effect<
    A,
    E,
    | HttpClient.HttpClient
    | ManagedRelay.ManagedRelayClient
    | EnvironmentRegistry.EnvironmentRegistry
  >,
  options?: Parameters<typeof layerRegistry>[0],
) {
  return effect.pipe(Effect.provide(layerServices(options)));
}

function bodyText(body: BodyInit | null | undefined): string {
  return body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VITE_LECTURN_RELAY_URL", "https://relay.example.test");
  relayClientInstallDialog.requestConfirmation.mockResolvedValue(true);
});

afterEach(() => {
  __resetDesktopPrimaryAuthForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("web cloud link environment client", () => {
  it.effect("reads link state from the chosen environment with its own credentials", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({
          linked: true,
          cloudUserId: "user-1",
          relayUrl: "https://relay.example.test",
          relayIssuer: "https://relay.example.test",
          managedTunnelActive: true,
          publishAgentActivity: false,
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "lecturn://app", pathname: "/" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      for (const [target, token] of [
        [TARGET, "desktop-bearer-token"],
        [SAVED_SERVICE_TARGET, "saved-service-token"],
      ] as const) {
        fetchMock.mockClear();
        yield* withServices(
          readCloudLinkState({
            target: { environmentId: EnvironmentId.make(target.environmentId) },
          }),
        );

        const [input, init] = fetchMock.mock.calls[0]!;
        const request = new Request(input, init);
        expect(new URL(request.url).origin).toBe(target.httpBaseUrl);
        expect(request.credentials).not.toBe("include");
        expect(request.headers.get("authorization")).toBe(`Bearer ${token}`);
      }
    }),
  );

  it.effect(
    "links Decisions without notifications, live activities, tunnel, or relay installation",
    () =>
      Effect.gen(function* () {
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(
            Response.json({
              challenge: "challenge",
              expiresAt: "2026-06-06T00:05:00.000Z",
            }),
          )
          .mockResolvedValueOnce(Response.json("signed-proof"))
          .mockResolvedValueOnce(
            Response.json({
              ok: true,
              environmentId: TARGET.environmentId,
              endpoint: {
                httpBaseUrl: TARGET.httpBaseUrl,
                wsBaseUrl: TARGET.wsBaseUrl,
                providerKind: "manual",
              },
              endpointRuntime: null,
              relayIssuer: "https://relay.example.test",
              cloudUserId: "user-1",
              environmentCredential: "environment-credential",
              cloudMintPublicKey: "public-key",
            }),
          )
          .mockResolvedValueOnce(
            Response.json({ ok: true, endpointRuntimeStatus: { status: "disabled" } }),
          );
        vi.stubGlobal("fetch", fetchMock);

        yield* withServices(
          linkEnvironmentToCloud({
            target: LINK_TARGET,
            clerkToken: "clerk-token",
            mode: "decisions",
            publishAgentActivity: true,
          }),
        );

        expect(JSON.parse(bodyText(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
          managedTunnelsEnabled: false,
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
        });
        expect(relayClientInstallDialog.requestConfirmation).not.toHaveBeenCalled();
        expect(JSON.parse(bodyText(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
          managedTunnelsEnabled: false,
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
        });
        expect(JSON.parse(bodyText(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
          endpoint: { providerKind: "manual" },
        });
      }),
  );

  it.effect("reports why the relay kept the environment after a local unlink", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).startsWith("https://relay.example.test/")
            ? Response.json(
                {
                  _tag: "RelayInternalError",
                  code: "internal_error",
                  reason: "upstream_unavailable",
                  traceId: "trace-unlink",
                },
                { status: 500 },
              )
            : Response.json({ ok: true, endpointRuntimeStatus: null }),
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "lecturn://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      const error = yield* withServices(
        unlinkEnvironmentFromCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
      ).pipe(Effect.flip);

      expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
        "http://127.0.0.1:3000/api/connect/unlink",
        "https://relay.example.test/v1/client/environment-links/environment-1",
      ]);
      expect(error).toMatchObject({
        _tag: "CloudEnvironmentLinkError",
        message:
          "Disconnected locally, but Lecturn Connect did not confirm it removed this environment: Relay encountered an internal error (upstream_unavailable).",
        traceId: "trace-unlink",
      });
    }),
  );
});

describe("sign-out publication cleanup", () => {
  const linked = () =>
    Response.json({
      linked: true,
      cloudUserId: "owner",
      relayUrl: "https://relay.example.test",
      relayIssuer: "https://relay.example.test",
      managedTunnelActive: true,
      publishAgentActivity: true,
    });
  const localSuccess = () =>
    Response.json({ ok: true, endpointRuntimeStatus: { status: "disabled" } });

  it.effect("revokes remotely before removing local credentials", () =>
    Effect.gen(function* () {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(linked())
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(localSuccess());
      vi.stubGlobal("fetch", fetchMock);
      yield* withServices(
        unpublishPrimaryEnvironmentBeforeSignOut({
          target: LINK_TARGET,
          clerkToken: "token",
          userId: "owner",
        }),
      );
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/v1/client/environment-links/");
      expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/api/connect/unlink");
    }),
  );

  it.effect("preserves local publication on revocation failure and retries cleanup", () =>
    Effect.gen(function* () {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(linked())
        .mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
      vi.stubGlobal("fetch", fetchMock);
      const cleanup = unpublishPrimaryEnvironmentBeforeSignOut({
        target: LINK_TARGET,
        clerkToken: "token",
        userId: "owner",
      });
      yield* withServices(cleanup).pipe(Effect.flip);
      expect(
        fetchMock.mock.calls.some((call) => String(call[0]).includes("/api/connect/unlink")),
      ).toBe(false);
      fetchMock
        .mockResolvedValueOnce(linked())
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(localSuccess());
      yield* withServices(cleanup);
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain("/api/connect/unlink");
    }),
  );

  it.effect("retries local cleanup after the relay registration was already revoked", () =>
    Effect.gen(function* () {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(linked())
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(new Response("local cleanup failed", { status: 500 }));
      vi.stubGlobal("fetch", fetchMock);
      const cleanup = unpublishPrimaryEnvironmentBeforeSignOut({
        target: LINK_TARGET,
        clerkToken: "token",
        userId: "owner",
      });
      yield* withServices(cleanup).pipe(Effect.flip);
      // The relay's idempotent DELETE returns ok:false for an absent link.
      fetchMock
        .mockResolvedValueOnce(linked())
        .mockResolvedValueOnce(Response.json({ ok: false }))
        .mockResolvedValueOnce(localSuccess());
      yield* withServices(cleanup);
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain("/api/connect/unlink");
    }),
  );

  it.effect("stops a mismatched local host without revoking another owner's registration", () =>
    Effect.gen(function* () {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(linked())
        .mockResolvedValueOnce(localSuccess());
      vi.stubGlobal("fetch", fetchMock);
      yield* withServices(
        unpublishPrimaryEnvironmentBeforeSignOut({
          target: LINK_TARGET,
          clerkToken: null,
          userId: "other",
        }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/api/connect/unlink");
    }),
  );
});
