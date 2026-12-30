import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, IssueTrackerKind, ProjectId, ThreadId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  layer as layerHooks,
  LecturnHookRejectedError,
  LecturnOrchestrationHooks,
  type LecturnWorkflowUseInput,
} from "../orchestration-v2/fork/LecturnOrchestrationHooks.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkflowAgentThreads from "./WorkflowAgentThreads.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowForge from "./WorkflowForge.ts";
import { gatedForge, make } from "./workflowProjectGate.ts";

const space = { id: ProjectId.make("project-space"), workspaceRoot: "/spaces/one" };
const plain = { id: ProjectId.make("project-plain"), workspaceRoot: "/work/app" };
const reason = "Workflows are unavailable for Stave spaces.";

/** Every call that got through, over a registry that keeps workflows out of the space. */
const harness = () => {
  const reached: Array<string> = [];
  const asked: Array<LecturnWorkflowUseInput> = [];
  const reach = (what: string) => () =>
    Effect.sync(() => {
      reached.push(what);
      return undefined as never;
    });
  const hooks = Layer.effectDiscard(
    Effect.flatMap(LecturnOrchestrationHooks, (registry) =>
      registry.register({
        name: "test-stave",
        beforeWorkflowUse: (input) =>
          Effect.suspend(() => {
            asked.push(input);
            return input.workspaceRoot === space.workspaceRoot
              ? Effect.fail(
                  new LecturnHookRejectedError({
                    hook: "beforeWorkflowUse",
                    contribution: "test-stave",
                    reason,
                  }),
                )
              : Effect.void;
          }),
      }),
    ),
  ).pipe(Layer.provideMerge(layerHooks));
  const find = (match: (project: typeof space) => boolean) =>
    Effect.succeed(Option.fromUndefinedOr([space, plain].find(match)) as never);
  const projects = Layer.mock(ProjectService.ProjectService)({
    getById: (id) => find((project) => project.id === id),
    getByWorkspaceRoot: (root) => find((project) => project.workspaceRoot === root),
  });
  const forge = WorkflowForge.WorkflowForge.of({
    issues: {
      list: reach("issues.list"),
      read: reach("issues.read"),
      comment: reach("issues.comment"),
      setState: reach("issues.setState"),
      create: reach("issues.create"),
    },
    pullRequests: {
      list: reach("pullRequests.list"),
      read: reach("pullRequests.read"),
      comment: reach("pullRequests.comment"),
      act: reach("pullRequests.act"),
    },
  });
  return { reached, asked, reach, forge, layer: Layer.mergeAll(hooks, projects) };
};

it.effect("a workflow reaches no issue or pull request of a space, however it is named", () => {
  const { reached, forge, layer } = harness();
  return Effect.gen(function* () {
    const { issues, pullRequests } = gatedForge(forge, yield* make);
    const calls = (project: typeof space) => {
      const issue = {
        projectId: project.id,
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        scope: "me/app",
        key: "3",
      };
      const named = { project: project.workspaceRoot, url: "https://github.com/me/app/pull/7" };
      return [
        issues.list({ project: project.workspaceRoot }),
        issues.read(issue),
        issues.comment(issue, "Hello"),
        issues.setState(issue, "closed"),
        issues.create({ project: project.id, title: "New" }),
        pullRequests.list({ project: project.id }),
        pullRequests.read(named),
        pullRequests.comment(named, "Hello"),
        pullRequests.act(named, "merge"),
      ].map((call) => Effect.asVoid(call));
    };
    for (const call of calls(space)) assert.equal((yield* Effect.flip(call)).reason, reason);
    assert.deepStrictEqual(reached, []);
    for (const call of calls(plain)) yield* call;
    assert.equal(reached.length, 9);
    const lost = yield* issues.list({ project: "project-lost" }).pipe(Effect.flip);
    assert.equal(lost.reason, "Project project-lost was not found.");
    assert.equal(reached.length, 9);
  }).pipe(Effect.provide(layer));
});

it.effect("an agent step neither starts in a space nor continues a thread of one", () => {
  const { reached, asked, reach, forge, layer } = harness();
  const agents = WorkflowAgentThreads.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layer,
        NodeCrypto.layer,
        ServerSettings.layerTest(),
        Layer.succeed(WorkflowForge.WorkflowForge, forge),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed({
              id,
              projectId: space.id,
              deletedAt: null,
              worktreePath: "/worktrees/one",
            } as never),
          sendToThread: reach("send"),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({ launch: reach("launch") }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ThreadIssueService.ThreadIssueService)({}),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-a")),
        }),
        Layer.mock(PeerLinks.PeerLinks)({}),
        Layer.mock(PeerMcpClient.PeerMcpClient)({}),
      ),
    ),
  );
  const step = {
    key: "run-1/write/0",
    origin: { runId: "run-1", workflow: "fix", step: "write" },
    title: "fix: write",
    prompt: "Write the fix.",
    outputSchema: undefined,
    model: { instanceId: "codex", model: "gpt-5.4" },
    project: undefined,
    environment: undefined,
    thread: undefined,
  };
  return Effect.gen(function* () {
    const { start } = yield* WorkflowAgents;
    for (const where of [
      { project: space.workspaceRoot },
      { project: space.id },
      { thread: "thread-of-space" },
    ]) {
      assert.include((yield* Effect.flip(start({ ...step, ...where }))).reason, reason);
    }
    assert.deepStrictEqual(reached, []);
    // The continued thread is named too, so a Squire's own threads are told apart.
    assert.equal(asked.at(-1)?.threadId, ThreadId.make("thread-of-space"));
    assert.equal(asked.at(-1)?.folder, "/worktrees/one");
  }).pipe(Effect.provide(agents));
});
