// @effect-diagnostics nodeBuiltinImport:off - main signed with node:crypto; these pin the new signers to its bytes.
import * as NodeCrypto from "node:crypto";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import { RELAY_LINK_PROOF_TYP, verifyRelayJwt } from "@lecturn/shared/relayJwt";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  EnvironmentSigningKey,
  layer as environmentSigningKeyLayer,
} from "../cloud/environmentKeys.ts";
import * as PayloadSigner from "./PayloadSigner.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const HMAC_KEY = Uint8Array.from({ length: 32 }, (_, index) => index);

/** Main's `signPayload`: HMAC-SHA256, unpadded base64url. */
const mainHmac = (payload: string) =>
  NodeCrypto.createHmac("sha256", Buffer.from(HMAC_KEY)).update(payload).digest("base64url");

it.effect("server HMAC tokens keep main's signatures in both directions", () =>
  Effect.gen(function* () {
    const signer = yield* PayloadSigner.fromSecret(HMAC_KEY);
    // Session, guest invite and MCP client id inputs, as their services build them.
    for (const payload of [
      "eyJraW5kIjoic2Vzc2lvbiJ9",
      "guest-invite:share-1",
      "mcp-client-id.e30",
    ]) {
      const signature = mainHmac(payload);
      assert.strictEqual(yield* signer.sign(payload), signature);
      assert.isTrue(yield* signer.verify(payload, signature));
      assert.isFalse(yield* signer.verify(`${payload}.`, signature));
    }
  }).pipe(Effect.provide(NodePlatformCrypto.layer)),
);

// RFC 8410 PKCS#8 prefix for a raw Ed25519 seed.
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const privateKeyObject = NodeCrypto.createPrivateKey({
  key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.alloc(32, 7)]),
  format: "der",
  type: "pkcs8",
});
const keyPair = {
  privateKey: privateKeyObject.export({ format: "pem", type: "pkcs8" }).toString(),
  publicKey: NodeCrypto.createPublicKey(privateKeyObject)
    .export({ format: "pem", type: "spki" })
    .toString(),
};

/** Main's `signRelayJwt` (jose `SignJWT` with `{ alg: "EdDSA", typ }`); Ed25519 is deterministic. */
const mainRelayJwt = (typ: string, payload: Readonly<Record<string, unknown>>) => {
  const signingInput = `${Buffer.from(JSON.stringify({ alg: "EdDSA", typ })).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  const signature = NodeCrypto.sign(null, Buffer.from(signingInput), privateKeyObject);
  return `${signingInput}.${signature.toString("base64url")}`;
};

const layerSigningKey = environmentSigningKeyLayer.pipe(
  Layer.provide(
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name) =>
        Effect.succeed(
          name === "cloud-link-ed25519-key-pair"
            ? Option.some(new TextEncoder().encode(JSON.stringify(keyPair)))
            : Option.none(),
        ),
    }),
  ),
  Layer.provideMerge(NodePlatformCrypto.layer),
);

it.effect("environment relay JWTs keep main's bytes and verify both ways", () =>
  Effect.gen(function* () {
    const nowSeconds = 1_900_000_000;
    yield* TestClock.setTime(nowSeconds * 1_000);
    const payload = {
      iss: "lecturn-env:environment-1",
      aud: "https://relay.cloudgatherer.net",
      sub: "environment-1",
      iat: nowSeconds,
      exp: nowSeconds + 300,
      challenge: "challenge-1",
    };
    const signingKey = yield* EnvironmentSigningKey;
    assert.strictEqual(signingKey.publicKey, keyPair.publicKey);
    const token = yield* signingKey.sign({ typ: RELAY_LINK_PROOF_TYP, payload });
    const mainToken = mainRelayJwt(RELAY_LINK_PROOF_TYP, payload);
    assert.strictEqual(token, mainToken);

    // A token main signed verifies under the new verifier, and the new token under main's check.
    const claims = yield* verifyRelayJwt(Schema.Struct({ challenge: Schema.String }), {
      publicKey: keyPair.publicKey,
      token: mainToken,
      typ: RELAY_LINK_PROOF_TYP,
      issuer: payload.iss,
      audience: payload.aud,
    });
    assert.strictEqual(claims.challenge, "challenge-1");
    const [header, body, signature] = token.split(".");
    assert.isTrue(
      NodeCrypto.verify(
        null,
        Buffer.from(`${header}.${body}`),
        NodeCrypto.createPublicKey(keyPair.publicKey),
        Buffer.from(signature ?? "", "base64url"),
      ),
    );
  }).pipe(Effect.provide(layerSigningKey)),
);
