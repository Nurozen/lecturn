import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OrchestrationV2Command, ProviderInstanceId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as IdAllocator from "@lecturn/provider-core/server/IdAllocator";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import { ORCHESTRATOR_REPLAY_FIXTURES } from "./fixtures/index.ts";
import { materializeFixtureInput } from "./fixtures/shared.ts";
import { readProviderReplayTranscript } from "@lecturn/provider-testing/replayTranscript";

const decodeCommand = Schema.decodeUnknownEffect(OrchestrationV2Command);
const isSessionUpdateReceiptFrame = Schema.is(
  Schema.Struct({
    kind: Schema.Literal("notification"),
    method: Schema.Literal("session/update"),
    params: Schema.Struct({ _meta: Schema.Struct({ eventId: Schema.String }) }),
  }),
);
const readTranscript = Effect.fn("readOrchestratorReplayContractTranscript")(function* (file: URL) {
  return yield* readProviderReplayTranscript(file);
}, Effect.provide(NodeServices.layer));

function assertUnique(values: ReadonlyArray<string>, label: string) {
  assert.deepEqual(new Set(values).size, values.length, `${label} must be unique`);
}

describe("orchestrator replay fixture contract", () => {
  it.effect(
    "defines one stable input and provider-specific replay/output contracts per scenario",
    () =>
      Effect.gen(function* () {
        assertUnique(
          ORCHESTRATOR_REPLAY_FIXTURES.map((fixture) => fixture.name),
          "fixture names",
        );

        for (const fixture of ORCHESTRATOR_REPLAY_FIXTURES) {
          assert.isAtLeast(fixture.providers.length, 1, `${fixture.name} must have providers`);
          assertUnique(
            fixture.providers.map((provider) => provider.driver),
            `${fixture.name} provider variants`,
          );

          for (const provider of fixture.providers) {
            const transcript = yield* readTranscript(provider.transcriptFile);
            const replayGateLabels = fixture
              .buildInput()
              .steps.flatMap((step) =>
                step.type === "release_replay_gate" ||
                step.type === "release_replay_gate_after_waiting"
                  ? [step.label]
                  : [],
              );
            const materialized = yield* materializeFixtureInput({
              scenario: fixture.name,
              fixtureInput: fixture.buildInput(),
              driver: provider.driver,
              modelSelection: provider.modelSelection,
            }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime);
            const firstCommand = materialized.commands[0];

            assert.equal(transcript.scenario, provider.recordedScenario ?? fixture.name);
            if (provider.driver === "acpRegistry") {
              assert.include(
                ["acpRegistry", "grok"],
                transcript.provider,
                "ACP Registry may retarget protocol-standard Grok ACP evidence",
              );
            } else {
              assert.equal(transcript.provider, provider.driver);
            }
            assert.equal(
              provider.modelSelection.instanceId,
              ProviderInstanceId.make(provider.driver),
            );
            assert.isDefined(materialized.projectionThreadIds[0]);
            assert.equal(firstCommand?.type, "thread.create");
            if (firstCommand?.type !== "thread.create") {
              throw new Error(`${fixture.name}/${provider.driver} must start with thread.create`);
            }
            assert.equal(firstCommand.threadId, materialized.projectionThreadIds[0]);
            const commandProducingSteps = fixture
              .buildInput()
              .steps.filter(
                (step) =>
                  step.type !== "advance_clock" &&
                  step.type !== "await_run_status" &&
                  step.type !== "finish_held_run" &&
                  step.type !== "capture_shell_snapshot" &&
                  step.type !== "release_replay_gate" &&
                  step.type !== "release_replay_gate_after_waiting",
              );
            // A fork step dispatches the fork and then its first message.
            const expectedCommands = commandProducingSteps.reduce(
              (count, step) => count + (step.type === "fork" ? 2 : 1),
              1,
            );
            assert.equal(
              materialized.commands.length,
              expectedCommands,
              `${fixture.name}/${provider.driver} commands`,
            );
            assert.isAtLeast(materialized.steps.length, materialized.commands.length);
            assert.equal(typeof provider.assertOutput, "function");
            for (const label of replayGateLabels) {
              assert.isTrue(
                transcript.entries.some(
                  (entry) => entry.type === "emit_inbound" && entry.label === label,
                ),
                `${fixture.name}/${provider.driver} replay gate ${label} must label an inbound frame`,
              );
            }
            for (const step of fixture.buildInput().steps) {
              if (step.type !== "finish_held_run" || step.afterReplayLabel === undefined) continue;
              const frames = transcript.entries.filter(
                (entry) => entry.type === "emit_inbound" && entry.label === step.afterReplayLabel,
              );
              assert.lengthOf(
                frames,
                1,
                `${fixture.name}/${provider.driver} finish barrier must name one inbound frame`,
              );
              const frame = frames[0];
              assert.isTrue(
                frame?.type === "emit_inbound" && isSessionUpdateReceiptFrame(frame.frame),
                `${fixture.name}/${provider.driver} finish barrier requires a session update event ID`,
              );
              if (frame?.type === "emit_inbound" && isSessionUpdateReceiptFrame(frame.frame)) {
                const eventId = frame.frame.params._meta.eventId;
                assert.lengthOf(
                  transcript.entries.filter(
                    (entry) =>
                      entry.type === "emit_inbound" &&
                      isSessionUpdateReceiptFrame(entry.frame) &&
                      entry.frame.params._meta.eventId === eventId,
                  ),
                  1,
                  `${fixture.name}/${provider.driver} finish barrier event ID must be unique`,
                );
              }
              assert.isTrue(
                materialized.steps.some(
                  (candidate) =>
                    candidate.type === "finish_held_run" &&
                    candidate.afterReplayLabel === step.afterReplayLabel,
                ),
              );
            }
            if (provider.transcriptEntriesThroughLabel !== undefined) {
              assert.isTrue(
                transcript.entries.some(
                  (entry) =>
                    entry.type === "emit_inbound" &&
                    entry.label === provider.transcriptEntriesThroughLabel,
                ),
                `${fixture.name}/${provider.driver} transcript slice must name an inbound frame`,
              );
            }

            assertUnique(
              materialized.commands.map((command) => command.commandId),
              `${fixture.name}/${provider.driver} command IDs`,
            );

            for (const command of materialized.commands) {
              yield* decodeCommand(command);
            }

            for (const command of materialized.commands) {
              assert.isTrue(
                materialized.steps.some(
                  (step) =>
                    (step.type === "dispatch" && step.command === command) ||
                    (step.type === "respond_to_next_runtime_request" &&
                      step.commandId === command.commandId),
                ),
                `${fixture.name}/${provider.driver} command ${command.commandId} must appear in the timeline`,
              );
            }
          }
        }
      }),
  );
});
