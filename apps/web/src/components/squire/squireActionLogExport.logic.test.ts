import type { SquireId } from "@lecturn/contracts";
import { describe, expect, it } from "vite-plus/test";

import { squireActionLogFileName, squireActionLogPath } from "./squireActionLogExport.logic";

const id = "squire-1" as SquireId;

describe("action log export", () => {
  it("encodes the Squire id as one path segment", () => {
    expect(squireActionLogPath("a/b c" as SquireId)).toBe("/api/squire/a%2Fb%20c/action-log");
  });

  it("names the file after the Squire, falling back to its id", () => {
    expect(squireActionLogFileName({ id, name: "Release Captain!" })).toBe(
      "squire-release-captain-log.ndjson",
    );
    expect(squireActionLogFileName({ id, name: "???" })).toBe("squire-squire-1-log.ndjson");
  });
});
