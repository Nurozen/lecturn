import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import {
  ChatAttachment,
  CommandId,
  MessageId,
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
  type EnvironmentId,
} from "@lecturn/contracts";
import * as Schema from "effect/Schema";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { newMessageId, randomUUID } from "../../lib/utils";
import { formatEnvironmentQueryError } from "../../state/query";
import { DEFAULT_INTERACTION_MODE } from "../../types";

/**
 * The persisted turn-start intent. Same fields as the V1 `thread.turn.start`
 * command it replaced, so intents saved before the V2 upgrade still decode.
 */
export const QuickSteerIntent = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
  }),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  createdAt: Schema.String,
});
export type SteerCommand = typeof QuickSteerIntent.Type;
type IntentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const decodeIntent = Schema.decodeUnknownSync(Schema.fromJsonString(QuickSteerIntent));
const encodeIntent = Schema.encodeSync(Schema.fromJsonString(QuickSteerIntent));
const inFlight = new Map<string, { text: string; promise: Promise<void> }>();

/** Keep the complete command until a receipt arrives, including across app reloads. */
export function sendQuickSteerIntent(input: {
  storage: IntentStorage;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  text: string;
  createCommand: () => SteerCommand;
  send: (command: SteerCommand) => Promise<void>;
}): Promise<void> {
  const key = `lecturn:quick-steer:v1:${JSON.stringify([input.environmentId, input.threadId])}`;
  const active = inFlight.get(key);
  if (active)
    return active.text === input.text
      ? active.promise
      : Promise.reject(
          new Error(
            m(
              msg(
                "The previous steering message is still being confirmed. Your edited draft has not been sent.",
              ),
            ),
          ),
        );
  const promise = Promise.resolve()
    .then(async () => {
      const saved = input.storage.getItem(key);
      const command = saved === null ? input.createCommand() : decodeIntent(saved);
      if (command.threadId !== input.threadId)
        throw new Error(
          m(msg("The saved steering message targets a different thread. It has not been sent.")),
        );
      if (command.message.text !== input.text) {
        throw new Error(
          m(
            msg(
              "The previous steering message is still unconfirmed. Retry its original text to confirm it before sending an edited draft. Neither message was sent by this attempt.",
            ),
          ),
        );
      }
      // Persist before touching the connection. A blocked/full store must not turn an ambiguous
      // websocket failure into a fresh command after a reload.
      if (saved === null) input.storage.setItem(key, encodeIntent(command));
      await input.send(command);
      input.storage.removeItem(key);
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, { text: input.text, promise });
  return promise;
}

/** A distinct message leaves the chat composer's unsent draft intact. */
export function useQuickSteer() {
  const start = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  return async (environmentId: EnvironmentId, threadId: ThreadId, text: string) => {
    if (!text.trim()) throw new Error(m(msg("Enter a steering message.")));
    if (text.length > 8000)
      throw new Error(m(msg("Steering messages are limited to 8,000 characters.")));
    await sendQuickSteerIntent({
      storage: window.localStorage,
      environmentId,
      threadId,
      text,
      createCommand: () => {
        const thread = readThreadShell({ environmentId, threadId });
        if (!thread || thread.archivedAt)
          throw new Error(m(msg("The managing thread is no longer available.")));
        return {
          commandId: CommandId.make(randomUUID()),
          threadId,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          // Plan mode is not offered: a steer moves a thread left in it to the default mode.
          interactionMode: DEFAULT_INTERACTION_MODE,
          createdAt: new Date().toISOString(),
        };
      },
      send: async (command) => {
        const result = await start({
          environmentId,
          input: {
            commandId: command.commandId,
            threadId: command.threadId,
            message: command.message,
            ...(command.modelSelection ? { modelSelection: command.modelSelection } : {}),
            runtimeMode: command.runtimeMode,
            // A steer saved in plan mode before the removal still sends in the default mode.
            interactionMode: DEFAULT_INTERACTION_MODE,
            createdAt: command.createdAt,
          },
        });
        if (result._tag === "Failure") throw new Error(formatEnvironmentQueryError(result.cause));
      },
    });
  };
}
