import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { ProjectCommands } from "../workspace/ProjectCommands.ts";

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
