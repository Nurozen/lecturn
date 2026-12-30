import { describe, expect, it } from "vite-plus/test";

import { cutText, truncate } from "./String.ts";

describe("truncate", () => {
  it("cuts by Unicode code point so emoji stay whole", () => {
    expect(truncate("👍👍👍", 5)).toBe("👍👍👍");
    expect(truncate("👍👍👍👍", 3)).toBe("👍👍👍...");
  });

  it("trims before measuring", () => {
    expect(truncate("  hello  ", 5)).toBe("hello");
  });
});

describe("cutText", () => {
  it("keeps the UTF-16 limit and drops an emoji the limit would halve", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("ab👍", 4)).toBe("ab👍");
    expect(cutText("ab👍", 3)).toBe("ab");
    expect(cutText("ab👍c", 4)).toBe("ab👍");
  });
});
