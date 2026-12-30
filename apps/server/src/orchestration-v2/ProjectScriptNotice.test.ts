import {
  type OrchestrationV2DomainEvent,
  ProjectId,
  type ProjectScript,
  type RuntimeMode,
  ThreadId,
} from "@lecturn/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import type { ProjectCommands } from "../workspace/ProjectCommands.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { reportProjectScriptNotRun } from "./ProjectScriptNotice.ts";

const script: ProjectScript = {
  id: "down",
  name: "Down",
  command: "./down.sh",
  icon: "configure",
  runOnWorktreeCreate: false,
  runOnSettle: true,
};

const BY_HAND = "Run it by hand from the project actions";

it.effect.each([
  {
    who: "an agent's thread",
    reason: "agent-below-full-access",
    text: `an agent settled this thread, and for an agent the script runs only in Full access and outside Plan mode. ${BY_HAND}, or switch the agent's thread to Full access so that it runs the next time.`,
  },
  {
    who: "an agent's thread under an administrator's limit",
    reason: "agent-below-full-access",
    maxRuntimeMode: "auto",
    text: `an agent settled this thread, and for an agent the script runs only in Full access, which an administrator does not allow here. ${BY_HAND}.`,
  },
  {
    who: "an agent client outside Lecturn",
    reason: "agent-below-full-access",
    asker: "outside-agent",
    text: `an agent outside Lecturn settled this thread, and for an agent the script runs only when its own Lecturn thread is in Full access. ${BY_HAND}.`,
  },
  {
    who: "someone unknown",
    reason: "agent-below-full-access",
    asker: "unknown",
    text: `Lecturn could not tell who settled this thread, so it counts as an agent below Full access. ${BY_HAND}.`,
  },
  {
    who: "a linked environment",
    reason: "request-not-permitted",
    text: `this thread came from a linked environment that is paired without Full access. ${BY_HAND}, or pair that environment again with Full access so that it runs the next time.`,
  },
] satisfies ReadonlyArray<{
  who: string;
  reason: ProjectCommands;
  maxRuntimeMode?: RuntimeMode;
  asker?: "outside-agent" | "unknown";
  text: string;
}>)("names only ways that work after a settle by $who", (testCase) =>
  Effect.gen(function* () {
    const written: Array<OrchestrationV2DomainEvent> = [];
    const message = yield* reportProjectScriptNotRun({
      threadId: ThreadId.make("thread:settled"),
      trigger: "settle",
      reason: testCase.reason,
      ...(testCase.asker === undefined ? {} : { asker: testCase.asker }),
      worktreePath: "/worktrees/settled",
      project: { id: ProjectId.make("project:notice"), scripts: [script] },
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({}, {
            organization: "Example Corp",
            limits:
              testCase.maxRuntimeMode === undefined
                ? {}
                : { maxRuntimeMode: testCase.maxRuntimeMode },
          } as never),
          Layer.mock(EventSink.EventSinkV2)({
            write: ({ events }) => Effect.sync(() => (written.push(...events), [])),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getNextTurnItemOrdinal: () => Effect.succeed(1),
          }),
        ),
      ),
    );
    assert.equal(message, `The settle script "Down" did not run: ${testCase.text}`);
    assert.equal(written.length, 1);
  }),
);
