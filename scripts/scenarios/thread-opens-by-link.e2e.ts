import { expect } from "e2e";

import { test, WEB } from "./lecturn.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ lecturn, app, screen }) => {
    const project = await lecturn.project("demo");
    const thread = await lecturn.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await lecturn.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
