// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no createPrivateKey or createPublicKey.
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  RELAY_HOOK_DELIVERY_TYP,
  RELAY_LINK_PROOF_TYP,
  signRelayJwt,
  verifyRelayJwt,
} from "@lecturn/shared/relayJwt";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  makeApnsDeliveryJobPayload,
  signApnsDeliveryJob,
  verifySignedApnsDeliveryJob,
} from "../agentActivity/apnsDeliveryJobs.ts";
import * as RelayConfiguration from "../Config.ts";
import * as CloudMintSigner from "./CloudMintSigner.ts";
import * as RelayTokens from "./RelayTokens.ts";

// Golden values minted by the pre-effect/jose code (jose 6.2.2 SignJWT, node:crypto HMAC)
// with the fixed keys below; deployed Workers, servers and clients still hold such tokens.
const GOLDEN_ACCESS_TOKEN =
  "eyJhbGciOiJFZERTQSIsInR5cCI6ImxlY3R1cm4tcmVsYXktZHBvcC1hY2Nlc3Mrand0In0.eyJpc3MiOiJodHRwczovL3JlbGF5LmV4YW1wbGUudGVzdCIsImF1ZCI6Imh0dHBzOi8vcmVsYXkuZXhhbXBsZS50ZXN0Iiwic3ViIjoidXNlcl8xMjMiLCJqdGkiOiJnb2xkZW4tYWNjZXNzLTEiLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMTgwMCwiY2xpZW50X2lkIjoibGVjdHVybi1tb2JpbGUiLCJzY29wZSI6ImVudmlyb25tZW50OmNvbm5lY3QgZW52aXJvbm1lbnQ6c3RhdHVzIG1vYmlsZTpyZWdpc3RyYXRpb24iLCJjbmYiOnsiamt0IjoiZ29sZGVuLXRodW1icHJpbnQifX0.mli_s5oUtLe6CQNotzJoFKRFqw8mI_AO6aBgp1d9kD1Bn4sNvIGxRKBdSrJBZYQrkkWPX5MUZJef9yHnX5L-BA";
const GOLDEN_HOOK_DELIVERY_TOKEN =
  "eyJhbGciOiJFZERTQSIsInR5cCI6ImxlY3R1cm4tcmVsYXktaG9vay1kZWxpdmVyeStqd3QifQ.eyJpc3MiOiJodHRwczovL3JlbGF5LmV4YW1wbGUudGVzdCIsImF1ZCI6ImxlY3R1cm4tZW52OmVudi1nb2xkZW4iLCJzdWIiOiJlbnYtZ29sZGVuIiwianRpIjoiZ29sZGVuLWhvb2stMSIsImlhdCI6MTgwMDAwMDAwMCwiZXhwIjoxODAwMDAwMzAwLCJlbnZpcm9ubWVudElkIjoiZW52LWdvbGRlbiIsImRlbGl2ZXJ5SWQiOiJkZWxpdmVyeS0xIiwicmVjZWl2ZWRBdCI6IjIwMjctMDEtMTVUMDg6MDA6MDAuMDAwWiIsImhvb2tJZCI6Imhvb2stMSJ9.Mbv7--DOuijgfcE7KZzprCAHwIiQvpOUbTl3anLxUBRX6pXVv4S8Xpi5QOt25Lz4x1qo0SzceKMHiXNUYwnKAA";
const GOLDEN_LINK_PROOF =
  "eyJhbGciOiJFZERTQSIsInR5cCI6ImxlY3R1cm4tZW52LWxpbmsrand0In0.eyJpc3MiOiJsZWN0dXJuLWVudjplbnYtZ29sZGVuIiwiYXVkIjoiaHR0cHM6Ly9yZWxheS5leGFtcGxlLnRlc3QiLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMDEyMCwianRpIjoiZ29sZGVuLWxpbmstMSIsImVudmlyb25tZW50SWQiOiJlbnYtZ29sZGVuIn0.tNPO6JsZ7Ug2sxRdhU3z_n1ETv_HkzBznzE134r3t4bAu6kHlu78dM835m-kjT87R36CQ9oIbqgrk00hHQjCAg";
const GOLDEN_APNS_JOB_SIGNATURE = "_UihNuLk8nnUBo2Tr3Jnv_zTRUvbNAXrfV_7X-M4fHk";

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ed25519KeyPair = (firstSeedByte: number) => {
  const seed = Uint8Array.from({ length: 32 }, (_, index) => firstSeedByte + index);
  const key = NodeCrypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  return {
    privateKey: key.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKey: NodeCrypto.createPublicKey(key).export({ format: "pem", type: "spki" }).toString(),
  };
};

const mintKeyPair = ed25519KeyPair(1);
const environmentKeyPair = ed25519KeyPair(33);
const issuer = "https://relay.example.test";
const issuedAt = 1_800_000_000;

const config = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: `${issuer}/`,
  apns: {
    environment: "sandbox",
    teamId: "team-id",
    keyId: "key-id",
    privateKey: Redacted.make("private-key"),
    bundleId: "com.cloudgatherer.lecturn.dev",
  },
  apnsDeliveryJobSigningSecret: Redacted.make("queue-signing-secret"),
  clerkSecretKey: Redacted.make("clerk-secret"),
  clerkPublishableKey: "pk_test_test",
  clerkJwtAudience: "lecturn-relay",
  cloudMintPrivateKey: Redacted.make(mintKeyPair.privateKey),
  cloudMintPublicKey: mintKeyPair.publicKey,
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
});

const layer = RelayTokens.layer.pipe(
  Layer.provideMerge(CloudMintSigner.layer),
  Layer.provide(RelayConfiguration.layer(config)),
  Layer.provideMerge(Signature.layerWebCrypto),
  Layer.provideMerge(NodeCryptoLayer.layerMac),
  Layer.provide(SecureRandom.layerWebCrypto),
);

describe("signing compatibility with tokens minted before effect/jose", () => {
  it.effect("reissues byte-identical DPoP access tokens and verifies the old one", () =>
    Effect.gen(function* () {
      const relayTokens = yield* RelayTokens.RelayTokens;
      const token = yield* relayTokens.issueDpopAccessToken({
        userId: "user_123",
        proofKeyThumbprint: "golden-thumbprint",
        jti: "golden-access-1",
        issuedAtEpochSeconds: issuedAt,
        expiresAtEpochSeconds: issuedAt + 1_800,
        clientId: "lecturn-mobile",
        scopes: ["environment:connect", "environment:status", "mobile:registration"],
      });
      expect(token).toBe(GOLDEN_ACCESS_TOKEN);

      yield* TestClock.setTime((issuedAt + 60) * 1_000);
      expect(
        yield* relayTokens.verifyDpopAccessToken({ token: GOLDEN_ACCESS_TOKEN }),
      ).toMatchObject({
        sub: "user_123",
        jti: "golden-access-1",
        cnf: { jkt: "golden-thumbprint" },
        client_id: "lecturn-mobile",
        scope: ["environment:connect", "environment:status", "mobile:registration"],
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("signs hook delivery proofs byte-identical to the old signer", () =>
    Effect.gen(function* () {
      const mint = yield* CloudMintSigner.CloudMintSigner;
      const token = yield* mint.sign({
        typ: RELAY_HOOK_DELIVERY_TYP,
        payload: {
          iss: issuer,
          aud: "lecturn-env:env-golden",
          sub: "env-golden",
          jti: "golden-hook-1",
          iat: issuedAt,
          exp: issuedAt + 300,
          environmentId: "env-golden",
          deliveryId: "delivery-1",
          receivedAt: "2027-01-15T08:00:00.000Z",
          hookId: "hook-1",
        },
      });
      expect(token).toBe(GOLDEN_HOOK_DELIVERY_TOKEN);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("verifies an environment link proof signed by the old client code", () =>
    Effect.gen(function* () {
      const payload = {
        iss: "lecturn-env:env-golden",
        aud: issuer,
        iat: issuedAt,
        exp: issuedAt + 120,
        jti: "golden-link-1",
        environmentId: "env-golden",
      };
      expect(
        yield* signRelayJwt({
          privateKey: environmentKeyPair.privateKey,
          typ: RELAY_LINK_PROOF_TYP,
          payload,
        }),
      ).toBe(GOLDEN_LINK_PROOF);

      yield* TestClock.setTime((issuedAt + 30) * 1_000);
      const verified = yield* verifyRelayJwt(Schema.Struct({ environmentId: Schema.String }), {
        publicKey: environmentKeyPair.publicKey,
        token: GOLDEN_LINK_PROOF,
        typ: RELAY_LINK_PROOF_TYP,
        issuer: "lecturn-env:env-golden",
        audience: issuer,
      });
      expect(verified.environmentId).toBe("env-golden");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps the APNs delivery job HMAC of queued jobs", () =>
    Effect.gen(function* () {
      const payload = makeApnsDeliveryJobPayload({
        kind: "live_activity_end",
        userId: "user-1",
        deviceId: "device-1",
        token: "token-1",
        aggregate: null,
        createdAt: "2027-01-15T08:00:00.000Z",
        expiresAt: "2027-01-15T08:05:00.000Z",
        jobId: "job-golden",
      });
      const signed = yield* signApnsDeliveryJob({
        secret: config.apnsDeliveryJobSigningSecret,
        payload,
      });
      expect(signed.signature).toBe(GOLDEN_APNS_JOB_SIGNATURE);
      expect(
        yield* verifySignedApnsDeliveryJob({
          secret: config.apnsDeliveryJobSigningSecret,
          job: { algorithm: signed.algorithm, payload, signature: GOLDEN_APNS_JOB_SIGNATURE },
          nowMs: Date.parse("2027-01-15T08:01:00.000Z"),
        }),
      ).toEqual(payload);
    }).pipe(Effect.provide(layer)),
  );
});
