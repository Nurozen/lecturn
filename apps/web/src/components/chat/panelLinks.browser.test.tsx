import { EnvironmentId, ThreadId, type ServerProviderSkill } from "@lecturn/contracts";
import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { RightPanelAllowedContext } from "../../lib/rightPanelAllowed";
import { ComposerContextActionsContext } from "../composerContextActions";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { renderSkillInlineMarkdownChildren } from "./SkillInlineText";

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
const skill: ServerProviderSkill = {
  name: "review",
  path: "/skills/review/SKILL.md",
  enabled: true,
} as ServerProviderSkill;

it.each([true, false])(
  "a skill in a message links its instructions only where the panel is drawn: %s",
  async (panel) => {
    await using screen = await render(
      <RightPanelAllowedContext value={panel}>
        {renderSkillInlineMarkdownChildren(
          "Use $review here",
          [skill],
          threadRef,
          threadRef.environmentId,
        )}
      </RightPanelAllowedContext>,
    );
    await screen.getByRole("button", { name: /^Skill/ }).click();
    await expect
      .element(page.getByText("No description is available for this skill."))
      .toBeVisible();
    expect(page.getByRole("button", { name: "View instructions" }).elements()).toHaveLength(
      panel ? 1 : 0,
    );
  },
);

it.each([true, false])(
  "a file named in the composer opens only where the panel is drawn: %s",
  async (panel) => {
    await using screen = await render(
      <ComposerContextActionsContext
        value={{
          environmentId: threadRef.environmentId,
          expandImage: () => {},
          expandVideo: () => {},
          openFile: () => {},
          openMention: panel ? () => {} : null,
          openPullRequest: () => {},
        }}
      >
        <ComposerPromptEditorTiptap
          draftKey="a"
          editorRef={createRef<ComposerPromptEditorHandle>()}
          value="See [app.ts](src/app.ts) now"
          cursor={0}
          richTextEnabled
          contextRecords={new Map()}
          skills={[]}
          disabled={false}
          placeholder=""
          onChange={() => {}}
          onPaste={() => {}}
        />
      </ComposerContextActionsContext>,
    );
    await expect.element(screen.getByText("app.ts")).toBeVisible();
    expect(screen.getByRole("button", { name: "Preview src/app.ts" }).elements()).toHaveLength(
      panel ? 1 : 0,
    );
  },
);
