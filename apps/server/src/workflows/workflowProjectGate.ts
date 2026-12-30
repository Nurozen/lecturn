// Lecturn: workflows never work in Stave spaces, connected apps' projects or Squires. Agent steps
// and the forge ask here first; `ThreadLaunchService` asks again for a linked environment's steps.
import { ProjectId, type ThreadId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { LecturnOrchestrationHooks } from "../orchestration-v2/fork/LecturnOrchestrationHooks.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { isProjectPath, WorkflowAgentError } from "./WorkflowAgents.ts";
import { WorkflowForge, WorkflowForgeError } from "./WorkflowForge.ts";

/** Fails with the reason a workflow may not work in the project; an unknown one is refused too. */
export const make = Effect.gen(function* () {
  // Required, not `resolve`d: with no hooks every project would pass.
  const hooks = yield* LecturnOrchestrationHooks;
  const projects = yield* ProjectService.ProjectService;
  return Effect.fn("workflowProjectGate.admit")(function* (
    project: string,
    thread?: { readonly id: ThreadId; readonly worktreePath: string | null },
  ) {
    const found = yield* isProjectPath(project)
      ? projects.getByWorkspaceRoot(project)
      : projects.getById(ProjectId.make(project));
    if (Option.isNone(found)) {
      return yield* new WorkflowAgentError({
        reason: isProjectPath(project)
          ? `No project is registered at ${project}.`
          : `Project ${project} was not found.`,
      });
    }
    yield* hooks.beforeWorkflowUse({
      projectId: found.value.id,
      workspaceRoot: found.value.workspaceRoot,
      ...(thread === undefined ? {} : { threadId: thread.id }),
      ...(thread?.worktreePath == null ? {} : { folder: thread.worktreePath }),
    });
  });
});
type Admit = Effect.Success<typeof make>;

/** The forge, with every call asking about the project it names first. */
export const gatedForge = (
  forge: WorkflowForge["Service"],
  admit: Admit,
): WorkflowForge["Service"] => {
  const gated =
    <
      Subject extends { readonly project: string } | { readonly projectId: string },
      Rest extends ReadonlyArray<unknown>,
      A,
    >(
      call: (subject: Subject, ...rest: Rest) => Effect.Effect<A, WorkflowForgeError>,
    ) =>
    (subject: Subject, ...rest: Rest) =>
      admit("project" in subject ? subject.project : subject.projectId).pipe(
        Effect.mapError((error) => new WorkflowForgeError({ reason: error.message })),
        Effect.andThen(call(subject, ...rest)),
      );
  return WorkflowForge.of({
    issues: {
      list: gated(forge.issues.list),
      read: gated(forge.issues.read),
      comment: gated(forge.issues.comment),
      setState: gated(forge.issues.setState),
      create: gated(forge.issues.create),
    },
    pullRequests: {
      list: gated(forge.pullRequests.list),
      read: gated(forge.pullRequests.read),
      comment: gated(forge.pullRequests.comment),
      act: gated(forge.pullRequests.act),
    },
  });
};
