// @effect-diagnostics nodeBuiltinImport:off -- starts the real CLI with an IPC channel, as the service launcher does.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@lecturn/shared/HostProcess";
import * as NetService from "@lecturn/shared/Net";
import * as NodeSqliteClient from "@lecturn/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../package.json" with { type: "json" };
import { SERVICE_LAUNCHER_CONTEXT_ENV } from "../cloud/serviceProtocol.ts";
import { BUILD_MIGRATION_HEAD } from "../persistence/databaseMigrationHead.ts";
import { runMigrations } from "../persistence/Migrations.ts";

// Without the wait, macOS starts a refused server again every few seconds. Windows has no SIGTERM.
it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "stays up after refusing newer data for an older launcher, until SIGTERM",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-refused-server-" });
      const base = path.join(home, "base");
      yield* fs.makeDirectory(path.join(base, "userdata"), { recursive: true });
      yield* Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FromNewer')`;
      }).pipe(
        Effect.provide(
          NodeSqliteClient.layer({ filename: path.join(base, "userdata", "statev2.sqlite") }),
        ),
      );

      const refused = yield* Deferred.make<void>();
      const exited = yield* Deferred.make<number | null>();
      let output = "";
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const child = NodeChildProcess.spawn(
            process.execPath,
            [
              NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url)),
              "serve",
              "--host=127.0.0.1",
              `--port=${port}`,
              `--base-dir=${base}`,
            ],
            {
              cwd: home,
              env: {
                HOME: home,
                PATH: path.dirname(process.execPath),
                LECTURN_TELEMETRY_ENABLED: "false",
                [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({
                  protocol: 3,
                  childVersion: packageJson.version,
                }),
              },
              stdio: ["ignore", "pipe", "pipe", "ipc"],
            },
          );
          const onOutput = (chunk: Buffer) => {
            output += chunk.toString();
            if (output.includes("cannot use this data")) Deferred.doneUnsafe(refused, Effect.void);
          };
          child.stdout?.on("data", onOutput);
          child.stderr?.on("data", onOutput);
          child.once("exit", (code) => Deferred.doneUnsafe(exited, Effect.succeed(code)));
          return child;
        }),
        (child) =>
          Effect.sync(() => child.kill("SIGKILL")).pipe(Effect.andThen(Deferred.await(exited))),
      );

      yield* Effect.raceFirst(
        Deferred.await(refused),
        Deferred.await(exited).pipe(
          Effect.flatMap((code) =>
            Effect.die(new Error(`The server exited with ${code} before it refused:\n${output}`)),
          ),
        ),
      );
      // The wait itself is on the test clock in serviceLauncherClient.test.ts. Here a server that
      // does not wait exits right after its message, so two real seconds tell them apart.
      const early = yield* Deferred.await(exited).pipe(Effect.timeoutOption("2 seconds"));
      expect(Option.getOrUndefined(early), output).toBeUndefined();

      server.kill("SIGTERM");
      // 76 would mean that the wait ran out instead.
      expect(yield* Deferred.await(exited)).toBe(130);
    }).pipe(Effect.scoped, Effect.provide([NodeServices.layer, NetService.layer])),
);
