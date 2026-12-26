import {
  type AssistantCitation,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@lecturn/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("project-1");
// thread-1 and the side chat are in the embedded project, thread-2 is not.
vi.mock(import("~/state/entities"), async (original) => {
  const shells: Record<string, object> = {
    "env-1:thread-1": { projectId: "project-1", lineage: {} },
    "env-1:side-chat": {
      projectId: "project-1",
      lineage: { sideChat: true, parentThreadId: "thread-1" },
    },
    "env-1:thread-2": { projectId: "project-2", lineage: {} },
    // The same project id on another machine is another project.
    "env-2:thread-1": { projectId: "project-1", lineage: {} },
  };
  const shellOf = (ref: { environmentId: string; threadId: string } | null) =>
    (ref && shells[`${ref.environmentId}:${ref.threadId}`]) ?? null;
  return {
    ...(await original()),
    useQuietThreadShell: shellOf as never,
    readThreadShell: shellOf as never,
  };
});

import { EmbedPresentationContext } from "../../embed/EmbedPresentationContext";
import { useEmbedAwareNavigate } from "../../embed/embedNavigation";
import {
  assistantCitationFromLocation,
  assistantCitationNavigation,
} from "../../lib/assistantCitationNavigation";
import { AssistantCitationChip } from "./AssistantCitationChip";
import { CitationLinksContext } from "./citationLinksContext";

const citationOf = (threadId: string, environment: string = environmentId): AssistantCitation => ({
  version: 1,
  environmentId: EnvironmentId.make(environment),
  threadId: ThreadId.make(threadId),
  messageId: MessageId.make("source"),
  text: "All checks pass",
  start: 0,
  end: 15,
  prefix: "",
  suffix: "",
});

/** The chip as the composer shows it, then as a message does: its link is in a popover. */
const chips = (citation: AssistantCitation) => (
  <>
    <AssistantCitationChip citation={citation} composer />
    <AssistantCitationChip citation={citation} />
  </>
);

async function openedLinks(ui: ReactNode) {
  const screen = await render(ui);
  await userEvent.click(screen.getByRole("button", { name: /^Quoted assistant text/ }));
  await expect.element(page.getByRole("blockquote")).toBeVisible();
  return Object.assign(screen, { links: [...document.querySelectorAll("a")] });
}

function BannerButton({ citation }: { readonly citation: AssistantCitation }) {
  const navigate = useEmbedAwareNavigate();
  return (
    <button
      type="button"
      onClick={() => void navigate(assistantCitationNavigation(citation, null))}
    >
      Reply banner
    </button>
  );
}

const embedded = (ui: ReactNode) => (
  <EmbedPresentationContext value={{ projectRef: { environmentId, projectId } }}>
    {ui}
  </EmbedPresentationContext>
);
const PLACE = "/embed/env-1/project-1/";

describe("quoted responses inside the embed", () => {
  it.each(["thread-1", "side-chat"])(
    "opens %s in the embedded project and names the passage to scroll to",
    async (threadId) => {
      const citation = citationOf(threadId);
      await using screen = await openedLinks(embedded(chips(citation)));
      const { links } = screen;
      expect(links).toHaveLength(2);
      for (const link of links) {
        const href = link.getAttribute("href")!;
        expect(href.split("#")[0]).toBe(PLACE + threadId);
        expect(assistantCitationFromLocation(href)).toEqual(citation);
      }

      const activations = new Set<unknown>();
      // The popover closes after a navigation and takes its link with it, so that link goes first.
      for (const link of links.toReversed()) {
        await act(() => link.click());
        const { location } = screen.router!.state;
        expect(location.pathname).toBe(PLACE + threadId);
        expect(assistantCitationFromLocation(location.href)).toEqual(citation);
        activations.add(location.state.assistantCitationActivation);
      }
      // Each click is a new activation, so the same quote scrolls again.
      expect(activations.size).toBe(2);
      expect(activations.has(undefined)).toBe(false);
    },
  );

  it.each([
    ["another project", citationOf("thread-2")],
    ["another machine", citationOf("thread-1", "env-2")],
    ["an unknown thread", citationOf("thread-9")],
  ])("shows a response of %s without a link", async (_place, citation) => {
    await using screen = await openedLinks(embedded(chips(citation)));
    expect(screen.links).toEqual([]);
    expect(screen.container.textContent).toContain("All checks pass");
  });

  it("shows a quote without a link where links are off, as on the guest page", async () => {
    await using screen = await openedLinks(
      <CitationLinksContext value={false}>{chips(citationOf("thread-1"))}</CitationLinksContext>,
    );
    expect(screen.links).toEqual([]);
  });

  it("keeps the composer's reply banner in the embed, with the passage", async () => {
    const citation = citationOf("thread-1");
    await using screen = await render(embedded(<BannerButton citation={citation} />));
    using navigate = vi.spyOn(screen.router!, "navigate");
    await userEvent.click(screen.getByRole("button", { name: "Reply banner" }));
    const { location } = screen.router!.state;
    expect(location.pathname).toBe(`${PLACE}thread-1`);
    expect(assistantCitationFromLocation(location.href)).toEqual(citation);
    expect(location.state.assistantCitationActivation).toEqual(expect.any(String));
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ resetScroll: false }));
  });

  it("does nothing when the reply banner's response is outside the embedded project", async () => {
    await using screen = await render(
      embedded(
        <>
          <BannerButton citation={citationOf("thread-2")} />
          <BannerButton citation={citationOf("thread-1", "env-2")} />
        </>,
      ),
    );
    for (const button of screen.container.querySelectorAll("button")) {
      await userEvent.click(button);
    }
    expect(screen.router!.state.location.pathname).toBe("/");
  });

  it("still opens the thread's own page outside the embed", async () => {
    await using screen = await openedLinks(chips(citationOf("side-chat")));
    const paths = screen.links.map((link) => link.pathname);
    expect(paths).toEqual(["/env-1/thread-1", "/env-1/thread-1"]);
  });
});
