import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { RevertPathList } from "./RevertPathList";

describe("RevertPathList", () => {
  beforeAll(() => {
    initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
  });

  it.each([
    {
      paths: ["a.txt"],
      truncated: false,
      shown: ["Deletes 1:", "a.txt"],
      hidden: ["…and more", "not complete"],
    },
    {
      paths: ["a.txt"],
      truncated: true,
      shown: ["a.txt", "…and more", "not complete"],
      hidden: [],
    },
    { paths: [], truncated: true, shown: ["not complete"], hidden: ["Deletes 1:"] },
  ])("says when the list of $paths is incomplete: $truncated", ({ shown, hidden, ...list }) => {
    const markup = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <RevertPathList title="Deletes 1:" {...list} />
      </GTProvider>,
    );
    for (const text of shown) expect(markup).toContain(text);
    for (const text of hidden) expect(markup).not.toContain(text);
  });

  it("shows nothing for a complete, empty list", () => {
    expect(renderToStaticMarkup(<RevertPathList title="Deletes 0:" paths={[]} />)).toBe("");
  });
});
