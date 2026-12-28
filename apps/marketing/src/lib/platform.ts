import { IOS_TESTFLIGHT_URL } from "./site";

export type Platform = { os: "mac" | "win" | "linux" | "ios" };

export function detectPlatform(userAgent: string, maxTouchPoints: number): Platform | null {
  // iOS user agents contain "Mac OS X", so this check comes first.
  if (/iPhone|iPad|iPod/i.test(userAgent)) return { os: "ios" };
  if (/Win/i.test(userAgent)) return { os: "win" };
  // iPadOS Safari sends a Mac user agent by default; only the touch screen
  // tells it apart from a Mac.
  if (/Mac/i.test(userAgent)) return { os: maxTouchPoints > 1 ? "ios" : "mac" };
  // Android has no published build, so it gets the Linux download.
  if (/Linux/i.test(userAgent)) return { os: "linux" };
  return null;
}

export function getMobileInstallUrl(platform: Platform): string | null {
  return platform.os === "ios" ? IOS_TESTFLIGHT_URL : null;
}
