import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AppId,
  AuthMcpClientAccess,
  AuthStandardClientScopes,
  type AuthCreatePairingCredentialInput,
  type EnvironmentCloudLinkStateResult,
  EnvironmentHttpApi,
  EnvironmentId,
  GuestShareId,
  guestSessionCookieName,
  MCP_PEER_LINK_SOFTWARE_ID,
  mcpClientScopes,
  ProjectId,
  ProviderInstanceId,
  SquireId,
  ThreadId,
} from "@lecturn/contracts";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpServer } from "effect/http";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as NetAddress from "effect/net/NetAddress";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { formatAppSubject, formatEmbedSubject } from "../apps/subjects.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ServerConfig from "../config.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as PayloadSigner from "./PayloadSigner.ts";
import { base64UrlEncode } from "./utils.ts";
import * as McpOAuth from "./McpOAuth.ts";
import * as McpOAuthHttp from "./mcpOAuthHttp.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

class AuthTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.mcpOAuth) {}

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-mcp-oauth-test-" });
const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const GUEST_SHARE = GuestShareId.make("share-1");
type HostedApp = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
const HOSTED_MARKER = "https://lecturn.cloudgatherer.net/.well-known/lecturn-agent-approval.json";
/** The exact file the web build emits (`apps/web/vite/hostedAgentApproval.ts`), as Vercel serves it. */
const hostedAppWithPage: HostedApp = () =>
  Promise.resolve(
    new Response('{"approvalPath":"/approve-agent"}', {
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  );
const notLinked: EnvironmentCloudLinkStateResult = {
  linked: false,
  cloudUserId: null,
  relayUrl: null,
  relayIssuer: null,
  publishAgentActivity: false,
};
const makeLayerRoutes = (
  capture: (auth: EnvironmentAuth.EnvironmentAuth["Service"], guestSession: string) => void,
  linkState: EnvironmentCloudLinkStateResult,
  hostedApp: HostedApp,
) =>
  Layer.mergeAll(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const claims = base64UrlEncode(
          encodeJson({ kind: "session", threadId: "thread-1", shareId: GUEST_SHARE }),
        );
        const signer = yield* PayloadSigner.make("guest-share-signing-key");
        capture(yield* EnvironmentAuth.EnvironmentAuth, `${claims}.${yield* signer.sign(claims)}`);
      }),
    ),
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(
        McpOAuthHttp.layer.pipe(
          Layer.provide(McpOAuth.layer),
          Layer.provide(ServerSettings.layerTest({ linkedEnvironmentsEnabled: true })),
          Layer.provide(
            Layer.mock(CloudLink.CloudLink)({ linkState: () => Effect.succeed(linkState) }),
          ),
          Layer.provide(
            FetchHttpClient.layer.pipe(
              Layer.provide(Layer.succeed(FetchHttpClient.Fetch, hostedApp as typeof fetch)),
            ),
          ),
        ),
      ),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(ServerHttp.layerApiBodyLimit),
    ),
  ).pipe(
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const ORIGIN = "https://box.example.ts.net";
const REDIRECT = "http://localhost/callback";
const verifier = "a".repeat(43) + "-verifier-for-tests";
const challenge = "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c";

const at = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1${path}`, {
    ...init,
    headers: { host: "box.example.ts.net", "x-forwarded-proto": "https", ...init?.headers },
  });
const form = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(body).toString(),
});

type Handler = (request: Request) => Effect.Effect<Response>;

const withRoutes = <A, E>(
  use: (
    handler: Handler,
    auth: EnvironmentAuth.EnvironmentAuth["Service"],
    guestSession: string,
  ) => Effect.Effect<A, E>,
  linkState = notLinked,
  hostedApp = hostedAppWithPage,
) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const context = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(Clock.Clock, yield* Clock.Clock),
    );
    let guestSession = "";
    let routerAuth: EnvironmentAuth.EnvironmentAuth["Service"] | undefined;
    const layerRoutes = makeLayerRoutes(
      (auth, guest) => {
        routerAuth = auth;
        guestSession = guest;
      },
      linkState,
      hostedApp,
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (web) =>
        Effect.gen(function* () {
          const handler: Handler = (request) => Effect.promise(() => web.handler(request, context));
          yield* handler(at("/.well-known/oauth-authorization-server"));
          return yield* use(handler, routerAuth!, guestSession);
        }),
      (web) => Effect.promise(() => web.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const json = <A>(response: Response) => Effect.promise(() => response.json() as Promise<A>);

/** `credential` is a browser cookie, `Bearer <token>`, or the headers of a DPoP request. */
const postJson = (path: string, body: unknown, credential?: string | Record<string, string>) =>
  at(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(credential === undefined
        ? {}
        : typeof credential !== "string"
          ? credential
          : credential.startsWith("Bearer ")
            ? { authorization: credential }
            : { cookie: credential }),
    },
    body: encodeJson(body),
  });

const decide = (
  handler: Handler,
  authorization: Record<string, string>,
  decision: Record<string, string>,
  cookie?: string | Record<string, string>,
) =>
  handler(postJson("/oauth/mcp/decision", { authorization, decision }, cookie)).pipe(
    Effect.flatMap((response) =>
      json<{ redirectTo?: string; message?: string; reason?: string }>(response).pipe(
        Effect.map((payload) => ({ status: response.status, ...payload })),
      ),
    ),
  );

const register = (handler: Handler, redirect = REDIRECT) =>
  handler(
    at("/oauth/mcp/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encodeJson({
        client_name: "Claude Code",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );

const registeredClientId = (handler: Handler) =>
  register(handler).pipe(
    Effect.flatMap((response) => json<{ client_id: string }>(response)),
    Effect.map((body) => body.client_id),
  );

const authorizeParams = (clientId: string, redirect = "http://localhost:51234/callback") => ({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirect,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "state-1",
  resource: `${ORIGIN}/mcp`,
});

it.effect("derives discovery metadata from the origin the client reached", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const resource = yield* handler(at("/.well-known/oauth-protected-resource/mcp"));
      expect(yield* json<unknown>(resource)).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [ORIGIN],
      });
      const server = yield* json<unknown>(
        yield* handler(at("/.well-known/oauth-authorization-server")),
      );
      expect(server).toMatchObject({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/oauth/mcp/authorize`,
        token_endpoint: `${ORIGIN}/oauth/mcp/token`,
        registration_endpoint: `${ORIGIN}/oauth/mcp/register`,
        revocation_endpoint: `${ORIGIN}/oauth/mcp/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    }),
  ),
);

it.effect("answers 413 to a body over the API limit", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const body = "x".repeat(ServerHttp.API_MAX_BODY_BYTES + 1);
      for (const [path, contentType] of [
        ["/api/auth/browser-session", "application/json"],
        ["/oauth/token", "application/x-www-form-urlencoded"],
        ["/oauth/mcp/register", "application/json"],
      ]) {
        const init = { method: "POST", headers: { "content-type": contentType! } };
        expect((yield* handler(at(path!, { ...init, body }))).status, path).toBe(413);
        // A chunked body declares no length, so the reader itself has to stop.
        const chunked = new Blob([body]).stream();
        const streamed = at(path!, { ...init, body: chunked, duplex: "half" } as RequestInit);
        expect((yield* handler(streamed)).status, `${path} chunked`).toBe(413);
      }
    }),
  ),
);

it.effect("registers loopback and https clients and never redirects for an unverified client", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      for (const refused of [
        "http://bot.example/callback",
        "https://user:pass@bot.example/callback",
        "https://bot.example/callback#",
        "http://localhost/callback#",
        "javascript:alert(1)",
      ]) {
        const response = yield* register(handler, refused);
        expect(response.status).toBe(400);
        expect(yield* json<unknown>(response)).toMatchObject({ error: "invalid_redirect_uri" });
      }
      // JSON escaping can inflate the signed client_id past what an authorize URL can carry.
      const oversized = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            redirect_uris: Array.from(
              { length: 10 },
              (_, index) => `https://bot.example/${index}/${'"'.repeat(480)}`,
            ),
          }),
        }),
      );
      expect(oversized.status).toBe(400);
      const fiveLongCallbacks = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "A".repeat(100),
            redirect_uris: Array.from(
              { length: 5 },
              (_, index) => `https://a.co/${index}/${"界".repeat(497)}`,
            ),
          }),
        }),
      );
      expect(fiveLongCallbacks.status).toBe(201);

      for (const malformed of [
        { client_name: 42, redirect_uris: [REDIRECT] },
        { redirect_uris: REDIRECT },
      ]) {
        const response = yield* handler(postJson("/oauth/mcp/register", malformed));
        expect(response.status).toBe(400);
        expect(response.headers.get("content-type")).toMatch(/^application\/json/);
        expect(yield* json<{ error: string }>(response)).toMatchObject({
          error: expect.stringMatching(/^invalid_(client_metadata|redirect_uri)$/),
        });
      }

      const registered = yield* register(handler);
      expect(registered.status).toBe(201);
      const { client_id: clientId } = (yield* json<unknown>(registered)) as { client_id: string };

      const forged = yield* handler(
        at(
          `/oauth/mcp/authorize?${new URLSearchParams(authorizeParams(`${clientId.split(".")[0]}.forged`))}`,
        ),
      );
      expect(forged.status).toBe(400);
      expect(forged.headers.get("location")).toBeNull();

      const unregistered = yield* handler(
        at(
          `/oauth/mcp/authorize?${new URLSearchParams(
            authorizeParams(clientId, "http://localhost:51234/elsewhere"),
          )}`,
        ),
      );
      expect(unregistered.status).toBe(400);
      expect(unregistered.headers.get("location")).toBeNull();

      for (const resource of [`${ORIGIN}/mcp#section`, `${ORIGIN}/mcp#`]) {
        const wrongTarget = yield* handler(
          at(
            `/oauth/mcp/authorize?${new URLSearchParams({ ...authorizeParams(clientId), resource })}`,
          ),
        );
        expect(wrongTarget.status).toBe(302);
        const location = new URL(wrongTarget.headers.get("location")!, ORIGIN);
        expect(location.searchParams.get("error"), resource).toBe("invalid_target");
      }

      const query = new URLSearchParams(authorizeParams(clientId)).toString();
      const handoff = yield* handler(at(`/oauth/mcp/authorize?${query}`));
      expect(handoff.status).toBe(302);
      expect(handoff.headers.get("location")).toBe(`/connect-agent?${query}`);
      const details = yield* handler(
        postJson("/oauth/mcp/approval", authorizeParams(clientId)),
      ).pipe(Effect.flatMap(json<Record<string, unknown>>));
      expect(details).toEqual({
        clientName: "Claude Code",
        redirectHost: "localhost:51234",
        environmentHost: "box.example.ts.net",
      });

      const forgedDetails = yield* handler(
        postJson("/oauth/mcp/approval", authorizeParams(`${clientId.split(".")[0]}.forged`)),
      );
      expect(forgedDetails.status).toBe(400);
      expect(yield* json<Record<string, unknown>>(forgedDetails)).not.toHaveProperty("redirectTo");
    }),
  ),
);

it.live("signs in with a pairing code and issues a token only /mcp accepts", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const pairing = yield* auth.issuePairingCredential();
      const params = authorizeParams(clientId);

      const wrongCode = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: "nope",
      });
      expect(wrongCode.status).toBe(400);
      expect(wrongCode.message).toContain("unknown, expired, or already used");

      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: pairing.credential,
      });
      expect(approved.status).toBe(200);
      const callback = new URL(approved.redirectTo!);
      expect(callback.origin).toBe("http://localhost:51234");
      expect(callback.searchParams.get("state")).toBe("state-1");
      expect(callback.searchParams.get("iss")).toBe(ORIGIN);
      const code = callback.searchParams.get("code")!;

      const exchange = (codeVerifier: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: codeVerifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        );
      const tokenResponse = yield* exchange(verifier);
      expect(tokenResponse.status).toBe(200);
      const token = (yield* json<unknown>(tokenResponse)) as {
        access_token: string;
        scope: string;
      };
      expect(token.scope).toBe("orchestration:read orchestration:operate");

      expect((yield* exchange(verifier)).status).toBe(400);

      for (const scheme of ["Bearer", "bearer", "bEaReR"]) {
        const client = yield* auth.authenticateMcpClient(
          HttpServerRequest.fromWeb(
            at("/mcp", { headers: { authorization: `${scheme} ${token.access_token}` } }),
          ),
        );
        expect(client).toMatchObject({ label: "Claude Code", access: "auto" });
      }

      const session = yield* handler(
        at("/api/auth/session", { headers: { authorization: `Bearer ${token.access_token}` } }),
      );
      expect(yield* json<unknown>(session)).toMatchObject({ authenticated: false });
      const ticket = yield* handler(
        at("/api/auth/websocket-ticket", {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}` },
        }),
      );
      expect(ticket.status).toBe(401);

      // Revocation ends only an MCP client's own session; any other token is answered alike and kept.
      const owner = yield* auth.exchangeBootstrapCredentialForAccessToken(
        (yield* auth.issuePairingCredential()).credential,
        undefined,
        { deviceType: "desktop" },
      );
      const bearer = (token: string) =>
        HttpServerRequest.fromWeb(at("/api", { headers: { authorization: `Bearer ${token}` } }));
      for (const other of ["not-a-token", owner.access_token]) {
        expect((yield* handler(at("/oauth/mcp/revoke", form({ token: other })))).status).toBe(200);
      }
      yield* auth.authenticateHttpRequest(bearer(owner.access_token));
      const revoked = yield* handler(at("/oauth/mcp/revoke", form({ token: token.access_token })));
      expect(revoked.status).toBe(200);
      yield* auth.authenticateMcpClient(bearer(token.access_token)).pipe(Effect.flip);
    }),
  ),
);

it.live("signs in a hosted agent with an https callback that asked for a client secret", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const callbackUrl = "https://bot.example/oauth/callback";
      const registered = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Hosted bot",
            redirect_uris: [callbackUrl],
            token_endpoint_auth_method: "client_secret_post",
          }),
        }),
      );
      expect(registered.status).toBe(201);
      const client = (yield* json<unknown>(registered)) as {
        client_id: string;
        token_endpoint_auth_method: string;
      };
      expect(client.token_endpoint_auth_method).toBe("none");

      const params = authorizeParams(client.client_id, callbackUrl);
      const details = yield* handler(postJson("/oauth/mcp/approval", params)).pipe(
        Effect.flatMap(json<Record<string, unknown>>),
      );
      expect(details).toMatchObject({ clientName: "Hosted bot", redirectHost: "bot.example" });

      const pairing = yield* auth.issuePairingCredential();
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const callback = new URL(approved.redirectTo!);
      expect(`${callback.origin}${callback.pathname}`).toBe(callbackUrl);

      const tokenResponse = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code: callback.searchParams.get("code")!,
            redirect_uri: callbackUrl,
            client_id: client.client_id,
            client_secret: "unused",
            code_verifier: verifier,
          }),
        ),
      );
      expect(tokenResponse.status).toBe(200);
      const token = (yield* json<unknown>(tokenResponse)) as { access_token: string };
      const signedIn = yield* auth.authenticateMcpClient(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${token.access_token}` } }),
        ),
      );
      expect(signedIn).toMatchObject({ label: "Hosted bot", access: "approval-required" });
    }),
  ),
);

it.live("signs in Gemini, which registers six user-bound redirect URIs for one client", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const redirectUris = Array.from(
        { length: 6 },
        (_, index) =>
          `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-test${index}`,
      );
      const registered = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Google",
            redirect_uris: redirectUris,
            token_endpoint_auth_method: "client_secret_basic",
          }),
        }),
      );
      const client = (yield* json<unknown>(registered)) as { client_id: string };
      expect(client).toMatchObject({ redirect_uris: redirectUris });
      expect(registered.status).toBe(201);

      const callbackUrl = redirectUris[5]!;
      const params = authorizeParams(client.client_id, callbackUrl);
      const pairing = yield* auth.issuePairingCredential();
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const callback = new URL(approved.redirectTo!);
      expect(`${callback.origin}${callback.pathname}`).toBe(callbackUrl);
    }),
  ),
);

it.live("issues no session for a sign-in approved before all other sessions were revoked", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: (yield* auth.issuePairingCredential()).credential,
      });
      const code = new URL(approved.redirectTo!).searchParams.get("code")!;
      const owner = yield* auth.issueSession();
      yield* auth.revokeOtherClientSessions(owner.sessionId);

      const response = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      );
      expect(response.status).toBe(400);
      expect(yield* json<unknown>(response)).toEqual({
        error: "invalid_grant",
        error_description: "The authorization code is invalid or expired.",
      });
      expect((yield* auth.listSessions()).map((session) => session.sessionId)).toEqual([
        owner.sessionId,
      ]);
    }),
  ),
);

it.live("rejects a wrong PKCE verifier and spends the code", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const pairing = yield* auth.issuePairingCredential();
      const params = authorizeParams(clientId);
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const code = new URL(approved.redirectTo!).searchParams.get("code")!;
      const exchange = (codeVerifier: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: codeVerifier,
            }),
          ),
        );
      const wrong = yield* exchange("b".repeat(64));
      expect(wrong.status).toBe(400);
      expect(yield* json<unknown>(wrong)).toMatchObject({ error: "invalid_grant" });
      expect((yield* exchange(verifier)).status).toBe(400);
    }),
  ),
);

it.live(
  "denies and refuses codes bound to another client's key or without the scopes it grants",
  () =>
    withRoutes((handler, auth) =>
      Effect.gen(function* () {
        const clientId = yield* registeredClientId(handler);
        const params = authorizeParams(clientId);

        const denied = yield* decide(handler, params, { _tag: "deny" });
        const deniedUrl = new URL(denied.redirectTo!);
        expect(deniedUrl.searchParams.get("error")).toBe("access_denied");
        expect(deniedUrl.searchParams.get("state")).toBe("state-1");

        const approveWith = (code: string) =>
          decide(handler, params, { _tag: "pairing-code", access: "auto", code });

        const bound = yield* auth.createPairingLink({
          proofKeyThumbprint: "device-key-thumbprint",
        });
        expect((yield* approveWith(bound.credential)).status).toBe(400);
        const stillValid = yield* auth
          .exchangeBootstrapCredentialForAccessToken(
            bound.credential,
            undefined,
            { deviceType: "mobile" },
            { proofKeyThumbprint: "device-key-thumbprint" },
          )
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        expect(stillValid).toBe(true);

        const readOnly = yield* auth.issuePairingCredential({ scopes: ["orchestration:read"] });
        const readOnlyResponse = yield* approveWith(readOnly.credential);
        expect(readOnlyResponse.status).toBe(400);
        expect(readOnlyResponse.message).toContain("cannot grant this access");
        const operator = yield* auth.issuePairingCredential({
          scopes: ["orchestration:read", "orchestration:operate"],
        });
        const operatorFull = yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "full-access",
          code: operator.credential,
        });
        expect(operatorFull.status).toBe(400);

        const readOnlyApproval = yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "read-only",
          code: readOnly.credential,
        });
        expect(readOnlyApproval.status).toBe(200);
        const readOnlyToken = yield* handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code: new URL(readOnlyApproval.redirectTo!).searchParams.get("code")!,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: verifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        ).pipe(Effect.flatMap(json<{ access_token: string; scope: string }>));
        expect(readOnlyToken.scope).toBe("orchestration:read");
        const readOnlyClient = yield* auth.authenticateMcpClient(
          HttpServerRequest.fromWeb(
            at("/mcp", { headers: { authorization: `Bearer ${readOnlyToken.access_token}` } }),
          ),
        );
        expect(readOnlyClient.access).toBe("read-only");
      }),
    ),
);

it.live("a code minted with an access level's scopes approves that access", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const params = authorizeParams(yield* registeredClientId(handler));
      for (const access of AuthMcpClientAccess.literals) {
        const code = yield* auth.issuePairingCredential({ scopes: [...mcpClientScopes(access)] });
        const approval = yield* decide(handler, params, {
          _tag: "pairing-code",
          access,
          code: code.credential,
        });
        expect(approval.status, access).toBe(200);
      }
    }),
  ),
);

it.live("an app approval code approves only an app sign-in, at its own level", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const issued = yield* auth.issuePairingCredential({ access: "approval-required" });
      expect(issued.access).toBe("approval-required");
      const code = issued.credential;
      expect(code).toMatch(/^SUPERVISED-[2-9A-HJ-NP-Z]{12}$/);

      // Signing in a browser, a token exchange and linking all refuse it and leave it unspent.
      const browser = yield* handler(
        at("/api/auth/browser-session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({ credential: code }),
        }),
      );
      expect(browser.status).toBe(401);
      const exchanged = yield* auth
        .exchangeBootstrapCredentialForAccessToken(code, undefined, { deviceType: "bot" })
        .pipe(Effect.flip);
      expect(exchanged._tag).toBe("ServerAuthInvalidCredentialError");
      const peer = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Studio",
            software_id: MCP_PEER_LINK_SOFTWARE_ID,
            redirect_uris: [REDIRECT],
          }),
        }),
      ).pipe(Effect.flatMap(json<{ client_id: string }>));
      const linked = yield* decide(handler, authorizeParams(peer.client_id), {
        _tag: "pairing-code",
        access: "approval-required",
        code,
      });
      expect(linked.status).toBe(400);

      // Supervised and Auto share scopes, so only the code's own level may spend it.
      const otherLevel = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code,
      });
      expect(otherLevel.status).toBe(400);

      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: code.toLowerCase(),
      });
      expect(approved.status).toBe(200);
      const token = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code: new URL(approved.redirectTo!).searchParams.get("code")!,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      ).pipe(Effect.flatMap(json<{ access_token: string }>));
      const signedIn = yield* auth.authenticateMcpClient(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${token.access_token}` } }),
        ),
      );
      expect(signedIn.access).toBe("approval-required");
      expect(
        (yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "approval-required",
          code,
        })).status,
      ).toBe(400);
    }),
  ),
);

/** The real credential a Squire's home thread holds for `/mcp`. */
const squireCredential = McpSessionRegistry.__testing.make().pipe(
  Effect.flatMap((registry) =>
    registry.issue({
      threadId: ThreadId.make("thread-squire"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      squire: { squireId: SquireId.make("squire:lead"), role: "lead" },
    }),
  ),
  Effect.map(({ config }) => config.authorizationHeader),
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
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const linkedOn = (tunnelHostname: string): EnvironmentCloudLinkStateResult => ({
  ...notLinked,
  linked: true,
  cloudUserId: "user_1",
  tunnelHostname,
});

const registerClient = (handler: Handler, metadata: Record<string, unknown>) =>
  handler(
    at("/oauth/mcp/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encodeJson({
        client_name: "Agent",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        ...metadata,
      }),
    }),
  ).pipe(Effect.flatMap(json<{ client_id: string; client_name: string }>));

interface ApprovalDetails {
  readonly clientName: string;
  readonly csrfToken?: string;
  readonly oneClickAccess?: ReadonlyArray<string>;
  readonly hostedApprovalUrl?: string;
}
const approvalDetails = (
  handler: Handler,
  params: Record<string, string>,
  credential?: string | Record<string, string>,
) =>
  handler(postJson("/oauth/mcp/approval", params, credential)).pipe(
    Effect.flatMap(json<ApprovalDetails>),
  );

/** Always opens this environment's own page; returns the hosted page that page may link to. */
const offeredHostedPage = (options: {
  readonly tunnelHostname?: string;
  readonly host?: string;
  readonly peerLink?: boolean;
  readonly hostedApp?: HostedApp;
}) =>
  withRoutes(
    (handler) =>
      Effect.gen(function* () {
        const { client_id } = yield* registerClient(
          handler,
          options.peerLink ? { software_id: MCP_PEER_LINK_SOFTWARE_ID } : {},
        );
        const host = options.host ?? "box.example.ts.net";
        const params = { ...authorizeParams(client_id), resource: `https://${host}/mcp` };
        const query = new URLSearchParams(params);
        const authorize = yield* handler(
          at(`/oauth/mcp/authorize?${query}`, { headers: { host } }),
        );
        expect(authorize.headers.get("location")).toBe(`/connect-agent?${query}`);
        const { hostedApprovalUrl } = yield* handler(
          at("/oauth/mcp/approval", {
            method: "POST",
            headers: { host, "content-type": "application/json" },
            body: encodeJson(params),
          }),
        ).pipe(Effect.flatMap(json<ApprovalDetails>));
        return { hostedApprovalUrl, params };
      }),
    linkedOn(options.tunnelHostname ?? "box.example.ts.net"),
    options.hostedApp,
  );

it.live("offers the hosted page for a sign-in on the linked address, a gateway one included", () =>
  Effect.gen(function* () {
    for (const host of ["box.example.ts.net", "env-1.connect.example.net"]) {
      const { hostedApprovalUrl, params } = yield* offeredHostedPage({
        host,
        tunnelHostname: host,
      });
      const hosted = new URL(hostedApprovalUrl!);
      expect(`${hosted.origin}${hosted.pathname}`).toBe(
        "https://lecturn.cloudgatherer.net/approve-agent",
      );
      expect(Object.fromEntries(hosted.searchParams)).toEqual({
        ...params,
        environment: expect.any(String),
      });
    }
    const elsewhere = yield* offeredHostedPage({ tunnelHostname: "other.example.ts.net" });
    expect(elsewhere.hostedApprovalUrl).toBeUndefined();
    expect((yield* offeredHostedPage({ peerLink: true })).hostedApprovalUrl).toBeUndefined();
  }),
);

const markerAnswer = (body: unknown, status = 200) => Response.json(body, { status });
/** Every way the hosted app can fail to say that its approval page is on. */
const hostedAppsSwitchedOff: Record<string, HostedApp> = {
  offline: () => Promise.reject(new Error("offline")),
  "app shell HTML": () =>
    Promise.resolve(new Response("<!doctype html>", { headers: { "content-type": "text/html" } })),
  "not found": () => Promise.resolve(new Response("Not found", { status: 404 })),
  "marker with 404": () => Promise.resolve(markerAnswer({ approvalPath: "/approve-agent" }, 404)),
  "another success status": () =>
    Promise.resolve(markerAnswer({ approvalPath: "/approve-agent" }, 203)),
  "another origin": () =>
    Promise.resolve(markerAnswer({ approvalPath: "https://evil.example/approve" })),
  "another path": () => Promise.resolve(markerAnswer({ approvalPath: "/other" })),
  "unexpected JSON": () => Promise.resolve(markerAnswer({})),
};

it.live("offers no hosted page until the hosted app answers with its marker", () =>
  Effect.gen(function* () {
    for (const [name, hostedApp] of Object.entries(hostedAppsSwitchedOff)) {
      expect((yield* offeredHostedPage({ hostedApp })).hostedApprovalUrl, name).toBeUndefined();
    }
  }),
);

/** A browser cookie session of this environment, as its own approval page uses. */
const ownerCookie = (handler: Handler, auth: EnvironmentAuth.EnvironmentAuth["Service"]) =>
  Effect.gen(function* () {
    const pairing = yield* auth.issuePairingCredential({ scopes: [...AuthStandardClientScopes] });
    const response = yield* handler(
      postJson("/api/auth/browser-session", { credential: pairing.credential }),
    );
    return response.headers.getSetCookie()[0]!.split(";", 1)[0]!;
  });

it.effect(
  "without the marker a Connect session approves nothing; a code and a cookie still do",
  () =>
    Effect.gen(function* () {
      const off: Record<string, HostedApp> = {
        ...hostedAppsSwitchedOff,
        "no answer": () => new Promise<Response>(() => {}),
      };
      for (const [name, switchedOff] of Object.entries(off)) {
        let hostedApp = hostedAppWithPage;
        let asked = 0;
        yield* withRoutes(
          (handler, auth) =>
            Effect.gen(function* () {
              const params = authorizeParams(yield* registeredClientId(handler));
              const connect = `Bearer ${(yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] })).token}`;
              // Correct for this request and session, whatever page or script sends it later.
              const { csrfToken } = yield* approvalDetails(handler, params, connect);
              expect(csrfToken, name).toEqual(expect.any(String));
              const approve = (access: string, token: string, credential: string) =>
                decide(
                  handler,
                  params,
                  { _tag: "browser-session", access, csrfToken: token },
                  credential,
                );
              expect((yield* approve("read-only", csrfToken!, connect)).status, name).toBe(200);

              hostedApp = switchedOff;
              yield* TestClock.adjust("2 minutes");
              for (const access of AuthMcpClientAccess.literals) {
                const refused = yield* Effect.raceFirst(
                  approve(access, csrfToken!, connect),
                  Effect.forever(TestClock.adjust("1 second")),
                );
                expect(refused, `${name} ${access}`).toMatchObject({
                  status: 400,
                  reason: "approval-needs-code",
                });
                expect(refused.redirectTo, `${name} ${access}`).toBeUndefined();
              }
              const details = yield* approvalDetails(handler, params, connect);
              expect(details.hostedApprovalUrl, name).toBeUndefined();
              expect(details.csrfToken, name).toBeUndefined();
              expect(details.oneClickAccess, name).toBeUndefined();

              // This environment's own page never asks the hosted app before it approves.
              const cookie = yield* ownerCookie(handler, auth);
              yield* TestClock.adjust("2 minutes");
              const askedBefore = asked;
              const own = yield* Effect.raceFirst(
                approvalDetails(handler, params, cookie),
                Effect.forever(TestClock.adjust("1 second")),
              );
              expect(own.oneClickAccess, name).toEqual([...AuthMcpClientAccess.literals]);
              const askedByPage = asked;
              expect(askedByPage, name).toBeLessThanOrEqual(askedBefore + 1);
              yield* TestClock.adjust("2 minutes");
              for (const access of AuthMcpClientAccess.literals) {
                expect(
                  (yield* approve(access, own.csrfToken!, cookie)).status,
                  `${name} ${access}`,
                ).toBe(200);
                const withCode = yield* decide(handler, params, {
                  _tag: "pairing-code",
                  access,
                  code: (yield* auth.issuePairingCredential()).credential,
                });
                expect(withCode.status, `${name} ${access}`).toBe(200);
              }
              expect(asked, name).toBe(askedByPage);

              // The cookie's token counts as this page's session only when it arrives as the cookie.
              const asBearer = yield* Effect.raceFirst(
                approve(
                  "read-only",
                  own.csrfToken!,
                  `Bearer ${cookie.slice(cookie.indexOf("=") + 1)}`,
                ),
                Effect.forever(TestClock.adjust("1 second")),
              );
              expect(asBearer, name).toMatchObject({ status: 400, reason: "approval-needs-code" });
            }),
          linkedOn("box.example.ts.net"),
          (url, init) => {
            asked += 1;
            return hostedApp(url, init);
          },
        );
      }
    }),
);

it.effect("gives up on a hosted app that never answers", () =>
  Effect.gen(function* () {
    let asked = 0;
    const offered = offeredHostedPage({
      hostedApp: () => {
        asked += 1;
        return new Promise<Response>(() => {});
      },
    });
    const { hostedApprovalUrl } = yield* Effect.raceFirst(
      offered,
      Effect.forever(TestClock.adjust("1 second")),
    );
    expect(hostedApprovalUrl).toBeUndefined();
    expect(asked).toBe(1);
  }),
);

it.effect(
  "asks only the configured hosted app, briefly caches yes and no, follows no redirect",
  () =>
    Effect.gen(function* () {
      let hasPage = true;
      const calls: Array<{ readonly url: string; readonly redirect: string | undefined }> = [];
      yield* withRoutes(
        (handler) =>
          Effect.gen(function* () {
            const params = authorizeParams(yield* registeredClientId(handler));
            const offered = Effect.suspend(() =>
              handler(
                at("/oauth/mcp/approval", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    origin: "https://evil.example",
                    referer: "https://evil.example/",
                  },
                  body: encodeJson({ ...params, hostedApprovalUrl: "https://evil.example" }),
                }),
              ),
            ).pipe(
              Effect.flatMap(json<ApprovalDetails>),
              Effect.map((details) => details.hostedApprovalUrl),
            );
            for (const expected of [true, false, true]) {
              hasPage = expected;
              for (let attempt = 0; attempt < 3; attempt++) {
                const url = yield* offered;
                if (expected) {
                  expect(url).toMatch(/^https:\/\/lecturn\.cloudgatherer\.net\/approve-agent\?/);
                } else {
                  expect(url).toBeUndefined();
                }
              }
              yield* TestClock.adjust("5 minutes");
            }
          }),
        linkedOn("box.example.ts.net"),
        (url, init) => {
          calls.push({ url: String(url), redirect: init?.redirect });
          return Promise.resolve(
            hasPage
              ? Response.json({ approvalPath: "/approve-agent" })
              : // What a manual-redirect fetch returns for a redirect.
                new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
          );
        },
      );
      const marker = { url: HOSTED_MARKER, redirect: "manual" };
      expect(calls).toEqual([marker, marker, marker]);
    }),
);

it.live("a Connect session grants full access only to an app on the same machine", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const callback = "https://bot.example/oauth/callback";
      const { client_id } = yield* registerClient(handler, { redirect_uris: [callback] });
      const params = authorizeParams(client_id, callback);
      const connect = `Bearer ${(yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] })).token}`;
      const details = yield* approvalDetails(handler, params, connect);
      expect(details.oneClickAccess).toEqual([
        "read-only",
        "approval-required",
        "auto-accept-edits",
        "auto",
      ]);
      const approve = (access: string) =>
        decide(
          handler,
          params,
          { _tag: "browser-session", access, csrfToken: details.csrfToken! },
          connect,
        );
      const refused = yield* approve("full-access");
      expect(refused).toMatchObject({ status: 400, reason: "full-access-needs-code" });
      expect(refused.redirectTo).toBeUndefined();
      for (const access of ["read-only", "auto"]) {
        const approved = yield* approve(access);
        expect(approved.status, access).toBe(200);
        expect(approved.redirectTo, access).toMatch(/^https:\/\/bot\.example\/oauth\/callback\?/);
      }

      const withCode = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "full-access",
        code: (yield* auth.issuePairingCredential()).credential,
      });
      expect(new URL(withCode.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));
    }),
  ),
);

it.live("a Connect session cannot approve another environment's link", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const app = authorizeParams((yield* registerClient(handler, {})).client_id);
      const link = authorizeParams(
        (yield* registerClient(handler, { software_id: MCP_PEER_LINK_SOFTWARE_ID })).client_id,
      );
      const key = makeDpopKey();
      const pairing = yield* auth.issuePairingCredential({ scopes: [...AuthStandardClientScopes] });
      const { access_token: token } = yield* auth.exchangeBootstrapCredentialForAccessToken(
        pairing.credential,
        undefined,
        { deviceType: "desktop" },
        { proofKeyThumbprint: key.thumbprint },
      );
      const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
      const connect = (path: string) => ({
        authorization: `DPoP ${token}`,
        dpop: key.sign({ method: "POST", url: `${ORIGIN}${path}`, token, iat }),
      });
      const details = yield* approvalDetails(handler, link, connect("/oauth/mcp/approval"));
      expect(details.csrfToken).toBeUndefined();
      expect(details.oneClickAccess).toBeUndefined();
      const { csrfToken } = yield* approvalDetails(handler, app, connect("/oauth/mcp/approval"));
      const forged = yield* decide(
        handler,
        link,
        { _tag: "browser-session", access: "read-only", csrfToken: csrfToken! },
        connect("/oauth/mcp/decision"),
      );
      expect(forged.status).toBe(400);
      expect(forged.redirectTo).toBeUndefined();
    }),
  ),
);

it.effect("refuses an expired pairing code and an expired or reused authorization code", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const params = authorizeParams(yield* registeredClientId(handler));
      const approve = (code: string) =>
        decide(handler, params, { _tag: "pairing-code", access: "auto", code });
      const exchange = (redirectTo: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code: new URL(redirectTo).searchParams.get("code")!,
              redirect_uri: params.redirect_uri,
              client_id: params.client_id,
              code_verifier: verifier,
            }),
          ),
        ).pipe(Effect.map((response) => response.status));

      const { credential } = yield* auth.issuePairingCredential();
      const approved = yield* approve(credential);
      expect(yield* exchange(approved.redirectTo!)).toBe(200);
      expect(yield* exchange(approved.redirectTo!)).toBe(400);
      expect((yield* approve(credential)).message).toContain("already used");

      const late = yield* approve((yield* auth.issuePairingCredential()).credential);
      yield* TestClock.adjust("61 seconds");
      expect(yield* exchange(late.redirectTo!)).toBe(400);

      const stale = yield* auth.issuePairingCredential();
      yield* TestClock.adjust("1 day");
      const expired = yield* approve(stale.credential);
      expect(expired.status).toBe(400);
      expect(expired.message).toContain("expired");
    }),
  ),
);

it.live("drops control and bidi characters from the name an app gives itself", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const named = yield* registerClient(handler, {
        client_name: " Claude\n\u202e Code\u2066\u0007 \u2028",
      });
      expect(named.client_name).toBe("Claude Code");
      const details = yield* approvalDetails(handler, authorizeParams(named.client_id));
      expect(details.clientName).toBe("Claude Code");
      const blank = yield* registerClient(handler, { client_name: "\u202e\u0000" });
      expect(blank.client_name).toBe("MCP client");
    }),
  ),
);

it.live("no app, embed, guest or Squire credential can approve an agent sign-in", () =>
  withRoutes((handler, auth, guest) =>
    Effect.gen(function* () {
      const params = authorizeParams(yield* registeredClientId(handler));
      const appId = AppId.make("dev.rocketwright.app");
      const owner = yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] });
      const { csrfToken } = yield* approvalDetails(handler, params, `Bearer ${owner.token}`);
      expect(csrfToken).toEqual(expect.any(String));
      const session = (subject: string) =>
        auth
          .issueSession({ subject, scopes: [...AuthStandardClientScopes] })
          .pipe(Effect.map(({ token }) => `Bearer ${token}`));
      const squire = yield* squireCredential;
      const credentials: Record<string, string | Record<string, string>> = {
        app: yield* session(formatAppSubject(appId)),
        embed: yield* session(formatEmbedSubject(appId, ProjectId.make("project-1"))),
        "guest cookie": `${guestSessionCookieName(GUEST_SHARE)}=${guest}`,
        "guest bearer": `Bearer ${guest}`,
        squire,
      };
      for (const [name, credential] of Object.entries(credentials)) {
        const details = yield* approvalDetails(handler, params, credential);
        expect(details.csrfToken, name).toBeUndefined();
        expect(details.oneClickAccess, name).toBeUndefined();
        const refused = yield* decide(
          handler,
          params,
          { _tag: "browser-session", access: "read-only", csrfToken: csrfToken! },
          credential,
        );
        expect(refused.status, name).toBe(400);
        expect(refused.redirectTo, name).toBeUndefined();
      }
    }),
  ),
);

it.live("one-click approves only access the browser session holds the scopes for", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const browserCookie = (scopes: NonNullable<AuthCreatePairingCredentialInput["scopes"]>) =>
        Effect.gen(function* () {
          const pairing = yield* auth.issuePairingCredential({ scopes });
          const response = yield* handler(
            at("/api/auth/browser-session", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: encodeJson({ credential: pairing.credential }),
            }),
          );
          return response.headers.getSetCookie()[0]!.split(";", 1)[0]!;
        });
      const details = (cookie: string) =>
        handler(postJson("/oauth/mcp/approval", params, cookie)).pipe(
          Effect.flatMap(json<{ csrfToken?: string; oneClickAccess?: ReadonlyArray<string> }>),
        );

      const admin = yield* browserCookie([...AuthStandardClientScopes]);
      const adminDetails = yield* details(admin);
      expect(adminDetails.csrfToken).toEqual(expect.any(String));
      expect(adminDetails.oneClickAccess).toEqual([
        "read-only",
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ]);
      const oneClick = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: adminDetails.csrfToken! },
        admin,
      );
      expect(new URL(oneClick.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      const accessOnly = yield* browserCookie(["access:read", "access:write"]);
      expect((yield* details(accessOnly)).csrfToken).toBeUndefined();
      const forged = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: "forged" },
        accessOnly,
      );
      expect(forged.status).toBe(400);
      expect(forged.message).toContain("Enter a pairing code instead");

      const reader = yield* browserCookie(["access:write", "orchestration:read"]);
      const readerDetails = yield* details(reader);
      expect(readerDetails.csrfToken).toEqual(expect.any(String));
      expect(readerDetails.oneClickAccess).toEqual(["read-only"]);
      const tooBroad = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: readerDetails.csrfToken! },
        reader,
      );
      expect(tooBroad.status).toBe(400);
      const readOnly = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "read-only", csrfToken: readerDetails.csrfToken! },
        reader,
      );
      expect(new URL(readOnly.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      // The hosted app approves with the owner's Lecturn Connect session, which sends no cookie.
      const connect = `Bearer ${(yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] })).token}`;
      const connectDetails = yield* details(connect);
      expect(connectDetails.oneClickAccess).toContain("full-access");
      const viaConnect = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: connectDetails.csrfToken! },
        connect,
      );
      expect(new URL(viaConnect.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      // The hosted app may load and decide with two credentials minted for the same browser key.
      const key = makeDpopKey();
      const dpopSession = (thumbprint: string) =>
        auth.issuePairingCredential({ scopes: [...AuthStandardClientScopes] }).pipe(
          Effect.flatMap((pairing) =>
            auth.exchangeBootstrapCredentialForAccessToken(
              pairing.credential,
              undefined,
              { deviceType: "desktop" },
              { proofKeyThumbprint: thumbprint },
            ),
          ),
          Effect.map((exchanged) => exchanged.access_token),
        );
      const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
      const dpopHeaders = (signer: typeof key, token: string, path: string) => ({
        authorization: `DPoP ${token}`,
        dpop: signer.sign({ method: "POST", url: `${ORIGIN}${path}`, token, iat }),
      });
      const loadedWith = yield* dpopSession(key.thumbprint);
      const loaded = yield* handler(
        postJson(
          "/oauth/mcp/approval",
          params,
          dpopHeaders(key, loadedWith, "/oauth/mcp/approval"),
        ),
      ).pipe(Effect.flatMap(json<{ csrfToken?: string }>));
      const renewed = yield* dpopSession(key.thumbprint);
      const sameKey = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: loaded.csrfToken! },
        dpopHeaders(key, renewed, "/oauth/mcp/decision"),
      );
      expect(new URL(sameKey.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));
      const otherKey = makeDpopKey();
      const elsewhere = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: loaded.csrfToken! },
        dpopHeaders(otherKey, yield* dpopSession(otherKey.thumbprint), "/oauth/mcp/decision"),
      );
      expect(elsewhere.status).toBe(400);
    }),
  ),
);

it("needs a code for any link, and for full access that leaves this machine", () => {
  const reasons = (redirectUri: string, peerLink: boolean) =>
    AuthMcpClientAccess.literals.map((access) =>
      McpOAuth.codeOnlyReason(
        {
          client: { clientId: "client", name: "Agent", redirectUris: [redirectUri], peerLink },
          redirectUri,
          codeChallenge: challenge,
          state: undefined,
          resource: `${ORIGIN}/mcp`,
          issuer: ORIGIN,
        },
        access,
      ),
    );
  const anyLevel = AuthMcpClientAccess.literals.map(() => "link-needs-code");
  expect(reasons("http://localhost:1/callback", true)).toEqual(anyLevel);
  expect(reasons("https://bot.example/callback", true)).toEqual(anyLevel);
  for (const local of ["http://localhost:1/cb", "http://127.0.0.1:1/cb", "http://[::1]:1/cb"]) {
    expect(reasons(local, false), local).toEqual(anyLevel.map(() => undefined));
  }
  expect(reasons("https://bot.example/callback", false)).toEqual(
    AuthMcpClientAccess.literals.map((access) =>
      access === "full-access" ? "full-access-needs-code" : undefined,
    ),
  );
});

it("matches loopback redirects on everything but the port, and https redirects exactly", () => {
  const matches = McpOAuth.redirectMatches;
  expect(matches("http://localhost/callback", "http://localhost:9/callback")).toBe(true);
  expect(matches("http://127.0.0.1:1/callback", "http://127.0.0.1:2/callback")).toBe(true);
  expect(matches("http://localhost/callback", "http://127.0.0.1/callback")).toBe(false);
  expect(matches("http://localhost/callback", "https://localhost/callback")).toBe(false);
  expect(matches("https://bot.example/cb", "https://bot.example/cb")).toBe(true);
  expect(matches("https://bot.example/cb", "https://bot.example:8443/cb")).toBe(false);
  expect(matches("https://bot.example/cb", "https://bot.example/cb?x=1")).toBe(false);
  expect(matches("https://bot.example/cb", "https://evil.example/cb")).toBe(false);
});
