import {
  AuthOrchestrationReadScope,
  AuthSessionId,
  type AuthEnvironmentScope,
  CommandId,
  KeybindingsConfigError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2SearchThreadError,
  WS_METHODS,
  WsRpcGroup,
} from "@lecturn/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { RPC_REQUIRED_SCOPES } from "../auth/RpcAuthorization.ts";
import * as AppAuthorizationLayer from "./appAuthorization.ts";
import * as AppRpcAuthorization from "./appRpcAuthorization.ts";
import { filterCallError } from "./appStreamFilter.ts";
import { AppAuthorization } from "./services.ts";

const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.serverProbe> =>
      tag !== WS_METHODS.serverProbe,
  ),
);

const configGroup = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.subscribeServerConfig> =>
      tag !== WS_METHODS.subscribeServerConfig,
  ),
);

const session = (
  subject: string,
  scopes: ReadonlyArray<AuthEnvironmentScope> = [AuthOrchestrationReadScope],
): AuthenticatedSession => ({
  sessionId: AuthSessionId.make("session-1"),
  subject,
  method: "bearer-access-token",
  scopes,
});

const probe = (
  authenticated: AuthenticatedSession,
  appAuthorization: Layer.Layer<AppAuthorization>,
  handled: Array<string>,
) =>
  RpcTest.makeClient(group).pipe(
    Effect.provide(
      Layer.mergeAll(
        group.toLayerHandler(WS_METHODS.serverProbe, () =>
          Effect.sync(() => handled.push("probe")).pipe(Effect.as({})),
        ),
        AppRpcAuthorization.layer(authenticated).pipe(Layer.provide(appAuthorization)),
      ),
    ),
    Effect.flatMap((client) => client[WS_METHODS.serverProbe]({})),
  );

const recordingAuthorization = (calls: Array<string>) =>
  Layer.succeed(AppAuthorization)({
    authorizeRpc: (_session, method) => Effect.sync(() => calls.push(method)),
    filterShellItem: (_session, item) => Effect.succeedSome(item),
    authorizeHttp: () => Effect.void,
    mintEmbedToken: () => Effect.die("unused"),
  });

// The method allowlist alone decides server.probe, so no lookup may run.
const unused = () => Effect.die("unused");
const allowlistAuthorization = Layer.succeed(AppAuthorization)(
  AppAuthorizationLayer.makeWith({
    resolveAppForProject: unused,
    workspaceRootForProject: unused,
    projectIdForThread: unused,
    worktreePathForThread: unused,
    projectHasWorktree: unused,
    canonicalPath: unused,
    threadIdForAttachment: unused,
    projectIdForNote: unused,
    issueEmbedSession: unused,
    environmentId: Effect.die("unused"),
    embedOrigin: "http://127.0.0.1:3773",
  }),
);

describe("app RPC authorization", () => {
  it.effect("never consults app authorization for ordinary sessions", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const handled: Array<string> = [];
      expect(yield* probe(session("owner"), recordingAuthorization(calls), handled)).toEqual({});
      expect(calls).toEqual([]);
      expect(handled).toEqual(["probe"]);
    }).pipe(Effect.scoped),
  );

  it.effect("denies an app session a method outside its allowlist", () =>
    Effect.gen(function* () {
      // server.probe is on the embed list, so only the app credential is outside it here.
      const handled: Array<string> = [];
      const error = yield* probe(
        session("app:dev.example.app"),
        allowlistAuthorization,
        handled,
      ).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
      expect(handled).toEqual([]);
      expect(
        yield* probe(session("embed:dev.example.app:project-1"), allowlistAuthorization, handled),
      ).toEqual({});
    }).pipe(Effect.scoped),
  );

  it.effect("checks scopes before asking app authorization", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const handled: Array<string> = [];
      const error = yield* probe(
        session("app:dev.example.app", []),
        recordingAuthorization(calls),
        handled,
      ).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationReadScope,
      });
      expect(calls).toEqual([]);
      expect(handled).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("tells an app what failed, not where on the host", () =>
    Effect.gen(function* () {
      const failWith = (subject: string, failure: Effect.Effect<never, KeybindingsConfigError>) =>
        RpcTest.makeClient(configGroup).pipe(
          Effect.provide(
            Layer.mergeAll(
              configGroup.toLayerHandler(WS_METHODS.subscribeServerConfig, () =>
                Stream.fromEffect(failure),
              ),
              AppRpcAuthorization.layer(session(subject)).pipe(
                Layer.provide(recordingAuthorization([])),
              ),
            ),
          ),
          Effect.flatMap((client) =>
            client[WS_METHODS.subscribeServerConfig]({}).pipe(Stream.runDrain, Effect.exit),
          ),
        );
      const configPath = "/work/.lecturn/keybindings.json";
      const failure = new KeybindingsConfigError({
        configPath,
        detail: `cannot read ${configPath}`,
        cause: new Error(`EACCES: ${configPath}`),
      });
      const embed = "embed:dev.example.app:project-1";
      const shown = yield* failWith(embed, Effect.fail(failure));
      expect(Exit.isFailure(shown) && Cause.squash(shown.cause)).toEqual(
        new KeybindingsConfigError({
          configPath: "withheld",
          detail: "The host keeps the details.",
          cause: new Error("The host keeps the details."),
        }),
      );
      const whole = yield* failWith("owner", Effect.fail(failure));
      expect(Exit.isFailure(whole) && Cause.squash(whole.cause)).toMatchObject({ configPath });
      const defect = yield* failWith(embed, Effect.die(new Error(`Broken: ${configPath}`)));
      expect(String(Exit.isFailure(defect) && Cause.squash(defect.cause))).toBe(
        "Error: The server could not answer.",
      );
    }).pipe(Effect.scoped),
  );

  it("keeps the message an app's own call gets back", () => {
    const refused = new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make("command-1"),
      commandType: "message.dispatch",
      message: "This thread is archived.",
      detail: "This thread is archived.",
      cause: new Error("/work/state.sqlite"),
    });
    const shown = filterCallError(refused);
    expect(shown).toBeInstanceOf(OrchestrationV2DispatchCommandError);
    expect(shown).toMatchObject({ commandId: "command-1", message: "This thread is archived." });
    expect(shown).not.toHaveProperty("detail");
    // This one does not exist without a cause.
    const search = new OrchestrationV2SearchThreadError({ cause: refused.cause });
    for (const error of [shown, filterCallError(search)]) {
      expect(error.cause).toEqual(new Error("The host keeps the details."));
    }
  });

  it.effect("runs the call once app authorization allows it", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const handled: Array<string> = [];
      expect(
        yield* probe(session("app:dev.example.app"), recordingAuthorization(calls), handled),
      ).toEqual({});
      expect(calls).toEqual([WS_METHODS.serverProbe]);
      expect(handled).toEqual(["probe"]);
    }).pipe(Effect.scoped),
  );
});
