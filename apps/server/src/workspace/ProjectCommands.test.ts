import { describe, expect, it } from "@effect/vitest";
import {
  type OrchestrationV2LinkOrigin,
  type ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@lecturn/contracts";
import * as Effect from "effect/Effect";

import { projectCommandsForMessage } from "./ProjectCommands.ts";

const threadId = ThreadId.make("asked");
const senderThreadId = ThreadId.make("sender");
const limits = [undefined, ...RuntimeMode.literals];

const ask = (input: {
  readonly createdBy: "user" | "agent" | "system";
  readonly senderThreadId?: ThreadId;
  readonly mode: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly otherMode?: RuntimeMode;
  readonly deletedAt?: string;
  readonly limit?: RuntimeMode | undefined;
  readonly link?: OrchestrationV2LinkOrigin["access"];
  readonly unreadable?: boolean;
}) =>
  projectCommandsForMessage({
    linkOrigin:
      input.link === undefined
        ? undefined
        : ({ sessionId: "linked", label: "Laptop", access: input.link } as never),
    threadId,
    message: { createdBy: input.createdBy, senderThreadId: input.senderThreadId },
    readThread: (id) =>
      input.unreadable
        ? Effect.fail("unreadable")
        : Effect.succeed({
            runtimeMode:
              id === (input.senderThreadId ?? threadId)
                ? input.mode
                : (input.otherMode ?? "full-access"),
            interactionMode: input.interactionMode ?? "default",
            deletedAt: input.deletedAt ?? null,
          }),
    maxRuntimeMode: input.limit,
  });

describe("who may start the project's own code", () => {
  it.effect.each(RuntimeMode.literals.flatMap((mode) => limits.map((limit) => ({ mode, limit }))))(
    "an agent in $mode under the managed limit $limit",
    ({ mode, limit }) =>
      Effect.gen(function* () {
        const expected =
          mode === "full-access" && (limit === undefined || limit === "full-access")
            ? "permitted"
            : "agent-below-full-access";
        expect(yield* ask({ createdBy: "agent", mode, limit })).toBe(expected);
        // The sending thread's mode counts, not that of the thread it wrote to.
        expect(yield* ask({ createdBy: "agent", senderThreadId, mode, limit })).toBe(expected);
        const plan = { createdBy: "agent", mode, limit, interactionMode: "plan" } as const;
        expect(yield* ask(plan)).toBe("agent-below-full-access");
      }),
  );

  it.effect.each(
    (["user", "system"] as const).flatMap((createdBy) =>
      RuntimeMode.literals.flatMap((mode) => limits.map((limit) => ({ createdBy, mode, limit }))),
    ),
  )("a $createdBy in $mode under the managed limit $limit always may", (input) =>
    Effect.map(ask(input), (answer) => expect(answer).toBe("permitted")),
  );

  it.effect.each(
    (["user", "agent", "system"] as const).flatMap((createdBy) =>
      (["read-only", ...RuntimeMode.literals] as const).map((link) => ({ createdBy, link })),
    ),
  )("a $createdBy in a thread from a $link link", ({ createdBy, link }) =>
    Effect.map(ask({ createdBy, link, mode: "full-access" }), (answer) =>
      expect(answer).toBe(link === "full-access" ? "permitted" : "request-not-permitted"),
    ),
  );

  it.effect("an agent whose thread is deleted or cannot be read may not", () =>
    Effect.gen(function* () {
      const agent = { createdBy: "agent", mode: "full-access" } as const;
      expect(yield* ask({ ...agent, deletedAt: "2026-01-01" })).toBe("agent-below-full-access");
      expect(yield* ask({ ...agent, unreadable: true })).toBe("agent-below-full-access");
    }),
  );
});
