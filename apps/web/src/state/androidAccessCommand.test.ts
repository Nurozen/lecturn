import { afterEach, expect, it, vi } from "vite-plus/test";
import { runAtomCommand } from "@lecturn/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { withAndroidAccess, withAndroidAccessFor } from "./androidAccessCommand";
import { requireAndroidFullAccess } from "../lib/androidHostAccess";

vi.mock("../lib/androidHostAccess", () => ({ requireAndroidFullAccess: vi.fn() }));
afterEach(() => vi.resetAllMocks());
it("does not dispatch Full settings, creation or turns while native review is pending or canceled", async () => {
  const registry = AtomRegistry.make();
  try {
    for (const label of ["create", "import", "set-runtime-mode", "start-turn"]) {
      let cancel!: (error: Error) => void;
      vi.mocked(requireAndroidFullAccess).mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            cancel = reject;
          }),
      );
      const run = vi.fn(() => Effect.succeed("sent"));
      const command = withAndroidAccess({ label, run });
      const value = { input: { threadId: "thread", runtimeMode: "full-access" as const } };
      const pending = runAtomCommand(registry, command, value, { reportDefect: false });
      expect(run).not.toHaveBeenCalled();
      cancel(new Error("User canceled native confirmation"));
      expect((await pending)._tag).toBe("Failure");
      expect(run).not.toHaveBeenCalled();
    }
  } finally {
    registry.dispose();
  }
});
it("preserves the original command input and receipt after authorization", async () => {
  const registry = AtomRegistry.make();
  try {
    const receipt = { sequence: 1 };
    const run = vi.fn(() => Effect.succeed(receipt));
    const value = { input: { threadId: "thread" } };
    const result = await runAtomCommand(
      registry,
      withAndroidAccess({ label: "create", run }),
      value,
    );
    expect(result).toMatchObject({ _tag: "Success", value: receipt });
    expect(requireAndroidFullAccess).toHaveBeenCalledWith("thread", undefined);
    expect(run).toHaveBeenCalledExactlyOnceWith(registry, value);
  } finally {
    registry.dispose();
  }
});

it("checks the inherited fork mode against the V2 child thread while leaving its wire input unchanged", async () => {
  const registry = AtomRegistry.make();
  try {
    const run = vi.fn(() => Effect.succeed("forked"));
    const value = { input: { targetThreadId: "child", sourceThreadId: "parent" } };
    const command = withAndroidAccessFor(
      { label: "fork", run },
      (forked: typeof value) => forked.input.targetThreadId,
      () => "approval-required",
    );
    await runAtomCommand(registry, command, value);
    expect(requireAndroidFullAccess).toHaveBeenCalledWith("child", "approval-required");
    expect(run).toHaveBeenCalledExactlyOnceWith(registry, value);
    expect(value.input).not.toHaveProperty("runtimeMode");
  } finally {
    registry.dispose();
  }
});
