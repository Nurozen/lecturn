import { describe, expect, it, vi } from "vite-plus/test";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@lecturn/contracts";
import { sendQuickSteerIntent, useQuickSteer, type SteerCommand } from "./useQuickSteer";

const mocks = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.start }));
vi.mock("../../state/threads", () => ({ threadEnvironment: { startTurn: {} } }));
// A thread left in plan mode before the removal.
vi.mock("../../state/entities", () => ({
  readThreadShell: () => ({
    archivedAt: null,
    runtimeMode: "approval-required",
    interactionMode: "plan",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  }),
}));

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
function command(text = "Please check CI", id = "original"): SteerCommand {
  return {
    commandId: CommandId.make(id),
    threadId: ThreadId.make("thread"),
    message: { messageId: MessageId.make(id), role: "user", text, attachments: [] },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt: "2026-09-13T00:00:00Z",
  };
}
const target = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

describe("durable quick steering", () => {
  it("reuses the entire persisted command after an ambiguous dispatch failure", async () => {
    const store = storage();
    const accepted: Array<SteerCommand> = [];
    await expect(
      sendQuickSteerIntent({
        ...target,
        storage: store,
        text: "Please check CI",
        createCommand: () => command(),
        send: async (input) => {
          accepted.push(input);
          throw new Error("connection lost after persistence");
        },
      }),
    ).rejects.toThrow("connection lost");
    expect(store.values.size).toBe(1);
    await sendQuickSteerIntent({
      ...target,
      storage: store,
      text: "Please check CI",
      createCommand: () => command("Please check CI", "different-id"),
      send: async (input) => {
        accepted.push(input);
      },
    });
    expect(accepted[1]).toEqual(accepted[0]);
    expect(store.values.size).toBe(0);
  });
  it("refuses edited text without dispatching or discarding the unconfirmed original", async () => {
    const store = storage();
    const sent: string[] = [];
    const send = async (input: SteerCommand) => {
      sent.push(input.message.text);
    };
    await expect(
      sendQuickSteerIntent({
        ...target,
        storage: store,
        text: "Please check CI",
        createCommand: () => command(),
        send: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow();
    const pending = [...store.values.entries()];
    await expect(
      sendQuickSteerIntent({
        ...target,
        storage: store,
        text: "Changed request",
        createCommand: () => command("Changed request", "new"),
        send,
      }),
    ).rejects.toThrow("Retry its original text to confirm it");
    expect(sent).toEqual([]);
    expect([...store.values.entries()]).toEqual(pending);
    await sendQuickSteerIntent({
      ...target,
      storage: store,
      text: "Please check CI",
      createCommand: () => command("Please check CI", "replacement-id"),
      send: async (input) => {
        expect(input.commandId).toBe("original");
        await send(input);
      },
    });
    expect(store.values.size).toBe(0);
    await sendQuickSteerIntent({
      ...target,
      storage: store,
      text: "Changed request",
      createCommand: () => command("Changed request", "new"),
      send,
    });
    expect(sent).toEqual(["Please check CI", "Changed request"]);
  });
  it("never dispatches an unpersisted command and isolates environments", async () => {
    let sent = 0;
    const store = storage();
    await expect(
      sendQuickSteerIntent({
        ...target,
        storage: {
          ...store,
          setItem: () => {
            throw new Error("full");
          },
        },
        text: "Please check CI",
        createCommand: () => command(),
        send: async () => {
          sent++;
        },
      }),
    ).rejects.toThrow("full");
    expect(sent).toBe(0);
    await expect(
      sendQuickSteerIntent({
        ...target,
        storage: store,
        text: "Please check CI",
        createCommand: () => command(),
        send: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow();
    await sendQuickSteerIntent({
      ...target,
      environmentId: EnvironmentId.make("other"),
      storage: store,
      text: "Please check CI",
      createCommand: () => command("Please check CI", "other"),
      send: async (input) => {
        expect(input.commandId).toBe("other");
      },
    });
    expect(store.values.size).toBe(1);
  });
  it("shares the outstanding receipt for concurrent retries", async () => {
    const store = storage();
    let release!: () => void;
    const receipt = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sends = 0;
    const input = {
      ...target,
      storage: store,
      text: "Please check CI",
      createCommand: () => command(),
      send: async () => {
        sends++;
        await receipt;
      },
    };
    const first = sendQuickSteerIntent(input);
    const second = sendQuickSteerIntent(input);
    expect(second).toBe(first);
    release();
    await Promise.all([first, second]);
    expect(sends).toBe(1);
  });
});

describe("steering from the PR view", () => {
  it("sends a thread left in plan mode in the default mode", async () => {
    const values = storage();
    vi.stubGlobal("window", { localStorage: values });
    mocks.start.mockResolvedValue({ _tag: "Success" });
    await useQuickSteer()(target.environmentId, target.threadId, "Please check CI");
    expect(mocks.start.mock.calls[0]?.[0].input).toMatchObject({
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    // A steer saved in plan mode before the removal goes out in the default mode too.
    const key = `lecturn:quick-steer:v1:${JSON.stringify([target.environmentId, target.threadId])}`;
    values.setItem(
      key,
      JSON.stringify({ ...command("Saved steer", "saved"), interactionMode: "plan" }),
    );
    await useQuickSteer()(target.environmentId, target.threadId, "Saved steer");
    expect(mocks.start.mock.calls[1]?.[0].input).toMatchObject({
      commandId: "saved",
      message: { messageId: "saved", text: "Saved steer" },
      interactionMode: "default",
    });
    vi.unstubAllGlobals();
  });
});
