import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { EnvironmentThreadShell } from "@lecturn/client-runtime/state/shell";

/**
 * Lecturn: every control the thread route renders or wires (ThreadRouteScreen, ThreadHeader,
 * ThreadDetailScreen, ThreadComposer, ThreadFeed), for its `controls` allowlist. Absent
 * `controls` keeps today's screen; a set shows only what it lists. A control those files gain
 * upstream must join this list and be read where it renders, or a Squire thread shows it.
 */
export type ThreadRouteControl =
  // Allowed on a Squire's home thread.
  | "copy"
  /** Work log rows, work groups, and turn folds. */
  | "expand"
  | "load-earlier"
  | "image-preview"
  | "mcp-app-actions"
  /** Typing, on-device dictation, and the composer's mention and skill menus. */
  | "composer-text"
  | "send"
  | "stop"
  /** The menu entry for a Squire's pause, scope, and rules. */
  | "squire-details"
  // Denied there.
  /** Dictation sent to the environment Voice settings chose; without it the mic stays on-device. */
  | "environment-dictation"
  /** The thread bar's "Thread actions" menu. */
  | "thread-actions"
  | "decisions"
  | "squire-tracking"
  /** Fork thread, in the "Thread actions" menu. */
  | "fork"
  | "fork-from-response"
  /** Quoting a reply into the composer. */
  | "cite"
  /** Resume and Clear on a provider goal. */
  | "goal"
  /** The sheet that signs in to an MCP server from its notice. */
  | "mcp-sign-in"
  /** An agent's request to send product feedback. */
  | "feedback"
  | "edit-pending-message"
  /** The thread bar's git menu (with Review changes) and the git inspector. */
  | "git"
  | "merge-back"
  | "terminal"
  /** The files inspector and the inspector pane toggle. */
  | "files"
  | "project-scripts"
  /** The model and reasoning settings row, and its "Model unavailable" prompt. */
  | "model-picker"
  | "runtime-mode"
  /** Attach buttons and pasted images or files. */
  | "attachments"
  | "compact"
  | "usage-limits"
  | "contextual"
  /** The queue sheet, Resume queue, and editing a queued run. */
  | "queued-runs"
  /** Closing a question without an answer. */
  | "dismiss-question"
  /** Opening an issue link in the app; without it the link goes to the browser. */
  | "issue-links"
  | "agents"
  /** Device and browser previews, and localhost links opened through the tunnel. */
  | "previews"
  | "artifact-templates"
  | "unsettle"
  /** Scroll to end. */
  | "timeline-navigation";

export type ThreadRouteControls = ReadonlySet<ThreadRouteControl>;

export const SQUIRE_THREAD_CONTROLS: ThreadRouteControls = new Set<ThreadRouteControl>([
  "copy",
  "expand",
  "load-earlier",
  "image-preview",
  "mcp-app-actions",
  "composer-text",
  "send",
  "stop",
  "squire-details",
]);

export function allowsThreadRouteControl(
  controls: ThreadRouteControls | undefined,
  control: ThreadRouteControl,
): boolean {
  return controls === undefined || controls.has(control);
}

/**
 * A Squire's home thread gets the Squire set however it was reached (the Squire screen's Chat,
 * a link, the thread list on an old client), so no route can show a control the server
 * refuses there. Probes and every other thread keep today's screen, as does a home thread on
 * an environment with the Squire switch off, where it lists as an ordinary thread.
 */
export function resolveThreadRouteControls(input: {
  readonly squire: EnvironmentThreadShell["squire"];
  readonly squireSupported: boolean;
}): ThreadRouteControls | undefined {
  return input.squire?.role === "home" && input.squireSupported
    ? SQUIRE_THREAD_CONTROLS
    : undefined;
}

/**
 * Whether the mic stays on the device: where environment dictation is denied, and on a home
 * thread until its environment's config says whether Squires are on there.
 */
export function dictationStaysOnDevice(input: {
  readonly controls: ThreadRouteControls | undefined;
  readonly squire: EnvironmentThreadShell["squire"];
  readonly configKnown: boolean;
}): boolean {
  return (
    !allowsThreadRouteControl(input.controls, "environment-dictation") ||
    (input.squire?.role === "home" && !input.configKnown)
  );
}

export type ThreadRouteHeaderAction =
  | { readonly kind: "decisions"; readonly label: string }
  | { readonly kind: "fork"; readonly label: string }
  | { readonly kind: "squire-details"; readonly label: string; readonly squireId: string }
  | {
      readonly kind: "track" | "untrack";
      readonly label: string;
      readonly squireId: string;
    };

/**
 * The thread the route shows: draft model and access over the shell. The mode stays the
 * server's, so a thread left in plan mode still says so; every send uses the default mode.
 */
export function threadWithDraftSettings(
  thread: EnvironmentThreadShell,
  draft: {
    readonly modelSelection: EnvironmentThreadShell["modelSelection"] | null | undefined;
    readonly runtimeMode: EnvironmentThreadShell["runtimeMode"] | null | undefined;
  },
): EnvironmentThreadShell {
  return {
    ...thread,
    modelSelection: draft.modelSelection ?? thread.modelSelection,
    runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
  };
}

/** "Plan mode" for a thread the server still has in plan mode; nothing for any other. */
export function threadModeLabels(
  thread: Pick<EnvironmentThreadShell, "interactionMode">,
  resolve: MessageResolver,
): ReadonlyArray<string> {
  return thread.interactionMode === "plan" ? [resolve(msg("Plan mode"))] : [];
}

/** The thread actions both platforms offer, in menu order, less what `controls` leaves out. */
/**
 * The Squire whose home this thread is, as plain hook arguments (both null otherwise), so the
 * route screen calls its entry hook without optional chains React Compiler cannot lower.
 */
export function homeSquireRef(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "squire"> | null,
): {
  readonly environmentId: EnvironmentThreadShell["environmentId"] | null;
  readonly squireId: NonNullable<EnvironmentThreadShell["squire"]>["squireId"] | null;
} {
  const marker = thread === null ? undefined : thread.squire;
  if (thread === null || marker === undefined || marker.role !== "home") {
    return { environmentId: null, squireId: null };
  }
  return { environmentId: thread.environmentId, squireId: marker.squireId };
}

export function threadRouteHeaderActions(
  input: {
    readonly controls: ThreadRouteControls | undefined;
    readonly decisionsSupported: boolean;
    readonly forkSupported: boolean;
    /** The Squire whose chat this is; null on any other thread. */
    readonly homeSquireId: string | null;
    readonly tracking: ReadonlyArray<{
      readonly kind: "track" | "untrack";
      readonly label: string;
      readonly squireId: string;
    }>;
  },
  resolve: MessageResolver,
): ReadonlyArray<ThreadRouteHeaderAction> {
  const allows = (control: ThreadRouteControl) => allowsThreadRouteControl(input.controls, control);
  const details: ReadonlyArray<ThreadRouteHeaderAction> =
    input.homeSquireId !== null && allows("squire-details")
      ? [
          {
            kind: "squire-details",
            label: resolve(msg("Squire details")),
            squireId: input.homeSquireId,
          },
        ]
      : [];
  if (!allows("thread-actions")) return details;
  return [
    ...details,
    ...(input.decisionsSupported && allows("decisions")
      ? [
          {
            kind: "decisions" as const,
            label: resolve(
              msg("Decisions", { $context: "screen title, recorded project decisions" }),
            ),
          },
        ]
      : []),
    ...(input.forkSupported && allows("fork")
      ? [{ kind: "fork" as const, label: resolve(msg("Fork thread")) }]
      : []),
    ...(allows("squire-tracking") ? input.tracking : []),
  ];
}

/**
 * Lecturn: a Squire's home thread prompts with what it is for, as the web composer does.
 * Null is any other thread, or a Squire the snapshot does not list yet.
 */
export function squireComposerPlaceholder(
  squire: { readonly name: string; readonly role: "lead" | "squire" } | null,
  resolve: MessageResolver,
): string | null {
  if (squire === null) return null;
  return squire.role === "lead"
    ? resolve(msg("Ask the Lead to route a task or check on your Squires…"))
    : resolve(msg("Ask {name} about anything it watches…", { name: squire.name }));
}
