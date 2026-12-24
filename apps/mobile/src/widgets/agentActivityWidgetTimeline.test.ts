import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentId, ThreadId } from "@lecturn/contracts";
import type { RelayAgentActivityAggregateState } from "@lecturn/contracts/relay";

import {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  agentActivityWidgetTimeline,
  combineAgentActivityWidgetSources,
} from "./agentActivityWidgetTimeline";

const now = Date.parse("2026-10-18T10:00:00.000Z");

type Row = RelayAgentActivityAggregateState["activities"][number];

function row(phase: Row["phase"], status: string): Row {
  return {
    environmentId: "env-1" as EnvironmentId,
    threadId: `thread-${phase}` as ThreadId,
    projectTitle: "lecturn",
    threadTitle: `Thread ${phase}`,
    modelTitle: "GPT-5.5",
    phase,
    status,
    updatedAt: "2026-10-18T09:59:00.000Z",
    deepLink: `/threads/env-1/thread-${phase}`,
  };
}

function aggregate(activities: ReadonlyArray<Row>): RelayAgentActivityAggregateState {
  return {
    title: "Lecturn",
    subtitle: "Agent work in progress",
    activeCount: activities.length,
    updatedAt: "2026-10-18T09:59:00.000Z",
    activities,
  };
}

describe("agentActivityWidgetTimeline", () => {
  it("marks unfinished rows out of date once the widget can no longer vouch for them", () => {
    const timeline = agentActivityWidgetTimeline(
      {
        kind: "snapshot",
        aggregate: aggregate([row("running", "Working"), row("completed", "Done")]),
      },
      now,
    );

    expect(timeline.map((entry) => entry.date.getTime())).toEqual([
      now,
      now + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
    ]);
    expect(timeline[0]?.props.activities.map((entry) => entry.phase)).toEqual([
      "running",
      "completed",
    ]);
    expect(timeline[1]?.props.activities.map((entry) => [entry.phase, entry.status])).toEqual([
      ["stale", "Out of date"],
      ["completed", "Done"],
    ]);
  });

  it("keeps finished outcomes on a single entry", () => {
    const timeline = agentActivityWidgetTimeline(
      { kind: "snapshot", aggregate: aggregate([row("failed", "Failed")]) },
      now,
    );

    expect(timeline).toHaveLength(1);
    expect(timeline[0]?.props.activities[0]?.phase).toBe("failed");
  });
});

describe("combineAgentActivityWidgetSources", () => {
  it("lists every account's agents and links each row to its account", () => {
    const combined = combineAgentActivityWidgetSources([
      { kind: "snapshot", accountId: "user a", aggregate: aggregate([row("running", "Working")]) },
      { kind: "unavailable" },
      { kind: "snapshot", accountId: "user_b", aggregate: aggregate([row("failed", "Failed")]) },
    ]);

    expect(combined).toMatchObject({
      kind: "snapshot",
      aggregate: {
        activeCount: 2,
        activities: [
          { deepLink: "/threads/env-1/thread-running?accountId=user%20a" },
          { deepLink: "/threads/env-1/thread-failed?accountId=user_b" },
        ],
      },
    });
  });

  it.each([
    { kinds: [], expected: "signed-out" },
    { kinds: ["idle", "unavailable"], expected: "unavailable" },
    { kinds: ["idle", "unavailable", "loading"], expected: "loading" },
    { kinds: ["idle"], expected: "snapshot" },
  ] as const)("shows $expected for accounts $kinds without agents", ({ kinds, expected }) => {
    const sources = kinds.map((kind) =>
      kind === "idle" ? ({ kind: "snapshot", aggregate: null } as const) : { kind },
    );
    expect(combineAgentActivityWidgetSources(sources).kind).toBe(expected);
  });
});
