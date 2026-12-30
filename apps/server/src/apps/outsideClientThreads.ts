import type { ProjectId, SquireThreadMarker, ThreadId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { isSquireThread } from "../squire/squireThread.ts";

interface ThreadOwner {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly lineage: { readonly rootThreadId: ThreadId };
  readonly squire?: SquireThreadMarker | undefined;
}

/**
 * Whether a thread is Squire's or a connected app's, so neither its events nor its pages go to
 * clients signed in from outside: MCP event clients and linked environments. A subagent's thread
 * follows the thread at its root. A thread nobody can place is kept back too.
 */
export const isWithheldFromOutside = Effect.fnUntraced(
  function* <E>(
    thread: ThreadOwner,
    readRoot: (threadId: ThreadId) => Effect.Effect<Pick<ThreadOwner, "squire"> | null, E>,
  ) {
    if (isSquireThread(thread)) return true;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const project = yield* projects.get(thread.projectId, { includeDeleted: true });
    if (Option.isSome(project) && project.value.appBinding !== undefined) return true;
    const { rootThreadId } = thread.lineage;
    if (rootThreadId === thread.id) return false;
    const root = yield* readRoot(rootThreadId);
    return root !== null && isSquireThread(root);
  },
  (effect, thread) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not tell whose thread this is; keeping it from outside clients.", {
          threadId: thread.id,
          cause,
        }).pipe(Effect.as(true)),
      ),
    ),
);
