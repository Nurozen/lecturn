import {
  ConnectionBlockedError,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
  RelayConnectionTarget,
} from "@lecturn/client-runtime/connection";
import { runAtomCommand } from "@lecturn/client-runtime/state/runtime";
import { EnvironmentId, SquireId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AtomRegistry } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { squireActionLogExport } from "./squireActionLogExport";

const environmentId = EnvironmentId.make("environment-1");

const mocks = vi.hoisted(() => ({
  authorize:
    vi.fn<
      (input: {
        readonly accountId?: string;
        readonly rejectedAccessToken?: string;
      }) => Effect.Effect<string, ConnectionBlockedError>
    >(),
  fetch: vi.fn<typeof fetch>(),
  registry: {} as object,
}));

vi.mock("../../connection/runtime", async () => {
  const [connection, { ManagedRelay }, { FetchHttpClient }, { Atom }, Context, Effect, Layer] =
    await Promise.all([
      import("@lecturn/client-runtime/connection"),
      import("@lecturn/client-runtime/relay"),
      import("effect/http"),
      import("effect/reactivity"),
      import("effect/Context"),
      import("effect/Effect"),
      import("effect/Layer"),
    ]);
  // Services resolve by key, and client-runtime does not export this one.
  class RemoteEnvironmentAuthorization extends Context.Service<
    RemoteEnvironmentAuthorization,
    { readonly authorizeDpopHttp: (input: object) => Effect.Effect<unknown, unknown> }
    // @effect-diagnostics-next-line deterministicKeys:off
  >()("@lecturn/client-runtime/authorization/service/RemoteEnvironmentAuthorization") {}
  return {
    connectionAtomRuntime: Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(
          connection.EnvironmentRegistry.EnvironmentRegistry,
          mocks.registry as EnvironmentRegistry.EnvironmentRegistry["Service"],
        ),
        Layer.succeed(RemoteEnvironmentAuthorization, {
          authorizeDpopHttp: (input) =>
            mocks.authorize(input).pipe(
              Effect.map((accessToken) => ({
                httpBaseUrl: "https://current.example.test",
                httpAuthorization: { _tag: "Dpop", accessToken, expiresAtEpochMs: 3_600_000 },
              })),
            ),
        }),
        Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
          thumbprint: Effect.succeed("thumbprint"),
          createProof: () => Effect.succeed("proof"),
        }),
        Layer.succeed(FetchHttpClient.Fetch, mocks.fetch),
      ),
    ),
  };
});

const sentAuthorizations = () =>
  mocks.fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization"));

// Exports over a Lecturn Connect connection of account-b whose connect-time
// credential has expired. The environment accepts only `renewed-account-b`.
async function exportExpired(reply: () => Response = () => new Response("exported")) {
  mocks.fetch.mockImplementation(async (_input, init) =>
    new Headers(init?.headers).get("authorization") === "DPoP renewed-account-b"
      ? reply()
      : Response.json(
          {
            _tag: "EnvironmentAuthInvalidError",
            code: "auth_invalid",
            reason: "invalid_credential",
            traceId: "trace-rejected",
          },
          { status: 401 },
        ),
  );
  const prepared: PreparedConnection = {
    environmentId,
    label: "Devbox",
    httpBaseUrl: "https://previous.example.test",
    socketUrl: "wss://previous.example.test/ws",
    httpAuthorization: { _tag: "Dpop", accessToken: "expired", expiresAtEpochMs: 0 },
    target: new RelayConnectionTarget({ environmentId, label: "Devbox", accountId: "account-b" }),
  };
  Object.assign(mocks.registry, {
    run: <A, E, R>(_id: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
      SubscriptionRef.make(Option.some(prepared)).pipe(
        Effect.flatMap((ref) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, {
            target: prepared.target,
            prepared: ref,
          } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
        ),
      ),
  });
  const registry = AtomRegistry.make();
  try {
    return await runAtomCommand(
      registry,
      squireActionLogExport,
      { environmentId, input: { squireId: SquireId.make("squire-1") } },
      { reportFailure: false },
    );
  } finally {
    registry.dispose();
  }
}

const failure = (message: string) => ({
  _tag: "Failure",
  cause: { reasons: [{ error: { message } }] },
});

describe("squireActionLogExport", () => {
  beforeEach(() => {
    mocks.authorize.mockReset();
    mocks.fetch.mockReset();
  });

  it("exports after the connection's credential expired", async () => {
    mocks.authorize.mockImplementation(({ accountId }) => Effect.succeed(`renewed-${accountId}`));
    const result = await exportExpired();
    if (result._tag === "Failure") throw new Error("The action log was not exported.");
    expect(await result.value.text()).toBe("exported");
    expect(mocks.authorize.mock.calls).toEqual([
      [{ expectedEnvironmentId: environmentId, accountId: "account-b" }],
    ]);
    expect(sentAuthorizations()).toEqual(["DPoP renewed-account-b"]);
    expect(String(mocks.fetch.mock.calls[0]![0])).toBe(
      "https://current.example.test/api/squire/squire-1/action-log",
    );
  });

  it("renews once when the environment rejects the credential", async () => {
    mocks.authorize.mockImplementation(({ accountId, rejectedAccessToken }) =>
      Effect.succeed(rejectedAccessToken === undefined ? "revoked" : `renewed-${accountId}`),
    );
    expect((await exportExpired())._tag).toBe("Success");
    expect(sentAuthorizations()).toEqual(["DPoP revoked", "DPoP renewed-account-b"]);
  });

  it("keeps the refusal when the account cannot authorize the export", async () => {
    const refusal = failure("The action log could not be exported with this connection.");
    mocks.authorize.mockImplementation(() => Effect.succeed("renewed-account-a"));
    expect(await exportExpired()).toMatchObject(refusal);
    expect(sentAuthorizations()).toHaveLength(2);

    mocks.fetch.mockReset();
    mocks.authorize.mockImplementation(() =>
      Effect.fail(new ConnectionBlockedError({ reason: "authentication", detail: "Sign in." })),
    );
    expect(await exportExpired()).toMatchObject(refusal);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("says when the Squire's log is not found", async () => {
    mocks.authorize.mockImplementation(({ accountId }) => Effect.succeed(`renewed-${accountId}`));
    expect(
      await exportExpired(() => Response.json({ error: "not_found" }, { status: 404 })),
    ).toMatchObject(failure("This Squire's action log was not found."));
  });
});
