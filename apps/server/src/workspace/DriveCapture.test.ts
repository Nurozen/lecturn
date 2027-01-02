// @effect-diagnostics nodeBuiltinImport:off globalConsoleInEffect:off - Capture-only, not for merge.
/* oxlint-disable lecturn/no-test-timeout-or-unreasoned-skip, lecturn/no-real-time-wait-in-tests -- Capture-only. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layerTest = WorkspaceEntries.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-drive-capture-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const run = (command: string, args: ReadonlyArray<string>, options: object = {}) => {
  const result = NodeChildProcess.spawnSync(command, [...args], { encoding: "utf8", ...options });
  return `${result.status} ${result.stdout}${result.stderr}`.trim().replaceAll(/\s+/gu, " ");
};
const show = (...values: ReadonlyArray<unknown>) =>
  console.log("CAPTURE", ...values.map((value) => JSON.stringify(value)));

it.layer(layerTest, { excludeTestServices: true })("a made-up project on a drive", (it) => {
  it.effect(
    "gives the same answers by every name of the drive",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "lecturn-drives-" });
        const project = NodePath.join(base, "project");
        for (const [file, text] of [
          [".gitignore", "ignored/\n"],
          ["src/note-one.ts", "shared text one\n"],
          ["src/note-two.ts", "shared text two\n"],
          ["new/note-new.ts", "shared text new\n"],
          ["ignored/note-ignored.ts", "shared text ignored\n"],
        ] as const) {
          NodeFS.mkdirSync(NodePath.dirname(NodePath.join(project, file)), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(project, file), text);
        }
        run("git", ["init"], { cwd: project });
        run("git", ["add", ".gitignore", "src"], { cwd: project });

        const names: Record<string, string> = { plain: project };
        if (NodePath.sep === "\\") {
          const share = base.replace(/^([a-z]):/iu, "\\\\localhost\\$1$");
          show("subst", run("subst", ["X:", base]));
          const root = share.split("\\").slice(0, 4).join("\\");
          show("net use", run("net", ["use", "Y:", root, "/persistent:no"]));
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              run("subst", ["X:", "/D"]);
              run("net", ["use", "Y:", "/delete", "/y"]);
            }),
          );
          names.network = `${share}\\project`;
          names.substituted = "X:\\project";
          names.mapped = `Y:${base.slice(2)}\\project`;
        }

        const entries = yield* WorkspaceEntries.WorkspaceEntries;
        const answers: Record<string, unknown> = {};
        for (const [name, cwd] of Object.entries(names)) {
          const real = NodeFS.realpathSync.native(cwd);
          show(name, "leads to", real);
          const ask = Effect.fn(function* () {
            const content = (query: string) =>
              entries
                .searchContents({
                  cwd,
                  query,
                  limit: 10,
                  caseSensitive: true,
                  wholeWord: false,
                  useRegex: false,
                })
                .pipe(Effect.map((found) => found.matches.map((match) => match.path).toSorted()));
            const text = (value: unknown) => String(value).slice(0, 400);
            return {
              names: text(
                yield* entries.search({ cwd, query: "note", limit: 10 }).pipe(
                  Effect.map((found) => found.entries.map((entry) => entry.path).toSorted()),
                  Effect.exit,
                ),
              ),
              list: text(
                yield* entries.list({ cwd }).pipe(
                  Effect.map((found) =>
                    found.entries
                      .map((entry) => `${entry.path}${entry.ignored === true ? " (ignored)" : ""}`)
                      .toSorted(),
                  ),
                  Effect.exit,
                ),
              ),
              contents: text(yield* Effect.exit(content("shared text"))),
            };
          });
          const first = yield* ask();
          yield* Effect.sleep("4 seconds");
          const later = yield* ask();
          answers[name] = { first, later };
          show(name, { first, later });

          // Git by the name that was asked for and by the real one, as another owner sees it.
          const asOther = (value: string) => ({
            ...process.env,
            GIT_TEST_ASSUME_DIFFERENT_OWNER: "1",
            // The machine itself may allow every folder.
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: NodePath.join(base, "no-such-config"),
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "safe.directory",
            GIT_CONFIG_VALUE_0: value,
          });
          const status = ["ls-files"];
          for (const folder of new Set([cwd, real])) {
            show(name, "git in", folder, run("git", status, { cwd: folder }));
            for (const safe of new Set(["none", cwd, real])) {
              const value = safe.replaceAll("\\", "/");
              show(name, "other owner, safe", value, "git in", folder, {
                answer: run("git", status, { cwd: folder, env: asOther(value) }).slice(0, 300),
              });
            }
          }
        }
        for (const answer of Object.values(answers)) expect(answer).toEqual(answers.plain);
      }),
    120_000,
  );
});
