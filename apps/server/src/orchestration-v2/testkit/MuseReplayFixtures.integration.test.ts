import { assert, describe, it } from "@effect/vitest";
import type { ProviderReplayEntry, ProviderReplayTranscript } from "@lecturn/contracts";

import {
  materializeMuseReplayWorkspace,
  MuseOrchestratorReplayHarness,
} from "../Adapters/MuseAdapterV2.testkit.ts";
import {
  findReplayFixture,
  itRunsReplayFixtures,
  type ReplayFixtureCase,
  runReplayFixture,
} from "./ProviderReplayFixtures.ts";

const runMuseReplayFixture = (input: ReplayFixtureCase) =>
  runReplayFixture({
    ...input,
    harness: MuseOrchestratorReplayHarness,
    materializeWorkspace: materializeMuseReplayWorkspace,
  });

const SECOND_STAGE_COMMAND_ID = "01a11a6d-4759-7000-9d91-5e7fcfc6d4c5";

/** Lets the first approval of the recorded run ask for a second stage, as the SDK describes it. */
function withSecondStage(transcript: ProviderReplayTranscript): ProviderReplayTranscript {
  const labelled = (label: string) =>
    transcript.entries.findIndex((entry) => "label" in entry && entry.label === label);
  const requirement = (params: object) => ({
    ...(Reflect.get(params, "currentRequirementId") ?? Reflect.get(params, "requirementId")),
    sourceIndex: 1,
  });
  const changed = (
    label: string,
    key: "params" | "result",
    change: (fields: object) => object,
  ): ProviderReplayEntry => {
    const entry = transcript.entries[labelled(label)];
    if (entry?.type !== "emit_inbound" && entry?.type !== "expect_outbound")
      throw new Error(`The recorded run has no ${label}.`);
    const frame = entry.frame as object;
    const fields = Reflect.get(frame, key) as object;
    return {
      ...entry,
      frame: {
        ...frame,
        ...("id" in frame ? { id: 104 } : {}),
        [key]: { ...fields, ...change(fields) },
      },
    };
  };
  const after = labelled("response:approval/decide") + 1;
  const commandIds = (transcript.metadata as { readonly commandIds: string[][] }).commandIds;
  return {
    ...transcript,
    metadata: {
      ...(transcript.metadata as object),
      commandIds: commandIds.map((ids) => ids.toSpliced(4, 0, SECOND_STAGE_COMMAND_ID)),
    },
    entries: [
      ...transcript.entries.slice(0, after),
      changed("approval/updated", "params", (params) => ({
        currentRequirementId: requirement(params),
      })),
      changed("approval/decide", "params", (params) => ({
        requirementId: requirement(params),
        commandId: SECOND_STAGE_COMMAND_ID,
      })),
      changed("response:approval/decide", "result", () => ({
        commandId: SECOND_STAGE_COMMAND_ID,
      })),
      ...transcript.entries.slice(after),
    ],
  };
}

describe("Muse replay fixtures", () => {
  itRunsReplayFixtures("muse", runMuseReplayFixture);

  it.effect("shows an approval's second stage, which Muse asks under the answered id", () => {
    const fixture = findReplayFixture("muse_permission")!;
    const input = fixture.buildInput();
    return runMuseReplayFixture({
      fixtureName: fixture.name,
      driver: {
        ...fixture.providers[0]!,
        assertOutput: (result) => {
          const [approval] = result.domainEvents.flatMap((event) =>
            event.type === "runtime-request.updated" ? [event.payload] : [],
          );
          const shown = result.domainEvents.flatMap((event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "approval_request" &&
            event.payload.requestId === approval?.id
              ? [event.payload.status]
              : [],
          );
          assert.isAtLeast(shown.filter((status) => status === "waiting").length, 2);
          assert.equal(shown.at(-1), "completed");
        },
      },
      buildInput: () => ({
        ...input,
        steps: input.steps.toSpliced(2, 0, { type: "approve_next_runtime_request" }),
      }),
      transformTranscript: withSecondStage,
    });
  });
});
