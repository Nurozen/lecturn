import { useGT, useMessages } from "gt-react";
import {
  activityStateLabel,
  activityVisualPresentation,
  activityVisualColor,
  type ActivityVisualState,
} from "@lecturn/client-runtime/state/activityContext";
import type { PullRequestCheckStatus } from "@lecturn/contracts";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const stateColor = (state: ActivityVisualState) =>
  `light-dark(${activityVisualColor(state, "light")}, ${activityVisualColor(state, "dark")})`;

export function ActivityWatchFrame(props: { state: ActivityVisualState; children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [moving, setMoving] = useState(false);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- observes the frame's visibility, page visibility and reduced-motion preference to run the watch motion only while seen
  useEffect(() => {
    // Inactive frames never subscribe; the active subscription's cleanup
    // stops the motion when the state or element changes.
    if (!element || !["active", "attention"].includes(props.state)) return;
    let visible = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setMoving(visible && !document.hidden && !reduced.matches);
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting === true;
      sync();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduced.removeEventListener("change", sync);
      setMoving(false);
    };
  }, [element, props.state]);
  return (
    <article
      ref={setElement}
      className="lecturn-watch-activity space-y-3 rounded-xl border p-3 text-sm"
      data-activity-state={props.state}
      data-moving={moving && ["active", "attention"].includes(props.state)}
      style={{ "--watch-state-color": stateColor(props.state) } as CSSProperties}
    >
      {props.children}
    </article>
  );
}

export function ActivityWatchState({
  state,
  detail,
}: {
  state: ActivityVisualState;
  detail: string;
}) {
  const label = activityStateLabel(state, useMessages());
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label={`${label}: ${detail}`}
            className="lecturn-watch-state inline-flex size-6 shrink-0 items-center justify-center rounded-full text-base font-semibold"
            style={{ color: stateColor(state) }}
          />
        }
      >
        <span aria-hidden>{activityVisualPresentation[state].glyph}</span>
      </TooltipTrigger>
      <TooltipPopup>
        {label} · {detail}
      </TooltipPopup>
    </Tooltip>
  );
}

const CHECK_STATES = [
  { key: "failure", color: stateColor("failed") },
  { key: "action-required", color: stateColor("attention") },
  { key: "pending", color: stateColor("active") },
  { key: "success", color: stateColor("complete") },
  { key: "other", color: stateColor("idle") },
] as const;

function checkGroupLabel(
  key: (typeof CHECK_STATES)[number]["key"],
  count: number,
  gt: ReturnType<typeof useGT>,
): string {
  switch (key) {
    case "failure":
      return gt("{count} failed", { count, $context: "CI jobs" });
    case "action-required":
      return gt("{count, plural, one {{count} needs attention} other {{count} need attention}}", {
        count,
        $context: "CI jobs",
      });
    case "pending":
      return gt("{count} running or queued", { count, $context: "CI jobs" });
    case "success":
      return gt("{count} passed", { count, $context: "CI jobs" });
    case "other":
      return gt("{count} skipped, neutral or cancelled", { count, $context: "CI jobs" });
  }
}

export function ActivityCheckBar({
  checks,
}: {
  checks: readonly { status: PullRequestCheckStatus }[];
}) {
  const gt = useGT();
  const counts = CHECK_STATES.map((group) => {
    const count = checks.filter((check) =>
      group.key === "other"
        ? !["failure", "action-required", "pending", "success"].includes(check.status)
        : check.status === group.key,
    ).length;
    return { ...group, count, label: checkGroupLabel(group.key, count, gt) };
  }).filter((group) => group.count > 0);
  if (checks.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div
        role="img"
        aria-label={gt("CI: {summary}", {
          summary: counts.map((group) => group.label).join(", "),
        })}
        className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-muted/30"
      >
        {counts.map((group) => (
          <span key={group.key} style={{ flexGrow: group.count, backgroundColor: group.color }} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
        {counts.map((group) => (
          <Tooltip key={group.key}>
            <TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  aria-label={group.label}
                  className="inline-flex items-center gap-1.5 rounded"
                />
              }
            >
              <span
                aria-hidden
                className="size-1.5 rounded-full"
                style={{ backgroundColor: group.color }}
              />
              {group.count}
            </TooltipTrigger>
            <TooltipPopup>{group.label}</TooltipPopup>
          </Tooltip>
        ))}
        <span className="ml-auto text-muted-foreground">
          {gt("{count, plural, one {{count} job} other {{count} jobs}}", {
            count: checks.length,
            $context: "CI jobs",
          })}
        </span>
      </div>
    </div>
  );
}
