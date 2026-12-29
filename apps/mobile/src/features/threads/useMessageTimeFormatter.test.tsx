import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import moduleConfig from "../../../modules/lecturn-native-controls/expo-module.config.json" with { type: "json" };

// Android registers this module under its own name; asking for any other one throws on the phone.
const native = vi.hoisted(() => ({ registered: "", is24Hour: true }));
vi.mock("expo", () => ({
  requireNativeModule: (name: string) => {
    if (name !== native.registered) throw new Error(`Cannot find native module '${name}'`);
    return { is24HourFormat: () => native.is24Hour };
  },
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: "android" },
}));

import { useMessageTimeFormatter } from "./useMessageTimeFormatter";

function formatted(is24Hour: boolean) {
  native.is24Hour = is24Hour;
  let format: ((input: string) => string) | undefined;
  function Probe() {
    format = useMessageTimeFormatter();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return format!("2026-09-05T15:04:00");
}

it("reads the phone's clock setting from the native controls module the app registers", () => {
  const className = moduleConfig.android.modules
    .map((name) => name.split(".").at(-1)!)
    .find((name) => /NativeControlsModule$/.test(name))!;
  native.registered = className.replace(/Module$/, "");
  expect(formatted(true)).toContain("15:04");
  expect(formatted(false)).not.toContain("15:04");
});
