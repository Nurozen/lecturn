import {
  EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  ProjectId,
  RuntimeRequestId,
  TurnItemId,
} from "@lecturn/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { EmbedPresentationContext } from "../../embed/EmbedPresentationContext";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import type { TurnItemSource } from "./timelineRowContext";
import { V2ItemInspector } from "./V2ItemInspector";

const environmentId = EnvironmentId.make("env-1");
const REASON = "Publishing needs the registry.";

const approvalRow = (): OrchestrationV2ProjectedTurnItem => {
  const source = makeStreamingTimelineFixture().visibleTurnItems[4]!;
  return {
    ...source,
    item: {
      ...source.item,
      id: TurnItemId.make("approval-1"),
      type: "approval_request",
      status: "completed",
      requestId: RuntimeRequestId.make("request-1"),
      requestKind: "command",
      prompt: "npm publish",
      reason: REASON,
    } as OrchestrationV2ProjectedTurnItem["item"],
  };
};

it("shows an answered approval's operation and why the agent asked", async () => {
  await using screen = await render(
    <V2ItemInspector projectedItem={approvalRow()} environmentId={environmentId} />,
  );
  await expect.element(screen.getByText("npm publish")).toBeVisible();
  await expect.element(screen.getByText(REASON)).toBeVisible();
});

it("shows the operation alone in an embed and in a thread read from elsewhere", async () => {
  const source: TurnItemSource = {
    detail: () => Atom.make(AsyncResult.initial<never, never>()),
  } as never;
  const presentation = { projectRef: { environmentId, projectId: ProjectId.make("project-1") } };
  await using screen = await render(
    <>
      <EmbedPresentationContext value={presentation}>
        <V2ItemInspector projectedItem={approvalRow()} environmentId={environmentId} />
      </EmbedPresentationContext>
      <V2ItemInspector
        projectedItem={approvalRow()}
        environmentId={environmentId}
        source={source}
      />
    </>,
  );
  await expect.poll(() => screen.container.textContent).toBe("npm publishnpm publish");
});
