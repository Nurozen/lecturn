import { mFallback } from "gt-i18n";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  MessageId,
  WS_METHODS,
  type ContextualEvent,
} from "@lecturn/contracts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { Atom, AtomRegistry } from "effect/reactivity";
import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createContextualEnvironmentAtoms, contextualStateLabel } from "./contextual.ts";
import { executeAtomQuery, runAtomCommand } from "./runtime.ts";
const environmentId = EnvironmentId.make("host-a"),
  projectId = ProjectId.make("project-a"),
  threadId = ThreadId.make("thread-a");
const makeHarness = Effect.fn("Contextual.testHarness")(function* (
  client: WsRpcProtocolClient,
  config: { readonly followChanges?: boolean } = {},
  services: Layer.Layer<never> = Layer.empty,
) {
  const session: RpcSession = {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (payload = {}) => client.subscribeServerConfig(payload),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    closed: Effect.never,
  };
  const supervisor = EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "Notes",
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    }),
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online" as const,
      phase: "connected" as const,
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const environmentRegistry = EnvironmentRegistry.of({
    run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
    runStream: (_id, stream) => Stream.provideService(stream, EnvironmentSupervisor, supervisor),
    followStream: (_id, stream) => Stream.provideService(stream, EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry["Service"]);
  const atoms = createContextualEnvironmentAtoms(
    Atom.runtime(Layer.merge(Layer.succeed(EnvironmentRegistry, environmentRegistry), services)),
    config,
  );
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
    Effect.sync(() => value.dispose()),
  );
  return { atoms, registry, supervisor };
});

// Downloads over a Lecturn Connect connection of account-b whose connect-time
// credential has expired. The environment accepts only `renewed-account-b`.
const downloadExpired = Effect.fn("Contextual.downloadExpired")(function* (options: {
  readonly authorize: (input: {
    readonly accountId: string | undefined;
    readonly rejected: boolean;
  }) => Effect.Effect<string, ConnectionBlockedError>;
  readonly reply?: Response;
}) {
  const accounts: Array<string | undefined> = [];
  const sent: Array<string | null> = [];
  const services = Layer.mergeAll(
    Layer.mock(RemoteEnvironmentAuthorization)({
      authorizeDpopHttp: (input) => {
        accounts.push(input.accountId);
        return options
          .authorize({
            accountId: input.accountId,
            rejected: input.rejectedAccessToken !== undefined,
          })
          .pipe(
            Effect.map((accessToken) => ({
              environmentId,
              label: "Notes",
              httpBaseUrl: "https://current.example.test",
              httpAuthorization: { _tag: "Dpop", accessToken, expiresAtEpochMs: 3_600_000 },
            })),
          );
      },
    }),
    Layer.succeed(ManagedRelayDpopSigner, {
      thumbprint: Effect.succeed("thumbprint"),
      createProof: () => Effect.succeed("proof"),
    }),
    Layer.succeed(FetchHttpClient.Fetch, async (_input, init) => {
      const authorization = new Headers(init?.headers).get("authorization");
      sent.push(authorization);
      return authorization === "DPoP renewed-account-b"
        ? (options.reply ?? new Response("exported"))
        : Response.json(
            {
              _tag: "EnvironmentAuthInvalidError",
              code: "auth_invalid",
              reason: "invalid_credential",
              traceId: "trace-rejected",
            },
            { status: 401 },
          );
    }),
  );
  const { atoms, registry, supervisor } = yield* makeHarness(
    {} as WsRpcProtocolClient,
    {},
    services as Layer.Layer<never>,
  );
  yield* SubscriptionRef.set(
    supervisor.prepared,
    Option.some<PreparedConnection>({
      environmentId,
      label: "Notes",
      httpBaseUrl: "https://previous.example.test",
      socketUrl: "wss://previous.example.test/ws",
      httpAuthorization: { _tag: "Dpop", accessToken: "expired", expiresAtEpochMs: 0 },
      target: new RelayConnectionTarget({ environmentId, label: "Notes", accountId: "account-b" }),
    }),
  );
  const result = yield* Effect.promise(() =>
    runAtomCommand(registry, atoms.downloadExport, {
      environmentId,
      input: { artifactId: "export-1.jsonl" },
    }),
  );
  return { result, accounts, sent };
});

const exportFailure = (code: string, message: string) => ({
  _tag: "Failure",
  cause: { reasons: [{ error: { _tag: "ContextualError", code, message } }] },
});

describe("Contextual client boundaries", () => {
  it("separates requested intent from effective service failure", () => {
    expect(
      contextualStateLabel(
        {
          enabled: true,
          effective: false,
          reason: "funding-required",
          slackAvailable: false,
          decisionsAvailable: true,
          collectionState: "paused",
        },
        mFallback,
      ),
    ).toBe("Membership funding required");
    expect(
      contextualStateLabel(
        {
          enabled: true,
          effective: true,
          reason: "ready",
          slackAvailable: false,
          decisionsAvailable: true,
          collectionState: "paused",
        },
        mFallback,
      ),
    ).toBe("Ready for your next message");
  });
  it.effect("isolates query identities and refreshes after a mutation and a durable event", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let revision = 1;
        const events = yield* SubscriptionRef.make<ContextualEvent>({
          sequence: 1,
          threadId,
          projectId: null,
          revision: 1,
          kind: "settings-changed",
          entityId: threadId,
          occurredAt: "2026-09-25T00:00:00Z",
        });
        const { atoms, registry } = yield* makeHarness({
          [WS_METHODS.contextualSubscribe]: () => SubscriptionRef.changes(events),
          [WS_METHODS.contextualProjectSettings]: () =>
            Effect.sync(() => ({ projectId, defaultEnabled: false, sourceIds: [], revision })),
          [WS_METHODS.contextualUpdateProjectSettings]: () =>
            Effect.sync(() => ({
              projectId,
              defaultEnabled: true,
              sourceIds: [],
              revision: ++revision,
            })),
        } as unknown as WsRpcProtocolClient);
        const query = atoms.projectSettings({ environmentId, input: { projectId } });
        expect(query).not.toBe(
          atoms.projectSettings({
            environmentId: EnvironmentId.make("other"),
            input: { projectId },
          }),
        );
        const first = atoms.disclosures({
          environmentId,
          input: { threadId, messageId: MessageId.make("one"), limit: 50 },
        });
        expect(first).not.toBe(
          atoms.disclosures({
            environmentId,
            input: { threadId, messageId: MessageId.make("two"), limit: 50 },
          }),
        );
        expect(first).not.toBe(
          atoms.disclosures({
            environmentId,
            input: { threadId, messageId: MessageId.make("one"), limit: 50, cursor: "next" },
          }),
        );
        const unmount = registry.mount(query);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* Effect.promise(() => executeAtomQuery(registry, query));
        const result = yield* Effect.promise(() =>
          runAtomCommand(registry, atoms.updateProjectSettings, {
            environmentId,
            input: { projectId, expectedRevision: 1, defaultEnabled: true, sourceIds: [] },
          }),
        );
        expect(result._tag).toBe("Success");
        expect(
          (yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true })).revision,
        ).toBe(2);
        revision = 3;
        yield* SubscriptionRef.set(events, {
          sequence: 2,
          threadId: null,
          projectId,
          revision: 3,
          kind: "settings-changed",
          entityId: threadId,
          occurredAt: "2026-09-25T00:00:01Z",
        });
        yield* Effect.yieldNow;
        expect(
          (yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true })).revision,
        ).toBe(3);
      }),
    ),
  );
  it.effect("never opens the host-wide change stream when told not to follow it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let subscribed = 0;
        let revision = 1;
        const { atoms, registry } = yield* makeHarness(
          {
            [WS_METHODS.contextualSubscribe]: () =>
              Stream.fromEffect(Effect.sync(() => subscribed++)).pipe(
                Stream.flatMap(() => Stream.never),
              ),
            [WS_METHODS.contextualProjectSettings]: () =>
              Effect.sync(() => ({ projectId, defaultEnabled: false, sourceIds: [], revision })),
            [WS_METHODS.contextualUpdateProjectSettings]: () =>
              Effect.sync(() => ({
                projectId,
                defaultEnabled: true,
                sourceIds: [],
                revision: ++revision,
              })),
          } as unknown as WsRpcProtocolClient,
          { followChanges: false },
        );
        const query = atoms.projectSettings({ environmentId, input: { projectId } });
        const unmount = registry.mount(query);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* Effect.promise(() => executeAtomQuery(registry, query));
        yield* Effect.promise(() =>
          runAtomCommand(registry, atoms.updateProjectSettings, {
            environmentId,
            input: { projectId, expectedRevision: 1, defaultEnabled: true, sourceIds: [] },
          }),
        );
        // Its own writes still refresh the query.
        expect(
          (yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true })).revision,
        ).toBe(2);
        expect(subscribed).toBe(0);
      }),
    ),
  );
  it.effect("refuses malformed export identities before issuing a network request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { atoms, registry } = yield* makeHarness({} as WsRpcProtocolClient);
        const result = yield* Effect.promise(() =>
          runAtomCommand(registry, atoms.downloadExport, {
            environmentId,
            input: { artifactId: "../another-resource" },
          }),
        );
        expect(result._tag).toBe("Failure");
      }),
    ),
  );

  it.effect("downloads an export after the connection's credential expired", () =>
    Effect.gen(function* () {
      const { result, accounts, sent } = yield* downloadExpired({
        authorize: ({ accountId }) => Effect.succeed(`renewed-${accountId}`),
      });
      if (result._tag === "Failure") throw new Error("The export was not downloaded.");
      expect(new TextDecoder().decode(result.value)).toBe("exported");
      expect(accounts).toEqual(["account-b"]);
      expect(sent).toEqual(["DPoP renewed-account-b"]);
    }).pipe(Effect.scoped),
  );

  it.effect("renews once when the environment rejects the credential of an export download", () =>
    Effect.gen(function* () {
      const { result, accounts, sent } = yield* downloadExpired({
        authorize: ({ accountId, rejected }) =>
          Effect.succeed(rejected ? `renewed-${accountId}` : "revoked"),
      });
      expect(result._tag).toBe("Success");
      expect(accounts).toEqual(["account-b", "account-b"]);
      expect(sent).toEqual(["DPoP revoked", "DPoP renewed-account-b"]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses an export download the account cannot authorize", () =>
    Effect.gen(function* () {
      const refusal = exportFailure(
        "unavailable",
        "The export could not be downloaded with this connection.",
      );
      const otherAccount = yield* downloadExpired({
        authorize: () => Effect.succeed("renewed-account-a"),
      });
      expect(otherAccount.result).toMatchObject(refusal);
      expect(otherAccount.sent).toHaveLength(2);

      const signedOut = yield* downloadExpired({
        authorize: () =>
          Effect.fail(new ConnectionBlockedError({ reason: "authentication", detail: "Sign in." })),
      });
      expect(signedOut.result).toMatchObject(refusal);
      expect(signedOut.sent).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("says when an export is gone", () =>
    Effect.gen(function* () {
      const { result } = yield* downloadExpired({
        authorize: ({ accountId }) => Effect.succeed(`renewed-${accountId}`),
        reply: new Response("Export unavailable.", { status: 404 }),
      });
      expect(result).toMatchObject(
        exportFailure("not-found", "This export expired or was forgotten. Create a new export."),
      );
    }).pipe(Effect.scoped),
  );
});
