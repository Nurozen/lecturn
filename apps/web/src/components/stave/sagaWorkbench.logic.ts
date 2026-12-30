import {
  resolveProjectStatusIndicator,
  resolveThreadStatusPill,
  type ThreadStatusPill,
} from "../Sidebar.logic";
import type { SidebarThreadSummary } from "../../types";
import type {
  EnvironmentId,
  ProjectId,
  SagaWorkbenchRequirement,
  SagaWorkbenchStage,
  SagaWorkbenchWorkflow,
  SagaWorkbenchSnapshot,
} from "@lecturn/contracts";
import { msg } from "gt-react";
import type { EnvironmentConnectionPhase } from "@lecturn/client-runtime/connection";
import { sagaWorkbenchStageLabel } from "@lecturn/client-runtime/state/sagaWorkbench";
import type { MessageResolver } from "../../i18n/messages";
export const SAGA_VIEWS = ["board", "list", "dependencies", "activity", "settings"] as const;
export type SagaWorkbenchView = (typeof SAGA_VIEWS)[number];
/** `msg()` labels; resolve them where they render. */
export const SAGA_VIEW_LABELS: Record<SagaWorkbenchView, string> = {
  board: msg("Board", { $context: "saga workbench view, columns per workflow stage" }),
  list: msg("List", { $context: "saga workbench view" }),
  dependencies: msg("Dependencies", { $context: "saga workbench view" }),
  activity: msg("Activity", { $context: "saga workbench view" }),
  settings: msg("Settings", { $context: "saga workbench view" }),
};
export function parseSagaWorkbenchSearch(search: Record<string, unknown>): {
  view: SagaWorkbenchView;
  member?: string;
} {
  return {
    view: SAGA_VIEWS.find((view) => view === search.view) ?? "board",
    ...(typeof search.member === "string" && search.member.length > 0
      ? { member: search.member }
      : {}),
  };
}
export function sagaSummarySourceTarget(url: string, environmentId: EnvironmentId) {
  if (url.startsWith("lecturn:thread:") && url.length > "lecturn:thread:".length)
    return {
      kind: "thread" as const,
      environmentId,
      threadId: url.slice("lecturn:thread:".length),
    };
  if (/^https?:\/\//u.test(url)) return { kind: "external" as const, url };
  return { kind: "reference" as const, label: url };
}
export function sagaWorkflowLabel(
  workflow: SagaWorkbenchWorkflow | null,
  resolve: MessageResolver,
): string {
  if (!workflow) return resolve(msg("Unavailable"));
  if (workflow.evidenceState === "stale")
    return workflow.completedAt
      ? resolve(msg("Completion needs verification"))
      : resolve(msg("Evidence changed"));
  if (workflow.completedAt) return resolve(msg("Completed · last verified"));
  return sagaWorkbenchStageLabel(workflow.stage, resolve);
}

export function sagaStageCountLabel(
  stage: SagaWorkbenchStage,
  count: number,
  resolve: MessageResolver,
): string {
  switch (stage) {
    case "spec":
      return resolve(
        msg("{count} Spec", { count, $context: "count of saga spaces in this workflow stage" }),
      );
    case "plan":
      return resolve(
        msg("{count} Plan", { count, $context: "count of saga spaces in this workflow stage" }),
      );
    case "build":
      return resolve(
        msg("{count} Build", { count, $context: "count of saga spaces in this workflow stage" }),
      );
    case "review":
      return resolve(
        msg("{count} Review", { count, $context: "count of saga spaces in this workflow stage" }),
      );
    case "accept":
      return resolve(
        msg("{count} Accept", { count, $context: "count of saga spaces in this workflow stage" }),
      );
  }
}

export function sagaDisconnectedNotice(
  phase: EnvironmentConnectionPhase | undefined,
  resolve: MessageResolver,
): string {
  switch (phase) {
    case "available":
      return resolve(
        msg(
          "Environment available. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case "offline":
      return resolve(
        msg(
          "Environment offline. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case "connecting":
      return resolve(
        msg(
          "Environment connecting. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case "reconnecting":
      return resolve(
        msg(
          "Environment reconnecting. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case "connected":
      return resolve(
        msg(
          "Environment connected. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case "error":
      return resolve(
        msg(
          "Environment error. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case "unsupported":
      return resolve(
        msg(
          "Environment unsupported. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
    case undefined:
      return resolve(
        msg(
          "Environment unavailable. Displayed facts may be stale; workflow actions are unavailable until connected.",
        ),
      );
  }
}

export function sagaInactiveMemberNotice(state: string, resolve: MessageResolver): string {
  switch (state) {
    case "archived":
      return resolve(
        msg(
          "This space is archived. Showing saved workflow history. Restore it through Project Settings before refreshing evidence or changing its workflow.",
        ),
      );
    case "missing":
      return resolve(
        msg(
          "This space is missing. Showing saved workflow history. Restore it through Project Settings before refreshing evidence or changing its workflow.",
        ),
      );
    case "corrupt":
      return resolve(
        msg(
          "This space is corrupt. Showing saved workflow history. Restore it through Project Settings before refreshing evidence or changing its workflow.",
        ),
      );
    case "unknown":
      return resolve(
        msg(
          "This space is unknown. Showing saved workflow history. Restore it through Project Settings before refreshing evidence or changing its workflow.",
        ),
      );
    default:
      return resolve(
        msg(
          "This space is {state}. Showing saved workflow history. Restore it through Project Settings before refreshing evidence or changing its workflow.",
          { state },
        ),
      );
  }
}

/** `msg()` labels; resolve them where they render. */
export const SAGA_REQUIREMENT_KIND_LABELS: Record<SagaWorkbenchRequirement["kind"], string> = {
  "pull-request": msg("pull request", { $context: "kind of delivery requirement" }),
  "no-changes": msg("no changes", { $context: "kind of delivery requirement" }),
  unknown: msg("unknown", { $context: "kind of delivery requirement" }),
};
export const SAGA_LOCAL_CHANGES_LABELS: Record<SagaWorkbenchRequirement["localChanges"], string> = {
  clean: msg("Local: clean"),
  dirty: msg("Local: dirty"),
  unknown: msg("Local: unknown"),
};
export const SAGA_REQUIRED_CHECKS_LABELS: Record<
  SagaWorkbenchRequirement["requiredChecks"],
  string
> = {
  passing: msg("Required CI: passing"),
  pending: msg("Required CI: pending"),
  failing: msg("Required CI: failing"),
  none: msg("Required CI: none"),
  unknown: msg("Required CI: unknown"),
};

/** Reuse sidebar session/attention inference; workflow completion is a separate fact. */
export function sagaThreadActivity(thread: SagaActivityThread): SagaAgentActivity {
  return thread.archivedAt
    ? { kind: "idle", label: msg("Archived conversation") }
    : sagaAgentActivity(resolveThreadStatusPill({ thread }));
}

export function sagaProjectActivities(
  threads: readonly SagaActivityThread[],
  environmentId: EnvironmentId,
): ReadonlyMap<ProjectId, SagaAgentActivity> {
  const byProject = new Map<ProjectId, (ThreadStatusPill | null)[]>();
  for (const thread of threads) {
    if (thread.environmentId !== environmentId || thread.archivedAt) continue;
    const statuses = byProject.get(thread.projectId) ?? [];
    statuses.push(resolveThreadStatusPill({ thread }));
    byProject.set(thread.projectId, statuses);
  }
  return new Map(
    [...byProject].map(([projectId, statuses]) => [
      projectId,
      sagaAgentActivity(resolveProjectStatusIndicator(statuses)),
    ]),
  );
}

type SagaActivityThread = Parameters<typeof resolveThreadStatusPill>[0]["thread"] &
  Pick<SidebarThreadSummary, "environmentId" | "projectId" | "archivedAt">;
export interface SagaAgentActivity {
  readonly kind: "running" | "waiting" | "idle";
  /** A `msg()` label; resolve it where it renders. */
  readonly label: string;
}
export function sagaAgentActivity(status: ThreadStatusPill | null): SagaAgentActivity {
  switch (status?.kind) {
    case "pending-approval":
      return { kind: "waiting", label: msg("Waiting for human · approval") };
    case "awaiting-input":
      return { kind: "waiting", label: msg("Waiting for human · input") };
    case "plan-ready":
      return { kind: "waiting", label: msg("Waiting for human · plan ready") };
    case "working":
      return { kind: "running", label: msg("Running") };
    case "connecting":
      return { kind: "running", label: msg("Connecting") };
    // V2: background tasks still outstanding after the run settled.
    case "waiting":
      return { kind: "running", label: msg("Background tasks") };
    default:
      return { kind: "idle", label: msg("Idle") };
  }
}

export interface SagaStageDragGesture {
  readonly memberId: string;
  readonly identity: SagaWorkbenchWorkflow["identity"];
  readonly revision: number;
}

/** Snapshot primitives at pickup; live draggable data can change during a gesture. */
export function captureSagaStageDrag(
  member: SagaWorkbenchSnapshot["members"][number] | undefined,
): SagaStageDragGesture | null {
  return member?.workflow
    ? {
        memberId: member.id,
        identity: { ...member.workflow.identity },
        revision: member.workflow.revision,
      }
    : null;
}

/** Resolve the dragged member only if its incarnation and revision still match pickup. */
export function sagaStageDropInput(
  members: SagaWorkbenchSnapshot["members"],
  gesture: SagaStageDragGesture | null,
  targetStage: string,
  writable: boolean,
  requestId: string,
) {
  const member = members.find((item) => item.id === gesture?.memberId);
  const workflow = member?.workflow;
  const stage = ["spec", "plan", "build", "review", "accept"].find(
    (value) => value === targetStage,
  );
  if (
    !writable ||
    !gesture ||
    !member ||
    member.state !== "live" ||
    !workflow ||
    workflow.revision !== gesture.revision ||
    workflow.identity.projectId !== gesture.identity.projectId ||
    workflow.identity.workspaceRoot !== gesture.identity.workspaceRoot ||
    workflow.identity.spaceId !== gesture.identity.spaceId ||
    workflow.identity.createdAt !== gesture.identity.createdAt ||
    !stage ||
    workflow.automaticStage !== false ||
    workflow.stagePinned ||
    workflow.completedAt ||
    stage === workflow.stage
  )
    return null;
  return {
    identity: workflow.identity,
    expectedRevision: workflow.revision,
    requestId,
    stage: stage as SagaWorkbenchWorkflow["stage"],
  };
}

/** Attention on one conversation must not hide another conversation doing work. */
export function sagaRunningProjects(
  threads: readonly SagaActivityThread[],
  environmentId: EnvironmentId,
) {
  return new Set(
    threads
      .filter(
        (thread) =>
          thread.environmentId === environmentId &&
          !thread.archivedAt &&
          sagaThreadActivity(thread).kind === "running",
      )
      .map((thread) => thread.projectId),
  );
}
