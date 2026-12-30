import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import {
  AppId,
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  GuestShareId,
  guestSessionCookieName,
  ProjectId,
  ProviderInstanceId,
  SquireId,
  ThreadId,
  type ManagedPolicySummary,
  type ServerSettings,
} from "@lecturn/contracts";
import * as NodeNet from "node:net";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import { formatAppSubject, formatEmbedSubject } from "../apps/subjects.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { base64UrlEncode } from "../auth/utils.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as PreviewTunnel from "./PreviewTunnel.ts";

const listen = (onConnection: (socket: NodeNet.Socket) => void) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ server: NodeNet.Server; sockets: Set<NodeNet.Socket> }>((resolve) => {
          const sockets = new Set<NodeNet.Socket>();
          const server = NodeNet.createServer((socket) => {
            sockets.add(socket);
            onConnection(socket);
          });
          server.listen(0, "127.0.0.1", () => resolve({ server, sockets }));
        }),
    ),
    ({ server, sockets }) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => resolve());
          }),
      ),
  ).pipe(Effect.map(({ server }) => ({ port: (server.address() as NodeNet.AddressInfo).port })));

/** Settings the route reads; `set` publishes a change as the real service does. */
const makeSettings = Effect.fn(function* (
  enablePreviewTunnel = true,
  managedPolicy?: ManagedPolicySummary,
  /** Applied right after the first read, as a change landing while a tunnel dials. */
  afterFirstRead?: Partial<ServerSettings>,
) {
  const current = yield* Ref.make<ServerSettings>({
    ...DEFAULT_SERVER_SETTINGS,
    enablePreviewTunnel,
  });
  const changes = yield* PubSub.unbounded<ServerSettings>();
  const set = (patch: Partial<ServerSettings>) =>
    Ref.updateAndGet(current, (settings) => ({ ...settings, ...patch })).pipe(
      Effect.flatMap((settings) => PubSub.publish(changes, settings)),
    );
  let pendingChange = afterFirstRead;
  return {
    set,
    layer: Layer.mock(ServerSettingsService, {
      managedPolicy,
      getSettings: Ref.get(current).pipe(
        Effect.tap(() => {
          const change = pendingChange;
          pendingChange = undefined;
          return change ? set(change) : Effect.void;
        }),
      ),
      streamChanges: Stream.fromPubSub(changes),
      subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
    }),
  };
});

/** Serves the tunnel route; `wsTicket=reader` authenticates without terminal:operate. */
const serveTunnel = (
  sessionInvalidated: Effect.Effect<void> = Effect.never,
  settings?: Layer.Layer<ServerSettingsService>,
) =>
  Effect.gen(function* () {
    const settingsLayer = settings ?? (yield* makeSettings()).layer;
    const services = yield* Layer.build(
      HttpRouter.serve(PreviewTunnel.routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(PreviewTunnel.layer.pipe(Layer.provide(settingsLayer))),
        Layer.provide(
          Layer.mock(SessionStore.SessionStore, {
            cookieName: "lecturn_session",
            legacyCookieName: undefined,
            awaitInvalidation: () => sessionInvalidated,
          }),
        ),
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth, {
            authenticateWebSocketUpgrade: (request) =>
              Effect.succeed({
                sessionId: AuthSessionId.make("tunnel-test"),
                subject: "tunnel-test",
                method: "bearer-access-token",
                scopes: request.url.includes("wsTicket=reader")
                  ? [AuthOrchestrationReadScope]
                  : [AuthOrchestrationReadScope, AuthTerminalOperateScope],
              }),
          }),
        ),
      ),
    );
    const origin = new URL(
      HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address),
    );
    return { origin: `ws://${origin.host}`, port: Number(origin.port) };
  });

const openTunnel = (url: string, headers: Record<string, string> = {}) =>
  Effect.acquireRelease(
    Effect.sync(() => new NodeWS.WebSocket(url, { headers })),
    (socket) => Effect.sync(() => socket.terminate()),
  );

/** How the route turned down a tunnel: its status, and whether it marked the port as the reason. */
const refusal = (client: NodeWS.WebSocket) =>
  Effect.promise(
    () =>
      new Promise<{ status: number | undefined; portRefused: boolean }>((resolve, reject) => {
        client.on("unexpected-response", (_request, response) =>
          resolve({
            status: response.statusCode,
            portRefused:
              response.headers[PreviewTunnel.PREVIEW_TUNNEL_PORT_REFUSED_HEADER] !== undefined,
          }),
        );
        client.on("open", () => reject(new Error("tunnel opened")));
        client.on("error", reject);
      }),
  );

it.effect("pipes bytes both ways between the WebSocket and the loopback port", () =>
  Effect.gen(function* () {
    const upstreamReceived: number[] = [];
    const upstream = yield* listen((socket) => {
      socket.write(Uint8Array.of(0x10, 0x11));
      socket.on("data", (chunk) => {
        upstreamReceived.push(...chunk);
        socket.write(Buffer.concat([Uint8Array.of(0xee), chunk]));
      });
    });
    const tunnel = yield* serveTunnel();
    const client = yield* openTunnel(`${tunnel.origin}/api/preview/tunnel?port=${upstream.port}`);
    const clientReceived: number[] = [];
    const done = Promise.withResolvers<void>();
    client.on("error", done.reject);
    client.on("message", (data: Buffer) => {
      clientReceived.push(...data);
      if (clientReceived.length === 2) client.send(Uint8Array.of(0x01, 0x02, 0x03));
      if (clientReceived.length === 6) done.resolve();
    });
    yield* Effect.promise(() => done.promise);
    expect(upstreamReceived).toEqual([0x01, 0x02, 0x03]);
    expect(clientReceived).toEqual([0x10, 0x11, 0xee, 0x01, 0x02, 0x03]);
  }),
);

it.effect.each([
  { case: "the server's own port", target: "self", ticket: "operator", portRefused: true },
  {
    case: "a session without terminal:operate",
    target: "listed",
    ticket: "reader",
    portRefused: false,
  },
] as const)("refuses $case with 403 before dialling", ({ target, ticket, portRefused }) =>
  Effect.gen(function* () {
    let dialled = 0;
    const countDial = (socket: NodeNet.Socket) => {
      dialled++;
      socket.destroy();
    };
    const listed = yield* listen(countDial);
    const tunnel = yield* serveTunnel();
    const port = { listed: listed.port, self: tunnel.port }[target];
    const client = yield* openTunnel(
      `${tunnel.origin}/api/preview/tunnel?port=${port}&wsTicket=${ticket}`,
    );
    const response = yield* refusal(client);
    expect(response).toEqual({ status: 403, portRefused });
    expect(dialled).toBe(0);
  }),
);

it.effect("answers a port nothing listens on with 403, marked as about the port", () =>
  Effect.gen(function* () {
    const closed = yield* Effect.promise(
      () =>
        new Promise<number>((resolve) => {
          const server = NodeNet.createServer();
          server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as NodeNet.AddressInfo;
            server.close(() => resolve(port));
          });
        }),
    );
    const tunnel = yield* serveTunnel();
    const client = yield* openTunnel(`${tunnel.origin}/api/preview/tunnel?port=${closed}`);
    const response = yield* refusal(client);
    expect(response).toEqual({ status: 403, portRefused: true });
  }),
);

it.effect("closes an open tunnel when its session is revoked", () =>
  Effect.gen(function* () {
    const upstreamClosed = Promise.withResolvers<void>();
    const upstream = yield* listen((socket) => socket.on("close", () => upstreamClosed.resolve()));
    const revoked = yield* Deferred.make<void>();
    const tunnel = yield* serveTunnel(Deferred.await(revoked));
    const client = yield* openTunnel(`${tunnel.origin}/api/preview/tunnel?port=${upstream.port}`);
    yield* Effect.promise(() => new Promise((resolve) => client.once("open", resolve)));
    const clientClosed = new Promise((resolve) => client.once("close", resolve));
    yield* Deferred.succeed(revoked, undefined);
    yield* Effect.promise(() => Promise.all([clientClosed, upstreamClosed.promise]));
  }),
);

it.effect.each([
  { case: "the setting", enabled: false, policy: undefined },
  {
    case: "a policy, whatever the setting",
    enabled: true,
    policy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { previewTunnel: false },
    } satisfies ManagedPolicySummary,
  },
])("refuses every tunnel with 403 when $case turns it off", ({ enabled, policy }) =>
  Effect.gen(function* () {
    let dialled = 0;
    const listed = yield* listen((socket) => {
      dialled++;
      socket.destroy();
    });
    const settings = yield* makeSettings(enabled, policy);
    const tunnel = yield* serveTunnel(Effect.never, settings.layer);
    const client = yield* openTunnel(`${tunnel.origin}/api/preview/tunnel?port=${listed.port}`);
    const status = yield* Effect.promise(
      () =>
        new Promise<{ status: number | undefined; disabled: boolean }>((resolve, reject) => {
          client.on("unexpected-response", (_request, response) =>
            resolve({
              status: response.statusCode,
              disabled:
                response.headers[PreviewTunnel.PREVIEW_TUNNEL_DISABLED_HEADER] !== undefined,
            }),
          );
          client.on("open", () => reject(new Error("tunnel opened")));
          client.on("error", reject);
        }),
    );
    expect(status).toEqual({ status: 403, disabled: true });
    expect(dialled).toBe(0);
  }),
);

it.effect("closes an open tunnel when the setting turns it off", () =>
  Effect.gen(function* () {
    const upstreamClosed = Promise.withResolvers<void>();
    const upstream = yield* listen((socket) => socket.on("close", () => upstreamClosed.resolve()));
    const settings = yield* makeSettings();
    const tunnel = yield* serveTunnel(Effect.never, settings.layer);
    const client = yield* openTunnel(`${tunnel.origin}/api/preview/tunnel?port=${upstream.port}`);
    yield* Effect.promise(() => new Promise((resolve) => client.once("open", resolve)));
    const clientClosed = new Promise((resolve) => client.once("close", resolve));
    yield* settings.set({ enablePreviewTunnel: false });
    yield* Effect.promise(() => Promise.all([clientClosed, upstreamClosed.promise]));
  }),
);

it.effect("closes a tunnel the setting turns off while it is still dialling", () =>
  Effect.gen(function* () {
    const settings = yield* makeSettings(true, undefined, { enablePreviewTunnel: false });
    const upstreamClosed = Promise.withResolvers<void>();
    const upstream = yield* listen((socket) => socket.on("close", () => upstreamClosed.resolve()));
    const tunnel = yield* serveTunnel(Effect.never, settings.layer);
    const client = yield* openTunnel(`${tunnel.origin}/api/preview/tunnel?port=${upstream.port}`);
    const clientClosed = new Promise((resolve) => client.once("close", resolve));
    yield* Effect.promise(() => Promise.all([clientClosed, upstreamClosed.promise]));
  }),
);

/** What an agent's own thread holds for `/mcp`; with `squire`, a Squire's home thread. */
const agentCredential = (squire?: { readonly squireId: SquireId; readonly role: "lead" }) =>
  McpSessionRegistry.__testing.make().pipe(
    Effect.flatMap((registry) =>
      registry.issue({
        threadId: ThreadId.make("thread-agent"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        ...(squire && { squire }),
      }),
    ),
    Effect.map(({ config }) => ({ authorization: config.authorizationHeader })),
    Effect.provideService(
      HttpServer.HttpServer,
      HttpServer.HttpServer.of({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
        serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
      }),
    ),
    Effect.provideService(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
  );

it.effect("opens to the owner's session and to no app, embed, guest, agent or Squire", () =>
  Effect.gen(function* () {
    let dialled = 0;
    const upstream = yield* listen((socket) => {
      dialled++;
      socket.write(Uint8Array.of(0x10));
    });
    const settings = yield* makeSettings();
    const services = yield* Layer.build(
      HttpRouter.serve(PreviewTunnel.routeLayer, { disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(PreviewTunnel.layer.pipe(Layer.provide(settings.layer))),
        Layer.provideMerge(EnvironmentAuth.layer),
        Layer.provideMerge(SessionStore.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(Sqlite.layerMemory),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(ServerEnvironment.layerIdentity),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-tunnel-auth-" })),
      ),
    );
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const address = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    const url = `ws://${new URL(address).host}/api/preview/tunnel?port=${upstream.port}`;
    const scopes = [...AuthStandardClientScopes];
    expect(scopes).toContain(AuthTerminalOperateScope);

    const owner = yield* auth.issueSession({ scopes });
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const opened = yield* openTunnel(url, bearer(owner.token));
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          opened.on("message", () => resolve());
          opened.on("error", reject);
        }),
    );
    expect(dialled).toBe(1);

    const appId = AppId.make("dev.rocketwright.app");
    // Each with every scope of the owner, so the kind of session is what turns it away.
    const app = yield* auth.issueSession({ subject: formatAppSubject(appId), scopes });
    const embed = yield* auth.issueSession({
      subject: formatEmbedSubject(appId, ProjectId.make("project-1")),
      scopes,
    });
    const mcpClient = yield* auth.issueMcpClientSession({
      label: "Agent",
      access: "full-access",
      peerLink: false,
      client: { deviceType: "unknown" },
    });
    const shareId = GuestShareId.make("share-1");
    const claims = base64UrlEncode(JSON.stringify({ kind: "session", threadId: "t", shareId }));
    const signer = yield* PayloadSigner.make("guest-share-signing-key").pipe(
      Effect.provide(services),
    );
    const guest = `${claims}.${yield* signer.sign(claims)}`;
    const embedTicket = yield* auth.issueWebSocketTicket(embed, { use: "media" });

    const refused: Record<string, readonly [url: string, headers: Record<string, string>]> = {
      "nobody signed in": [url, {}],
      "an app": [url, bearer(app.token)],
      "an embed": [url, bearer(embed.token)],
      "an embed's ticket": [
        `${url}&wsTicket=${encodeURIComponent(Redacted.value(embedTicket.ticket))}`,
        {},
      ],
      "a guest's cookie": [url, { cookie: `${guestSessionCookieName(shareId)}=${guest}` }],
      "a guest's token": [url, bearer(guest)],
      "an outside agent": [url, bearer(mcpClient.token)],
      "a thread's agent": [url, yield* agentCredential()],
      "a Squire": [
        url,
        yield* agentCredential({ squireId: SquireId.make("squire:lead"), role: "lead" }),
      ],
    };
    for (const [name, [target, headers]] of Object.entries(refused)) {
      const { status } = yield* refusal(yield* openTunnel(target, headers));
      expect([401, 403], name).toContain(status);
    }
    expect(dialled).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
