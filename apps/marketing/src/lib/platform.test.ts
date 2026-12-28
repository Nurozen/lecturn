import { expect, it } from "vite-plus/test";

import { detectPlatform, getMobileInstallUrl } from "./platform";
import { IOS_TESTFLIGHT_URL } from "./site";

it.each([
  {
    // No Android build is published; the user agent also contains "Linux".
    name: "Android",
    userAgent:
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36",
    maxTouchPoints: 5,
    os: "linux",
    installUrl: null,
  },
  {
    name: "iPhone",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1",
    maxTouchPoints: 5,
    os: "ios",
    installUrl: IOS_TESTFLIGHT_URL,
  },
  {
    // iPad Safari sends a desktop Mac user agent by default.
    name: "iPad with a desktop user agent",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
    maxTouchPoints: 5,
    os: "ios",
    installUrl: IOS_TESTFLIGHT_URL,
  },
  {
    name: "macOS",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
    maxTouchPoints: 0,
    os: "mac",
    installUrl: null,
  },
])("$name visitors get the $os download", ({ userAgent, maxTouchPoints, os, installUrl }) => {
  const platform = detectPlatform(userAgent, maxTouchPoints);
  expect(platform?.os).toBe(os);
  expect(platform && getMobileInstallUrl(platform)).toBe(installUrl);
});
