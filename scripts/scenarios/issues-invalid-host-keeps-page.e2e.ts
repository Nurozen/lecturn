import { expect } from "e2e";

import { test, WEB } from "./lecturn.ts";

test(
  "An invalid host filter keeps the Issues page open",
  WEB,
  async ({ lecturn, app, browser }) => {
    await lecturn.project("demo");
    await lecturn.open("/issues?host=true");

    await app.screenshot("issues-invalid-host");
    await expect(browser.locator("h1")).toHaveText("Issues");
  },
);
