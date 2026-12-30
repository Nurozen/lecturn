import {
  AppsError,
  AssetWorkspaceAssetNotFoundError,
  AuthOrchestrationReadScope,
  AuthSessionId,
  type AuthEnvironmentScope,
  CommandId,
  KeybindingsConfigError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2SearchThreadError,
  ThreadId,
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
import { unavailable } from "./appsErrors.ts";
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
    const refusal = {
      _tag: "OrchestratorCommandRejectedError",
      cause: { _tag: "ThreadManagementThreadArchivedError" },
    };
    const refused = new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make("command-1"),
      commandType: "message.dispatch",
      message: "This thread is archived.",
      detail: "This thread is archived.",
      cause: refusal,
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

  it("words a failure of the host itself", () => {
    const failed = new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make("command-1"),
      commandType: "message.dispatch",
      message: "Could not open /work/other",
      cause: { _tag: "OrchestratorDispatchError", cause: new Error("Could not open /work/other") },
    });
    expect(filterCallError(failed).message).toBe("The server could not do this.");
    const unread = unavailable("Could not read the project")(new Error("/work/other is missing"));
    expect(unread.message).toBe("Could not read the project: /work/other is missing");
    expect(filterCallError(unread)).toEqual(
      new AppsError({ code: "unavailable", message: "Could not read the project." }),
    );
    const own = new AppsError({ code: "invalid", message: "Name a tool prefix." });
    expect(filterCallError(own)).toEqual(own);
  });

  it("leaves the host's folders out of a failed read's own words", () => {
    const failed = new OrchestrationV2GetShellSnapshotError({
      message: "Could not read '/work/other project/state.sqlite'.",
      cause: new Error("disk"),
    });
    expect(filterCallError(failed).message).toBe("Could not read 'withheld'.");
    // The app sent this folder itself.
    const own = new AppsError({ code: "invalid", message: "/work/rocket is not a usable folder." });
    expect(filterCallError(own)).toEqual(own);
  });

  it("says a file is missing without where it was looked for", () => {
    const resource = {
      _tag: "workspace-file" as const,
      threadId: ThreadId.make("thread-1"),
      path: "notes.md",
    };
    const missing = new AssetWorkspaceAssetNotFoundError({
      resource,
      checkedPath: "/work/other/notes.md",
    });
    expect(filterCallError(missing)).not.toHaveProperty("checkedPath");
    expect(filterCallError(missing)).toMatchObject({ resource });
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
