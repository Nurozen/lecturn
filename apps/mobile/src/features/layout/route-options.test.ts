import { expect, it, vi } from "vite-plus/test";

const platform = vi.hoisted(() => ({ OS: "ios" as "ios" | "android" }));
vi.mock("react-native", () => ({ Platform: platform }));
vi.mock("../../native/glass-header-options", () => ({ GLASS_HEADER_OPTIONS: {} }));

import { sheetRoute } from "./route-options";

it("rounds sheets to Lecturn's 30 on iOS unless a route keeps the system radius", () => {
  expect(sheetRoute({ detent: 0.55 }).sheetCornerRadius).toBe(30);
  expect(sheetRoute({ detent: 0.6, iosSystemCorners: true }).sheetCornerRadius).toBeUndefined();
  platform.OS = "android";
  expect(sheetRoute({ detent: 0.55 }).sheetCornerRadius).toBe(28);
  expect(sheetRoute({ detent: 0.6, iosSystemCorners: true }).sheetCornerRadius).toBe(28);
});
