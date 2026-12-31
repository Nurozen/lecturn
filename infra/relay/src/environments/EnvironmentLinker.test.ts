import { EnvironmentRelinks } from "./EnvironmentRelinks.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import type {
  RelayEnvironmentLinkProofPayload,
  RelayEnvironmentLinkRequest,
} from "@lecturn/contracts/relay";
import { RELAY_LINK_PROOF_TYP, signRelayJwt } from "@lecturn/shared/relayJwt";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { TeamRuntime } from "../teams/TeamRuntime.ts";

import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as EnvironmentCredentials from "./EnvironmentCredentials.ts";
import * as EnvironmentLinks from "./EnvironmentLinks.ts";
import * as ManagedAccess from "../billing/ManagedAccess.ts";
import * as RelayConfiguration from "../Config.ts";
import * as EnvironmentLinker from "./EnvironmentLinker.ts";
import * as ManagedEndpointProvider from "./ManagedEndpointProvider.ts";

const succeedUndefined = Effect.undefined;

const relayKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const environmentKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const config = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: "https://relay.example.test",
  apns: {
    environment: "sandbox",
    teamId: "team-id",
    keyId: "key-id",
    privateKey: Redacted.make("private-key"),
    bundleId: "com.cloudgatherer.lecturn.dev",
  },
  apnsDeliveryJobSigningSecret: Redacted.make("job-secret"),
  clerkSecretKey: Redacted.make("clerk-secret"),
  clerkPublishableKey: "pk_test_test",
  clerkJwtAudience: "lecturn-relay",
  cloudMintPrivateKey: Redacted.make(relayKeyPair.privateKey),
  cloudMintPublicKey: relayKeyPair.publicKey,
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
});
const isEnvironmentLinkProofInvalid = Schema.is(EnvironmentLinker.EnvironmentLinkProofInvalid);
const decodeJsonText = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

function signTestJwt(payload: object, typ: string, privateKey: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ })).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${encodedPayload}`;
  return `${signingInput}.${NodeCrypto.sign(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

const makeRequest = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const expiresAt = DateTime.add(now, { minutes: 5 });
  const relayTokens = yield* RelayTokens.RelayTokens;
  const challenge = yield* relayTokens.issueLinkChallenge({
    userId: "user_123",
    request: {
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      managedTunnelsEnabled: true,
    },
    jti: "challenge-jti",
    issuedAtEpochSeconds: Math.floor(now.epochMilliseconds / 1_000),
    expiresAtEpochSeconds: Math.floor(expiresAt.epochMilliseconds / 1_000),
  });
  const payload = {
    iss: "lecturn-env:env-link-test",
    aud: "https://relay.example.test",
    sub: "env-link-test",
    jti: "link-proof-jti",
    iat: Math.floor(now.epochMilliseconds / 1_000),
    exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
    challenge,
    environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
    descriptor: {
      environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
      label: "Link Test Environment",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      capabilities: { repositoryIdentity: true },
    },
    environmentPublicKey: environmentKeyPair.publicKey.trim(),
    endpoint: {
      httpBaseUrl: "https://env.example.test/",
      wsBaseUrl: "wss://env.example.test/",
      providerKind: "manual",
    },
    origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
    scopes: ["agent_activity_notifications", "managed_tunnels"],
  } satisfies RelayEnvironmentLinkProofPayload;
  return {
    request: {
      proof: yield* signRelayJwt({
        payload,
        typ: RELAY_LINK_PROOF_TYP,
        privateKey: environmentKeyPair.privateKey,
      }),
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      managedTunnelsEnabled: false,
    } satisfies RelayEnvironmentLinkRequest,
    payload,
  };
});

function layerTest(input?: {
  readonly access?: ManagedAccess.ManagedAccess["Service"];
  readonly teams?: TeamRuntime["Service"];
  readonly upsert?: EnvironmentLinks.EnvironmentLinks["Service"]["upsert"];
  readonly displace?: EnvironmentRelinks["Service"]["displace"];
  readonly getForUser?: EnvironmentLinks.EnvironmentLinks["Service"]["getForUser"];
  readonly prepareDeprovision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["prepareDeprovision"];
  readonly consume?: DpopProofs.DpopProofReplay["Service"]["consume"];
  readonly deprovision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["deprovision"];
}) {
  return EnvironmentLinker.layer.pipe(
    Layer.provideMerge(RelayTokens.layer.pipe(Layer.provide(CloudMintSigner.layer))),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(EnvironmentRelinks, {
          withLinkLock: (_id, effect) => effect,
          displace: input?.displace ?? (() => Effect.void),
          drain: () => Effect.void,
        }),
        input?.teams ? Layer.succeed(TeamRuntime, input.teams) : Layer.empty,
        Layer.succeed(ManagedAccess.ManagedAccess, input?.access ?? ManagedAccess.disabled),
        RelayConfiguration.layer(config),
        Layer.succeed(DpopProofs.DpopProofReplay, {
          verifyAndConsume: () => Effect.die("unexpected DPoP proof verification"),
          consume: input?.consume ?? (() => Effect.succeed(true)),
          pruneExpired: Effect.void,
        }),
        Layer.succeed(EnvironmentLinks.EnvironmentLinks, {
          upsert: input?.upsert ?? (() => Effect.void),
          listUsersForEnvironment: () => Effect.succeed([]),
          listDeliveryUsersForEnvironment: () => Effect.succeed([]),
          listForUser: () => Effect.succeed([]),
          getForUser: input?.getForUser ?? (() => Effect.succeed(null)),
          findActiveManagedForEnvironment: () => Effect.succeed([]),
          updateLiveActivityPreference: () =>
            Effect.die("unexpected Live Activity preference update"),
          setHoldWebhooksWhileOffline: () => Effect.void,
          revokeForUser: () => Effect.succeed(false),
        }),
        Layer.succeed(EnvironmentCredentials.EnvironmentCredentials, {
          create: () => Effect.succeed("lecturnenv_credential_secret"),
          authenticate: () => Effect.succeedNone,
          revokeForEnvironmentPublicKey: () => Effect.succeed(false),
        }),
        Layer.succeed(ManagedEndpointProvider.ManagedEndpointProvider, {
          reconcileOrigin: () => Effect.succeed("ready"),
          prepareDeprovision: input?.prepareDeprovision ?? (() => Effect.succeed(null)),
          deprovision: input?.deprovision ?? (() => Effect.succeed(true)),
          release: () => Effect.succeed(true),
          syncOrigin: () => Effect.succeed(false),
          provision: () =>
            Effect.succeed({
              endpoint: {
                httpBaseUrl: "https://managed.example.test/",
                wsBaseUrl: "wss://managed.example.test/ws",
                providerKind: "cloudflare_tunnel",
              },
              runtime: { providerKind: "cloudflare_tunnel", connectorToken: "connector-token" },
            }),
        }),
      ),
    ),
    Layer.provideMerge(EffectNodeCrypto.layerSignature),
  );
}

describe("EnvironmentLinker", () => {
  it.effect.each([
    { supportsPolicy: false, outcome: "reject", support: "without" },
    { supportsPolicy: true, outcome: "accept", support: "with" },
  ])("company links $outcome a host $support signed policy support", ({ supportsPolicy }) => {
    let prepared = 0;
    let persisted = 0;
    const teams: TeamRuntime["Service"] = {
      prepareLink: () =>
        Effect.sync(() => {
          prepared++;
          return undefined;
        }),
      access: () => succeedUndefined,
      funding: () => succeedUndefined,
      unlinked: () => Effect.void,
      policy: () => Effect.succeed(null),
    };
    return Effect.gen(function* () {
      const { request, payload } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const proof = signTestJwt(
        { ...payload, ...(supportsPolicy ? { teamPolicyVersion: 1 } : {}) },
        RELAY_LINK_PROOF_TYP,
        environmentKeyPair.privateKey,
      );
      const result = yield* Effect.result(
        linker.link({
          userId: "user_123",
          request: { ...request, proof, organizationId: "org_company" },
        }),
      );
      expect(result._tag).toBe(supportsPolicy ? "Success" : "Failure");
      expect(prepared).toBe(supportsPolicy ? 1 : 0);
      expect(persisted).toBe(supportsPolicy ? 1 : 0);
    }).pipe(
      Effect.provide(
        layerTest({
          teams,
          upsert: () =>
            Effect.sync(() => {
              persisted++;
            }),
        }),
      ),
    );
  });

  it.effect.each([
    "managedTunnelsEnabled",
    "notificationsEnabled",
    "liveActivitiesEnabled",
  ] as const)("rejects unpaid %s before updating the link", (feature) => {
    let upserts = 0;
    return Effect.gen(function* () {
      const { request } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* Effect.result(
        linker.link({
          userId: "user_123",
          request: {
            ...request,
            managedTunnelsEnabled: false,
            notificationsEnabled: false,
            liveActivitiesEnabled: false,
            [feature]: true,
          },
        }),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(result.failure._tag).toBe("ManagedAccessRequired");
      expect(upserts).toBe(0);
    }).pipe(
      Effect.provide(
        layerTest({
          access: {
            check: () =>
              Effect.fail(
                new ManagedAccess.ManagedAccessRequired({ message: "Subscription required" }),
              ),
          },
          upsert: () =>
            Effect.sync(() => {
              upserts++;
            }),
        }),
      ),
    );
  });
  it.effect("allows disabling all hosted features without a subscription", () => {
    let cleanups = 0;
    return Effect.gen(function* () {
      const { request } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* linker.link({
        userId: "user_123",
        request: {
          ...request,
          managedTunnelsEnabled: false,
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
        },
      });
      expect(result.endpointRuntime).toBeNull();
      expect(cleanups).toBe(1);
    }).pipe(
      Effect.provide(
        layerTest({
          access: { check: () => Effect.die("Cleanup must not require billing") },
          deprovision: () =>
            Effect.sync(() => {
              cleanups++;
              return true;
            }),
        }),
      ),
    );
  });

  it.effect("uses verified JWT claims when linking an environment", () => {
    let persistedEnvironmentId: string | null = null;
    return Effect.gen(function* () {
      const { request, payload } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* linker.link({ userId: "user_123", request });
      // This is an externally deployed protocol identifier, deliberately not derived from shared constants.
      expect(
        yield* decodeJsonText(Buffer.from(request.proof.split(".")[0]!, "base64url").toString()),
      ).toEqual({ alg: "EdDSA", typ: "lecturn-env-link+jwt" });
      expect(payload.iss).toBe("lecturn-env:env-link-test");
      expect(result.environmentId).toBe(payload.environmentId);
      expect(result.environmentCredential).toBe("lecturnenv_credential_secret");
      expect(persistedEnvironmentId).toBe(payload.environmentId);
    }).pipe(
      Effect.provide(
        layerTest({
          upsert: (input) =>
            Effect.sync(() => {
              persistedEnvironmentId = input.proof.environmentId;
            }),
        }),
      ),
    );
  });

  it.effect.each([
    { label: "legacy JWT type", typ: "t3-env-link+jwt", issuer: "lecturn-env:env-link-test" },
    { label: "legacy issuer", typ: "lecturn-env-link+jwt", issuer: "t3-env:env-link-test" },
    {
      label: "another environment issuer",
      typ: "lecturn-env-link+jwt",
      issuer: "lecturn-env:other",
    },
  ])("rejects a correctly signed link proof with $label before persistence", (invalid) => {
    let persisted = false;
    return Effect.gen(function* () {
      const { request, payload } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* Effect.result(
        linker.link({
          userId: "user_123",
          request: {
            ...request,
            proof: signTestJwt(
              { ...payload, iss: invalid.issuer },
              invalid.typ,
              environmentKeyPair.privateKey,
            ),
          },
        }),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure).toMatchObject({
          _tag: "EnvironmentLinkProofInvalid",
          reason: "invalid_signature_or_scope",
          stage: "verify_proof",
        });
      }
      expect(persisted).toBe(false);
    }).pipe(
      Effect.provide(
        layerTest({
          upsert: () =>
            Effect.sync(() => {
              persisted = true;
            }),
        }),
      ),
    );
  });

  it.effect("links a publish-only environment with a non-secure nominal endpoint", () => {
    let persistedEndpoint: string | null = null;
    let deprovisionedEnvironmentId: string | null = null;
    return Effect.gen(function* () {
      const now = yield* DateTime.now;
      const expiresAt = DateTime.add(now, { minutes: 5 });
      const relayTokens = yield* RelayTokens.RelayTokens;
      const challenge = yield* relayTokens.issueLinkChallenge({
        userId: "user_123",
        request: {
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: false,
        },
        jti: "publish-only-challenge-jti",
        issuedAtEpochSeconds: Math.floor(now.epochMilliseconds / 1_000),
        expiresAtEpochSeconds: Math.floor(expiresAt.epochMilliseconds / 1_000),
      });
      const payload = {
        iss: "lecturn-env:env-link-test",
        aud: "https://relay.example.test",
        sub: "env-link-test",
        jti: "publish-only-proof-jti",
        iat: Math.floor(now.epochMilliseconds / 1_000),
        exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
        challenge,
        environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
        descriptor: {
          environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
          label: "Link Test Environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: true },
        },
        environmentPublicKey: environmentKeyPair.publicKey.trim(),
        endpoint: {
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
          providerKind: "manual",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        scopes: ["agent_activity_notifications"],
      } satisfies RelayEnvironmentLinkProofPayload;
      const request = {
        proof: signTestJwt(payload, RELAY_LINK_PROOF_TYP, environmentKeyPair.privateKey),
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: false,
      } satisfies RelayEnvironmentLinkRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* linker.link({ userId: "user_123", request });
      expect(result.environmentCredential).toBe("lecturnenv_credential_secret");
      expect(result.endpointRuntime).toBeNull();
      expect(persistedEndpoint).toBe("http://127.0.0.1:3773/");
      expect(deprovisionedEnvironmentId).toBe("env-link-test");
    }).pipe(
      Effect.provide(
        layerTest({
          upsert: (input) =>
            Effect.sync(() => {
              persistedEndpoint = input.endpoint.httpBaseUrl;
            }),
          deprovision: (input) =>
            Effect.sync(() => {
              deprovisionedEnvironmentId = input.environmentId;
              return true;
            }),
        }),
      ),
    );
  });

  it.effect("rejects a tampered compact proof before persistence", () => {
    let persisted = false;
    return Effect.gen(function* () {
      const { request } = yield* makeRequest;
      const segments = request.proof.split(".");
      const signature = segments[2]!;
      segments[2] = `${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;
      const tampered = { ...request, proof: segments.join(".") };
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* Effect.result(linker.link({ userId: "user_123", request: tampered }));
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(isEnvironmentLinkProofInvalid(result.failure)).toBe(true);
        if (isEnvironmentLinkProofInvalid(result.failure)) {
          expect(result.failure).toMatchObject({
            userId: "user_123",
            environmentId: "env-link-test",
            reason: "invalid_signature_or_scope",
            stage: "verify_proof",
            cause: { _tag: "RelayJwtError" },
          });
        }
      }
      expect(persisted).toBe(false);
    }).pipe(
      Effect.provide(
        layerTest({
          displace: () =>
            Effect.sync(() => {
              persisted = true;
            }),
          upsert: () =>
            Effect.sync(() => {
              persisted = true;
            }),
        }),
      ),
    );
  });

  it.effect("a taken-over link leaves no tunnel or funding with the previous account", () => {
    // Both steps end the previous account's link, but only `displace` releases what it paid for.
    let previousLinkActive = true;
    let previousFunding = true;
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      yield* linker.link({ userId: "user_123", request: (yield* makeRequest).request });
      expect(previousLinkActive).toBe(false);
      expect(previousFunding).toBe(false);
    }).pipe(
      Effect.provide(
        layerTest({
          displace: () =>
            Effect.sync(() => {
              if (previousLinkActive) previousFunding = false;
              previousLinkActive = false;
            }),
          upsert: () =>
            Effect.sync(() => {
              previousLinkActive = false;
            }),
        }),
      ),
    );
  });

  it.effect("refuses to move an active link to a different environment key", () => {
    const touched: Array<string> = [];
    const activeLink = (environmentPublicKey: string) => ({
      environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
      label: "Link Test Environment",
      endpoint: {
        httpBaseUrl: "https://managed.example.test/",
        wsBaseUrl: "wss://managed.example.test/ws",
        providerKind: "cloudflare_tunnel" as const,
      },
      environmentPublicKey,
      linkedAt: "2026-01-01T00:00:00.000Z",
    });
    let linkedKey = "another-environment-key";
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const refused = yield* linker
        .link({ userId: "user_123", request: (yield* makeRequest).request })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({
        _tag: "EnvironmentLinkProofInvalid",
        reason: "environment_key_mismatch",
      });
      expect(touched).toEqual([]);

      linkedKey = environmentKeyPair.publicKey.trim();
      yield* linker.link({ userId: "user_123", request: (yield* makeRequest).request });
      expect(touched).toEqual(["deprovision", "upsert"]);
    }).pipe(
      Effect.provide(
        layerTest({
          getForUser: () => Effect.succeed(activeLink(linkedKey)),
          upsert: () => Effect.sync(() => void touched.push("upsert")),
          deprovision: () => Effect.sync(() => touched.push("deprovision") > 0),
        }),
      ),
    );
  });

  it.effect.each([{ managedTunnelsEnabled: true }, { managedTunnelsEnabled: false }])(
    "finishes a failed unlink teardown before a new link: %o",
    ({ managedTunnelsEnabled }) => {
      const touched: Array<string> = [];
      let tornDown = false;
      return Effect.gen(function* () {
        const linker = yield* EnvironmentLinker.EnvironmentLinker;
        const link = Effect.gen(function* () {
          const { request } = yield* makeRequest;
          return yield* linker.link({
            userId: "user_123",
            request: { ...request, managedTunnelsEnabled },
          });
        });
        expect((yield* link.pipe(Effect.flip))._tag).toBe("ManagedEndpointDeprovisioningFailed");
        expect(touched).toEqual(["deprovision"]);

        tornDown = true;
        yield* link;
        expect(touched).toEqual(["deprovision", "deprovision", "upsert"]);
      }).pipe(
        Effect.provide(
          layerTest({
            prepareDeprovision: () =>
              Effect.succeed({
                reservationGeneration: null,
                allocation: {
                  userId: "user_123",
                  environmentId: "env-link-test",
                  hostname: "managed.example.test",
                  tunnelId: "left-behind-tunnel",
                  tunnelName: "left-behind",
                  dnsRecordId: null,
                  readyAt: null,
                  origin: null,
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  generation: 1,
                  tunnelReleasedAt: null,
                },
              }),
            deprovision: () => Effect.sync(() => touched.push("deprovision") > 0 && tornDown),
            upsert: () => Effect.sync(() => void touched.push("upsert")),
          }),
        ),
      );
    },
  );

  it.effect("rejects replayed JWT ids", () =>
    Effect.gen(function* () {
      const { request } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* Effect.result(linker.link({ userId: "user_123", request }));
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(isEnvironmentLinkProofInvalid(result.failure)).toBe(true);
        if (isEnvironmentLinkProofInvalid(result.failure)) {
          expect(result.failure).toMatchObject({
            userId: "user_123",
            environmentId: "env-link-test",
            reason: "replayed_nonce",
            stage: "consume_proof_nonce",
          });
        }
      }
    }).pipe(Effect.provide(layerTest({ consume: () => Effect.succeed(false) }))),
  );
});
