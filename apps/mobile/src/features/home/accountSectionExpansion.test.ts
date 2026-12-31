import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it, vi } from "vite-plus/test";

const saved = vi.hoisted((): Array<ReadonlyArray<string> | undefined> => []);

vi.mock("expo-secure-store", () => ({ getItemAsync: vi.fn(), setItemAsync: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../../lib/runtime", async () => {
  const MobilePreferences = await import("../../persistence/mobile-preferences");
  let stored = { collapsedProjectGroups: ["project:web"] as ReadonlyArray<string> };
  const savePatch = (patch: Partial<typeof stored>) =>
    Effect.sync(() => {
      stored = { ...stored, ...patch };
      saved.push(patch.collapsedProjectGroups);
      return stored;
    });
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.succeed(MobilePreferences.MobilePreferencesStore, {
      load: Effect.sync(() => stored),
      savePatch,
      update: (transform: (current: typeof stored) => Partial<typeof stored>) =>
        Effect.suspend(() => savePatch(transform(stored))),
    } as never),
  };
});

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import {
  setMobileProjectGroupCollapsed,
  toggleMobileAccountSection,
} from "./accountSectionExpansion";

it("saves every collapse, also two in one tick", async () => {
  const unmount = appAtomRegistry.mount(mobilePreferencesAtom);
  toggleMobileAccountSection("connect-account:work");
  setMobileProjectGroupCollapsed("project:api", true);
  await vi.waitFor(() =>
    expect(saved.at(-1)).toEqual(["project:web", "connect-account:work", "project:api"]),
  );
  unmount();
});
