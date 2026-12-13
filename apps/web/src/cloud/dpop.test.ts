import { DpopProof } from "@lecturn/client-runtime/relay";
import { computeDpopJwkThumbprint, verifyDpopProof } from "@lecturn/shared/dpop";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { afterEach, vi } from "vite-plus/test";

import * as Dpop from "./dpop";

const decodeSegment = (segment: string): Record<string, unknown> =>
  JSON.parse(atob(segment.replace(/-/g, "+").replace(/_/g, "/")));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser DPoP proof key", () => {
  it.effect("signs relay proofs the relay verifier accepts for the key's thumbprint", () =>
    Effect.gen(function* () {
      vi.stubGlobal("indexedDB", undefined);
      const key = yield* Dpop.loadOrCreateProofKey();
      const thumbprint = yield* DpopProof.thumbprint(key.publicJwk);
      // Relay links registered before the shared signer stored this thumbprint.
      expect(thumbprint).toBe(computeDpopJwkThumbprint(key.publicJwk));

      const proof = yield* DpopProof.createProof({
        method: "post",
        url: "https://relay.example.test/v1/environments/env-1/connect?ignored=true",
        accessToken: "relay-access-token",
        key,
      });
      const [header = "", payload = ""] = proof.split(".");
      expect(decodeSegment(header)).toEqual({ typ: "dpop+jwt", alg: "ES256", jwk: key.publicJwk });
      const claims = decodeSegment(payload);
      expect(claims).toMatchObject({
        htm: "POST",
        htu: "https://relay.example.test/v1/environments/env-1/connect",
      });
      expect(Object.keys(claims).toSorted()).toEqual(["ath", "htm", "htu", "iat", "jti"]);

      expect(
        verifyDpopProof({
          proof,
          method: "POST",
          url: "https://relay.example.test/v1/environments/env-1/connect",
          expectedThumbprint: thumbprint,
          expectedAccessToken: "relay-access-token",
          nowEpochSeconds: claims.iat as number,
        }),
      ).toMatchObject({ ok: true, thumbprint });
    }).pipe(Effect.provide(Dpop.layer)),
  );
});
