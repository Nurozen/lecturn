import { assert, it } from "@effect/vitest";

import {
  repositoryPathFromRemoteUrl,
  transportSafeSourceControlErrorValue,
} from "./SourceControlProvider.ts";

it("removes URL credentials, query parameters, and fragments from error transport values", () => {
  assert.strictEqual(
    transportSafeSourceControlErrorValue(
      "https://user:secret@example.test/org/repo/pull/42?token=secret#discussion",
    ),
    "https://example.test/org/repo/pull/42",
  );
});

it.each([
  ["git@github.com:Nurozen/lecturn.git", "Nurozen/lecturn"],
  ["github.com:Nurozen/lecturn.git", "Nurozen/lecturn"],
  ["gitlab.com:Nurozen/platform/lecturn", "Nurozen/platform/lecturn"],
  ["https://github.com/Nurozen/lecturn.git", "Nurozen/lecturn"],
  ["https://github.com/Nurozen/lecturn.git?view=compact", "Nurozen/lecturn"],
  ["https://github.com/Nurozen/lecturn.git#section", "Nurozen/lecturn"],
  ["C:/repos/lecturn", null],
])("reads the repository path of %s", (remoteUrl, expected) => {
  assert.strictEqual(repositoryPathFromRemoteUrl(remoteUrl), expected);
});
