import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { ProjectCommands } from "../workspace/ProjectCommands.ts";
import { gitConfigEnv, type VcsProcess } from "./VcsProcess.ts";

/**
 * Whether Git starts the repository's own hooks for the calling work. "off" also refuses a push
 * from a repository that has a push hook, since such a hook can carry part of the push (Git LFS).
 */
export const RepositoryHooks = Context.Reference<"run" | "off">("lecturn/vcs/RepositoryHooks", {
  defaultValue: () => "run",
});

/**
 * Hooks are the project's own code, and an agent can write them in its checkout. So they run for
 * an agent's request only where the project's commands do.
 */
export const withRepositoryHooksFor = <R>(allowed: Effect.Effect<ProjectCommands, never, R>) =>
  Effect.provideServiceEffect(
    RepositoryHooks,
    Effect.map(allowed, (answer) => (answer === "permitted" ? "run" : "off")),
  );

/** Lists the hooks Git's configuration names, which newer Git starts beside the hook files. */
export const CONFIGURED_HOOKS_COMMAND = {
  args: ["config", "--null", "--name-only", "--get-regexp", "^hook\\..+\\.(command|event)$"],
  // Alone, `git config` reads only the file GIT_CONFIG names; other commands read them all.
  env: { GIT_CONFIG: undefined },
} as const;

export const parseConfiguredHooks = (stdout: string): ReadonlyArray<string> => [
  ...new Set(
    stdout
      .split("\0")
      .filter((key) => key !== "")
      .map((key) => key.slice("hook.".length, key.lastIndexOf("."))),
  ),
];

/** On the command line it wins over every configuration file. */
export const HOOK_FILES_OFF_ARGS = ["-c", "core.hooksPath=/dev/null"] as const;

/** `env` with the configured hooks turned off as well. */
export const withConfiguredHooksOff = (
  env: NodeJS.ProcessEnv,
  configured: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv => {
  const result = { ...env };
  for (const name of configured) {
    Object.assign(result, gitConfigEnv(result, `hook.${name}.enabled`, "false", platform));
  }
  return result;
};

/**
 * What a Git command run straight through `VcsProcess` needs to start no hook: `RepositoryHooks`
 * has no effect there. One read serves all commands of an operation in this repository.
 */
export const readHooksOff = (
  process: VcsProcess["Service"],
  cwd: string,
  platform: NodeJS.Platform,
) =>
  process
    .run({
      operation: "RepositoryHooks.readHooksOff",
      command: "git",
      cwd,
      args: ["-C", cwd, ...CONFIGURED_HOOKS_COMMAND.args],
      spawnCwd: globalThis.process.cwd(),
      env: CONFIGURED_HOOKS_COMMAND.env,
      allowNonZeroExit: true,
      outputMode: "error",
    })
    .pipe(
      Effect.map((result) => {
        // Git exits 1 when no key matches, and with another code where the operation's own commands
        // cannot read the configuration either and say so.
        const configured = result.exitCode === 0 ? parseConfiguredHooks(result.stdout) : [];
        const inherited = globalThis.process.env;
        const env = withConfiguredHooksOff(inherited, configured, platform);
        return {
          args: HOOK_FILES_OFF_ARGS,
          env: Object.fromEntries(
            Object.entries(env).filter(([name, value]) => inherited[name] !== value),
          ) as NodeJS.ProcessEnv,
        };
      }),
    );
