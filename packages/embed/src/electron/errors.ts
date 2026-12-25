import * as Schema from "effect/Schema";

export type EmbedViewErrorReason =
  | "debugger-unavailable"
  | "guest-gone"
  | "renderer-gone"
  | "stale-capture"
  | "capture-failed"
  | "load-failed"
  | "message-too-large"
  | "bridge-message-rejected"
  | "token-refresh-failed";

export class EmbedViewError extends Schema.TaggedError<EmbedViewError>()("EmbedViewError", {
  reason: Schema.Literals([
    "debugger-unavailable",
    "guest-gone",
    "renderer-gone",
    "stale-capture",
    "capture-failed",
    "load-failed",
    "message-too-large",
    "bridge-message-rejected",
    "token-refresh-failed",
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const isEmbedViewError = Schema.is(EmbedViewError);
