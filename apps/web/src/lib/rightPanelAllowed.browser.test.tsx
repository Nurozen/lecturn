import { EnvironmentId, ProjectId, ThreadId, type ScopedThreadRef } from "@lecturn/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@lecturn/contracts/settings";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { EmbedPresentationContext } from "../embed/EmbedPresentationContext";
import { RightPanelAllowedContext } from "./rightPanelAllowed";

const state = vi.hoisted(() => ({ project: {} as Record<string, unknown> }));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [state.project]) as never,
  readProjects: (() => [state.project]) as never,
  readProject: (() => state.project) as never,
  readThreadShell: (() => ({ projectId: "project", worktreePath: null })) as never,
  useServerConfigs: (() =>
    new Map([["local", { environment: { capabilities: { issues: true } } }]])) as never,
}));
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    environmentServerConfigsAtom: Atom.make(new Map([["local", {}]])) as never,
  };
});

import { __setClientSettingsForTests } from "../hooks/useSettings";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { useRightPanelStore } from "../rightPanelStore";
import { useOpenIssueLink } from "./openIssueLink";
import { useOpenChangeRequestLink } from "./openPullRequestLink";

const environmentId = EnvironmentId.make("local");
const threadRef: ScopedThreadRef = { environmentId, threadId: ThreadId.make("thread") };
const embed = { projectRef: { environmentId, projectId: ProjectId.make("project") } };
const ISSUE_URL = "https://github.com/acme/rockets/issues/7";
const PULL_REQUEST_URL = "https://github.com/acme/rockets/pull/8";

function Links() {
  const openIssue = useOpenIssueLink(threadRef);
  const openChangeRequest = useOpenChangeRequestLink(threadRef);
  return (
    <>
      <a href={ISSUE_URL} onClick={(event) => openIssue(event, ISSUE_URL)}>
        Issue
      </a>
      <a href={PULL_REQUEST_URL} onClick={(event) => openChangeRequest(event, PULL_REQUEST_URL)}>
        Pull request
      </a>
    </>
  );
}

/** Clicks both links and reports, for each, whether the browser's own navigation was stopped. */
async function clickLinks(wrap: (links: ReactNode) => ReactNode, appBinding?: object) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, pullRequestLinksOpenInApp: true });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  state.project = {
    id: "project",
    environmentId,
    workspaceRoot: "/repo",
    ...(appBinding === undefined ? {} : { appBinding }),
    repositoryIdentity: {
      provider: "github",
      canonicalKey: "github.com/acme/rockets",
      displayName: "acme/rockets",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/rockets.git",
      },
    },
  };
  await using screen = await render(
    <AppAtomRegistryProvider>{wrap(<Links />)}</AppAtomRegistryProvider>,
  );
  const stopped: Record<string, boolean> = {};
  for (const name of ["Issue", "Pull request"]) {
    const link = screen.getByRole("link", { name, exact: true }).element();
    stopped[name] = true;
    // A handled click stops here; an ordinary one reaches the window and would leave the page.
    const leave = (event: MouseEvent) => {
      stopped[name] = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", leave);
    await act(() =>
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
    );
    window.removeEventListener("click", leave);
  }
  const panels = Object.values(useRightPanelStore.getState().byThreadKey);
  return { stopped, surfaces: panels.flatMap((panel) => panel.surfaces.map(({ kind }) => kind)) };
}

it("opens issue and pull request links beside the thread", async () => {
  expect(await clickLinks((links) => links)).toEqual({
    stopped: { Issue: true, "Pull request": true },
    surfaces: ["issue", "pull-request"],
  });
});

it.each([
  [
    "an embed",
    (links: ReactNode) => (
      <EmbedPresentationContext value={embed}>{links}</EmbedPresentationContext>
    ),
  ],
  [
    "a view without the right panel",
    (links: ReactNode) => (
      <RightPanelAllowedContext value={false}>{links}</RightPanelAllowedContext>
    ),
  ],
])("leaves both links to the browser in %s", async (_, wrap) => {
  expect(await clickLinks(wrap)).toEqual({
    stopped: { Issue: false, "Pull request": false },
    surfaces: [],
  });
});

it("leaves issue links to the browser in a connected app's thread", async () => {
  expect(await clickLinks((links) => links, { appId: "app", workspaceRoot: "/repo" })).toEqual({
    stopped: { Issue: false, "Pull request": true },
    surfaces: ["pull-request"],
  });
});
