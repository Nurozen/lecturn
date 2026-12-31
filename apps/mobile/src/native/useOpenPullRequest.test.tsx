import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  external: [] as string[],
  pushed: [] as Array<{ name: string; params: Record<string, unknown> }>,
  projects: [] as unknown[],
  thread: {} as Record<string, unknown>,
  capabilities: {} as Record<string, boolean>,
}));

vi.mock("@react-navigation/native", () => ({
  StackActions: {
    push: (name: string, params: object) => ({ name, params }),
    replace: (name: string, params: object) => ({ name, params }),
  },
  useNavigation: () => ({ dispatch: (action: never) => harness.pushed.push(action) }),
  useRoute: () => ({ params: { environmentId: "local", threadId: "thread" } }),
}));
vi.mock("../state/entities", () => ({
  useProjects: () => harness.projects,
  useThreadShell: () => harness.thread,
}));
vi.mock("../state/server", () => ({ environmentServerConfigsAtom: {} }));
vi.mock("../state/atom-registry", () => ({
  appAtomRegistry: {
    get: () => new Map([["local", { environment: { capabilities: harness.capabilities } }]]),
  },
}));
vi.mock("../state/issueTrackers", () => ({ issueTrackerEnvironment: {} }));
vi.mock("../state/pull-requests", () => ({ composerPullRequests: {} }));
vi.mock("../state/use-atom-query-runner", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  // The host answers that the number is an issue, not a pull request.
  return { useAtomQueryRunner: () => async () => AsyncResult.fail(new Error("Not found")) };
});
vi.mock("../state/use-thread-pr", () => ({
  withKnownPullRequestSummary: (params: object) => params,
}));
vi.mock("../lib/openExternalUrl", () => ({
  tryOpenWebLink: async (url: string) => harness.external.push(url) > 0,
}));

import { useOpenPullRequest } from "./useOpenPullRequest";

const ISSUE_URL = "https://github.com/acme/rockets/issues/7";
const project = (id: string, appBinding?: object) => ({
  id,
  environmentId: "local",
  ...(appBinding ? { appBinding } : {}),
  repositoryIdentity: {
    provider: "github",
    canonicalKey: "github.com/acme/rockets",
    displayName: "acme/rockets",
    owner: "acme",
    name: "rockets",
  },
});
const connectedApp = { appId: "app", workspaceRoot: "/repo" };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.external = [];
  harness.pushed = [];
  harness.projects = [project("rockets")];
  harness.thread = { projectId: "rockets" };
  harness.capabilities = { issues: true, squire: true };
});

/** Follows the issue link from the thread, and says where it went. */
async function followIssueLink() {
  function Link() {
    const open = useOpenPullRequest();
    return <button type="button" onClick={() => void open(ISSUE_URL)} />;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Link />));
  await act(async () => container.querySelector("button")!.click());
  act(() => root.unmount());
  return { external: harness.external, pushed: harness.pushed.map(({ name }) => name) };
}

const inApp = { external: [], pushed: ["Issue"] };
const inBrowser = { external: [ISSUE_URL], pushed: [] };

it("opens an issue link from an ordinary thread in the app", async () => {
  expect(await followIssueLink()).toEqual(inApp);
  expect(harness.pushed[0]?.params).toMatchObject({ projectId: "rockets", issueKey: "7" });
});

it("leaves an issue link from a Squire's home thread to the browser", async () => {
  harness.thread = { projectId: "rockets", squire: { squireId: "release", role: "home" } };
  expect(await followIssueLink()).toEqual(inBrowser);
});

it("opens it from a home thread where Squires are off, as from any other thread", async () => {
  harness.thread = { projectId: "rockets", squire: { squireId: "release", role: "home" } };
  harness.capabilities = { issues: true };
  expect(await followIssueLink()).toEqual(inApp);
});

it("leaves an issue link from a connected app's thread to the browser", async () => {
  harness.projects = [project("rockets"), project("app", connectedApp)];
  harness.thread = { projectId: "app" };
  expect(await followIssueLink()).toEqual(inBrowser);
});

it("reads no issue through a connected app's project", async () => {
  harness.projects = [{ id: "plain", environmentId: "local" }, project("app", connectedApp)];
  harness.thread = { projectId: "plain" };
  expect(await followIssueLink()).toEqual(inBrowser);
});

it("leaves an issue link to the browser on an environment without issues", async () => {
  harness.capabilities = { squire: true };
  expect(await followIssueLink()).toEqual(inBrowser);
});
