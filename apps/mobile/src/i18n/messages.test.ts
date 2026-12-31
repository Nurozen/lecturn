import { expect, it, vi } from "vite-plus/test";

import { m } from "./messages";

// patches/@generaltranslation__icu: each lookup crosses JNI on Android and every render formats again.
it("looks a locale up once, however often its messages are formatted", () => {
  const lookup = vi.spyOn(Intl.NumberFormat, "supportedLocalesOf");
  const text = "{count, plural, one {# file} other {# files}}";

  expect(m(text, { count: 1 })).toBe("1 file");
  lookup.mockClear();
  expect(m(text, { count: 2 })).toBe("2 files");
  expect(m("Delete {name}", { name: "notes.md" })).toBe("Delete notes.md");
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockRestore();
});
