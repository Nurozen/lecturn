import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

const storedLayer = (payload: string) =>
  MobilePreferences.layer.pipe(
    Layer.provide(
      Layer.succeed(
        MobileDatabase.MobileDatabase,
        MobileDatabase.MobileDatabase.of({
          loadPreferencesJson: Effect.succeedSome({ payload, updatedAt: 1 }),
          savePreferencesJson: () => Effect.void,
        } as unknown as MobileDatabase.MobileDatabase["Service"]),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        MobileSecureStorage.MobileSecureStorage,
        MobileSecureStorage.MobileSecureStorage.of({
          getItem: () => Effect.succeed(null),
          setItem: () => Effect.void,
          removeItem: () => Effect.void,
        }),
      ),
    ),
  );

describe("mobile preferences", () => {
  it.effect("loads preferences saved with the removed plan mode switch", () =>
    Effect.gen(function* () {
      const store = yield* MobilePreferences.MobilePreferencesStore;
      const loaded = yield* store.load;
      expect(loaded).not.toHaveProperty("planModeEnabled");
      expect(loaded).not.toHaveProperty("contextWindowMeterEnabled");
      expect(loaded.toolCallVisibility).toBe("showAll");
      expect(loaded.workingShelfEnabled).toBe(true);
    }).pipe(
      Effect.provide(
        storedLayer(
          JSON.stringify({
            planModeEnabled: true,
            contextWindowMeterEnabled: true,
            toolCallVisibility: "showAll",
            workingShelfEnabled: true,
          }),
        ),
      ),
    ),
  );
});
