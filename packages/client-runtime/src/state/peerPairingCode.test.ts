import { EnvironmentId } from "@lecturn/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { createPeerPairingCodeCommand } from "./peerPairingCode.ts";
import { runAtomCommand } from "./runtime.ts";

const environmentId = EnvironmentId.make("older-host");

describe("createPeerPairingCodeCommand", () => {
  it.effect("tells the person to update a host that cannot mint link codes", () =>
    Effect.gen(function* () {
      let requests = 0;
      const prepared = yield* SubscriptionRef.make(
        Option.some({ environmentId, descriptor: { capabilities: {} } }),
      );
      const runtime = Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(EnvironmentRegistry, {
            run: <A, E>(_id: EnvironmentId, effect: Effect.Effect<A, E>) =>
              effect.pipe(
                Effect.provideService(EnvironmentSupervisor, {
                  prepared,
                } as unknown as EnvironmentSupervisor["Service"]),
              ),
          } as unknown as EnvironmentRegistry["Service"]),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => {
              requests += 1;
              return Effect.die("unexpected request");
            }),
          ),
        ),
      );
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

      const result = yield* Effect.promise(() =>
        runAtomCommand(registry, createPeerPairingCodeCommand(runtime), {
          environmentId,
          input: "read-only",
        }),
      );

      if (!AsyncResult.isFailure(result)) throw new Error("expected the older host to be refused");
      expect(Cause.squash(result.cause)).toMatchObject({
        _tag: "PeerPairingCodeError",
        reason: "outdated",
        message:
          "That environment runs an older version of Lecturn. Update it, then link it again.",
      });
      expect(requests).toBe(0);
    }),
  );
});
