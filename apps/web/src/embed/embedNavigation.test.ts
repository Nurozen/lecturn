import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@lecturn/contracts";

import { embedNavigationTarget, embedThreadLocation } from "./embedNavigation";

const environmentId = EnvironmentId.make("env-1");
const threadRef = { environmentId, threadId: ThreadId.make("thread-2") };

describe("embed navigation", () => {
  it("keeps threads, folds the app's home and project pages into the project, and drops the rest", () => {
    expect(
      embedNavigationTarget({
        to: "/$environmentId/$threadId",
        params: { environmentId: "env-1", threadId: "thread-2" },
      }),
    ).toEqual({ kind: "thread", threadRef });
    expect(embedNavigationTarget({ to: "/" })).toEqual({ kind: "project" });
    expect(
      embedNavigationTarget({ to: "/projects/$projectKey", params: { projectKey: "k" } }),
    ).toEqual({ kind: "project" });
    expect(embedNavigationTarget({ to: "/draft/$draftId", params: { draftId: "d" } })).toBeNull();
    expect(embedNavigationTarget({ to: "/settings/providers" })).toBeNull();
    expect(embedNavigationTarget({ to: "/$environmentId/$threadId", params: {} })).toBeNull();
  });

  it("has a place only for threads of the embedded project", () => {
    const projectId = ProjectId.make("project-1");
    const presentation = { projectRef: { environmentId, projectId } };
    expect(embedThreadLocation(presentation, threadRef, projectId)).toEqual({
      to: "/embed/$environmentId/$projectId/$threadId",
      params: { environmentId, projectId, threadId: "thread-2" },
    });
    expect(embedThreadLocation(presentation, threadRef, ProjectId.make("project-2"))).toBeNull();
    expect(embedThreadLocation(presentation, threadRef, null)).toBeNull();
    const elsewhere = { ...threadRef, environmentId: EnvironmentId.make("env-2") };
    expect(embedThreadLocation(presentation, elsewhere, projectId)).toBeNull();
  });
});
