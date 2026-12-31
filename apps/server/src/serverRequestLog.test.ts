// @effect-diagnostics nodeBuiltinImport:off -- resolves the real CLI entrypoint for a subprocess test.
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { defaultInstanceIdForDriver } from "@lecturn/contracts";
import * as NetService from "@lecturn/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { ASSET_ROUTE_PREFIX } from "./assets/AssetAccess.ts";
import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "./assets/AttachmentUpload.ts";
import { BUILT_IN_DRIVERS } from "./provider/builtInDrivers.ts";
import { WEBHOOK_ROUTE_PREFIX } from "./scheduledTasks/ScheduledTaskService.ts";

const SECRET = "secret-of-this-address";
const LAST_REQUEST = "/api/last-request-of-this-test";

// The whole server as `lecturn serve` starts it: http.test.ts covers the parts, but not that
// server.ts uses them.
it.live("logs and traces requests, but none whose address holds a secret", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-request-log-" });
    const base = path.join(home, "base");
    yield* fs.makeDirectory(path.join(base, "userdata"), { recursive: true });
    // No agent may start: it could read this machine's own sign-in.
    const providerInstances = Object.fromEntries(
      BUILT_IN_DRIVERS.map(({ driverKind }) => [
        defaultInstanceIdForDriver(driverKind),
        { driver: driverKind, enabled: false },
      ]),
    );
    yield* fs.writeFileString(
      path.join(base, "userdata/settings.json"),
      JSON.stringify({ providerInstances }),
    );

    const server = yield* spawner.spawn(
      ChildProcess.make(
        process.execPath,
        [
          NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url)),
          "serve",
          "--log-websocket-events",
          "--host=127.0.0.1",
          `--port=${port}`,
          `--base-dir=${base}`,
          home,
        ],
        {
          env: {
            HOME: home,
            USERPROFILE: home,
            PATH: path.dirname(process.execPath),
            LECTURN_TELEMETRY_ENABLED: "false",
            LECTURN_STAVE: "false",
            LECTURN_SQUIRE: "false",
          },
          extendEnv: false,
          stdin: "ignore",
          forceKillAfter: "10 seconds",
        },
      ),
    );
    const output: Array<string> = [];
    const ready = yield* Deferred.make<void>();
    const answeredLast = yield* Deferred.make<void>();
    yield* server.all.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        output.push(line);
        if (line.startsWith("Token:")) return Deferred.succeed(ready, undefined);
        return line.includes(LAST_REQUEST)
          ? Deferred.succeed(answeredLast, undefined)
          : Effect.void;
      }),
      Effect.forkScoped,
    );
    const stopped = server.exitCode.pipe(
      Effect.flatMap((code) =>
        Effect.die(new Error(`The server exited with ${code}:\n${output.join("\n")}`)),
      ),
    );
    yield* Effect.raceFirst(Deferred.await(ready), stopped);

    const client = yield* HttpClient.HttpClient;
    // A route hides the token of a request it answers. No route answers the DELETE.
    for (const [method, address] of [
      ["GET", `${ASSET_ROUTE_PREFIX}/${SECRET}/a.png`],
      ["DELETE", `${ASSET_ROUTE_PREFIX}/${SECRET}/a.png`],
      ["POST", `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/${SECRET}`],
      ["DELETE", `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/${SECRET}`],
      ["POST", `${WEBHOOK_ROUTE_PREFIX}/task-1/${SECRET}`],
      ["DELETE", `${WEBHOOK_ROUTE_PREFIX}/task-1/${SECRET}`],
      ["GET", LAST_REQUEST],
    ] as const) {
      yield* client.execute(HttpClientRequest.make(method)(`http://127.0.0.1:${port}${address}`));
    }
    yield* Effect.raceFirst(Deferred.await(answeredLast), stopped);
    // Stopping writes the last spans to the trace file.
    yield* server.kill();

    const logs = path.join(base, "userdata/logs");
    const files = (yield* fs.readDirectory(logs, { recursive: true })).filter((file) =>
      /\.(log|ndjson)/.test(file),
    );
    const written = yield* Effect.forEach(files, (file) =>
      fs.readFileString(path.join(logs, file)),
    );
    expect(written.join("\n"), "the trace file has the ordinary request").toContain(LAST_REQUEST);
    const lines = [...output, ...written.flatMap((text) => text.split("\n"))];
    expect(lines.filter((line) => line.includes(SECRET))).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provide([NodeServices.layer, NetService.layer, FetchHttpClient.layer]),
  ),
);
