import { AgentFeedbackKind, AgentFeedbackTrace, WORKFLOWS_AVAILABLE } from "@lecturn/contracts";
import { resolveLecturnMcpToolId } from "@lecturn/shared/lecturnMcpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "Lecturn tool name, `lecturn` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

/** What `lecturn_feedback` answers: the report, with only the size of what its trace attached. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `lecturn_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off: Lecturn has nobody to receive these reports. Open a GitHub issue instead.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `lecturn feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `lecturn feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "lecturn feedback cli";

/** Listed `lecturn` command paths a report may name. A CLI test keeps this in step with binCli. */
export const LECTURN_CLI_COMMANDS: ReadonlyArray<string> = [
  "lecturn",
  "lecturn help",
  "lecturn serve",
  "lecturn app",
  "lecturn pair",
  "lecturn auth",
  "lecturn auth connect-device",
  "lecturn auth connect-device approve",
  "lecturn auth connect-device list",
  "lecturn auth connect-device revoke",
  "lecturn auth pairing",
  "lecturn auth pairing create",
  "lecturn auth pairing list",
  "lecturn auth pairing revoke",
  "lecturn auth session",
  "lecturn auth session issue",
  "lecturn auth session list",
  "lecturn auth session revoke",
  "lecturn environment",
  "lecturn environment link",
  "lecturn environment list",
  "lecturn environment unlink",
  "lecturn browser",
  "lecturn browser setup",
  "lecturn project",
  "lecturn project add",
  "lecturn project remove",
  "lecturn project rename",
  "lecturn thread",
  "lecturn thread list",
  "lecturn thread start",
  "lecturn thread send",
  "lecturn thread show",
  // Offered only where the workflow engine is.
  ...(WORKFLOWS_AVAILABLE
    ? [
        "lecturn workflow",
        "lecturn workflow start",
        "lecturn workflow list",
        "lecturn workflow show",
        "lecturn workflow resume",
        "lecturn workflow cancel",
        "lecturn workflow signal",
        "lecturn workflow withdraw",
        "lecturn workflow questions",
        "lecturn workflow hooks",
        "lecturn workflow store",
        "lecturn workflow store list",
        "lecturn workflow store set",
        "lecturn workflow store delete",
      ]
    : []),
  "lecturn up",
  "lecturn status",
  "lecturn service",
  "lecturn service install",
  "lecturn service restart",
  "lecturn service uninstall",
  "lecturn service status",
  "lecturn service protect",
  "lecturn update",
  "lecturn install",
  "lecturn uninstall",
  "lecturn theme",
  "lecturn theme set",
  "lecturn theme clear",
  "lecturn theme show",
  "lecturn trace",
  "lecturn trace summary",
  "lecturn doctor",
  "lecturn policy",
  "lecturn policy show",
  "lecturn policy check",
  "lecturn policy templates",
  "lecturn policy settings",
  "lecturn triage",
  "lecturn connect",
  "lecturn connect link",
  "lecturn connect login",
  "lecturn connect logout",
  "lecturn connect publish",
  "lecturn connect status",
  "lecturn connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

export const FEEDBACK_SUBJECT_MESSAGE =
  "Set subject to the exact Lecturn tool name, the lecturn command, or `general`.";

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `lecturn-direct` for Lecturn tools it keeps out of Code Mode.
const LECTURN_PREFIX = /^(?:mcp__lecturn(?:[-_]direct)?__|lecturn(?:[-_]direct)?[.:/])/iu;

/** The bare name of a registered Lecturn tool however a provider prefixed it, else undefined. */
export const resolveLecturnToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveLecturnMcpToolId(name) ?? name.replace(LECTURN_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `lecturn-<thread>_`, underscores and all: the longest name wins.
  if (!/^lecturn-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/** The stored subject, or undefined when the value names no Lecturn tool, `lecturn` command, or `general`. */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (subject === "general" || LECTURN_CLI_COMMANDS.includes(subject)) return subject;
  return resolveLecturnToolName(subject, toolNames);
};
