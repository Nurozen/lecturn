import type { RelayAgentActivityAggregateState } from "@lecturn/contracts/relay";

import type { AgentActivityProps } from "./AgentActivity";

// The widget only refreshes while the app is open, so after this long it stops
// claiming an agent is still working. Matches the Live Activity's stale date.
export const AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS = 10 * 60_000;

export type AgentActivityWidgetSource =
  | { readonly kind: "signed-out" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "snapshot";
      readonly aggregate: RelayAgentActivityAggregateState | null;
      /** The Lecturn Connect account the rows belong to; taps open the thread in that account. */
      readonly accountId?: string;
    };

/**
 * One widget serves every signed-in account, so it lists the agents of all of them.
 * With no agents, an account that is still loading or unreachable outranks "No active agents".
 */
export function combineAgentActivityWidgetSources(
  sources: ReadonlyArray<AgentActivityWidgetSource>,
): AgentActivityWidgetSource {
  const aggregates = sources.flatMap((source) =>
    source.kind === "snapshot" && source.aggregate
      ? [withAccountLinks(source.aggregate, source.accountId)]
      : [],
  );
  const [first] = aggregates;
  if (first) {
    return {
      kind: "snapshot",
      aggregate: {
        ...first,
        activeCount: aggregates.reduce((total, aggregate) => total + aggregate.activeCount, 0),
        updatedAt: aggregates.reduce(
          (latest, aggregate) => (aggregate.updatedAt > latest ? aggregate.updatedAt : latest),
          first.updatedAt,
        ),
        activities: aggregates.flatMap((aggregate) => aggregate.activities),
      },
    };
  }
  return (
    sources.find((source) => source.kind === "loading") ??
    sources.find((source) => source.kind === "unavailable") ??
    sources.find((source) => source.kind === "snapshot") ?? { kind: "signed-out" }
  );
}

function withAccountLinks(
  aggregate: RelayAgentActivityAggregateState,
  accountId: string | undefined,
): RelayAgentActivityAggregateState {
  if (!accountId) return aggregate;
  const query = `?accountId=${encodeURIComponent(accountId)}`;
  return {
    ...aggregate,
    activities: aggregate.activities.map((row) => ({
      ...row,
      deepLink: `${row.deepLink}${query}`,
    })),
  };
}

export function agentActivityWidgetTimeline(source: AgentActivityWidgetSource, now: number) {
  const updatedAt = new Date(now).toISOString();
  if (source.kind !== "snapshot" || !source.aggregate) {
    const props: AgentActivityProps = {
      title: "Lecturn",
      subtitle:
        source.kind === "signed-out"
          ? "Sign in to Lecturn Connect to see agents"
          : source.kind === "unavailable"
            ? "Couldn't reach Lecturn Connect"
            : source.kind === "loading"
              ? "Loading agents…"
              : "No active agents",
      activeCount: 0,
      updatedAt,
      activities: [],
    };
    return [{ date: new Date(now), props }];
  }

  const { aggregate } = source;
  const props: AgentActivityProps = {
    title: aggregate.title,
    subtitle: aggregate.subtitle,
    activeCount: aggregate.activeCount,
    updatedAt: aggregate.updatedAt,
    activities: aggregate.activities,
  };
  const hasInFlightRows = props.activities.some(
    (row) => row.phase !== "completed" && row.phase !== "failed",
  );
  if (!hasInFlightRows) {
    return [{ date: new Date(now), props }];
  }
  const staleProps: AgentActivityProps = {
    ...props,
    activities: props.activities.map((row) =>
      row.phase === "completed" || row.phase === "failed"
        ? row
        : { ...row, phase: "stale", status: "Out of date" },
    ),
  };
  return [
    { date: new Date(now), props },
    { date: new Date(now + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS), props: staleProps },
  ];
}
