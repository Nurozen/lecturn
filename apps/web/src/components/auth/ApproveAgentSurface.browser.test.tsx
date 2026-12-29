import { ConnectionTransientError } from "@lecturn/client-runtime/connection";
import { ConnectMcpApprovalUnavailableError } from "@lecturn/client-runtime/state/connectMcpApproval";
import * as Result from "effect/Result";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  approvalOn: true,
  signedIn: true,
  accountIds: ["user_a"],
  approval: vi.fn(),
  primary: vi.fn(),
  openSignIn: vi.fn(),
  addAccount: vi.fn(),
  requestSignOut: vi.fn(),
}));
vi.mock(import("@clerk/react"), async (original) => ({
  ...(await original()),
  useAuth: (() => ({ isLoaded: true, isSignedIn: mocks.signedIn })) as never,
  useClerk: (() => ({ openSignIn: mocks.openSignIn })) as never,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  // The page reads the Connect session, environment owners and account profiles.
  useAtomValue: ((atom: { label?: readonly [string, unknown] }) =>
    atom.label?.[0] === "managed-relay:session"
      ? {}
      : atom.label?.[0] === "connect:account-profiles"
        ? new Map([
            ["user_a", { email: "a@example.test" }],
            ["user_b", { email: "b@example.test" }],
          ])
        : new Map()) as never,
}));
vi.mock(import("../clerk/ConnectAccountPicker"), async (original) => ({
  ...(await original()),
  useKnownAccountsToChooseFrom: () => ({
    accountIds: mocks.accountIds,
    needsSignIn: [],
    synced: true,
  }),
  useConnectAccountPicker: () => ({
    accountId: "user_b",
    email: "b@example.test",
    visible: true,
    select: () => undefined,
    picker: <span>Approve as</span>,
  }),
}));
vi.mock("../clerk/useConnectSignIn", () => ({
  useConnectSignIn: () => ({
    gate: { available: true },
    addAccount: mocks.addAccount,
  }),
}));
vi.mock("../clerk/useConnectSignOut", () => ({
  useConnectSignOut: () => ({ requestSignOut: mocks.requestSignOut, signOutDialog: null }),
}));
vi.mock("../../state/connectMcpApproval", () => ({ runConnectMcpApproval: mocks.approval }));
vi.mock(import("~/lib/runtime"), async (original) => ({
  ...(await original()),
  runPrimaryHttp: mocks.primary as never,
}));
vi.mock("./AuthSurfaceShell", () => ({
  AuthSurfaceShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("../ui/standalone-page", () => ({
  StandalonePageHeader: ({ title, description }: { title: ReactNode; description: ReactNode }) => (
    <header>
      <h1>{title}</h1>
      <p>{description}</p>
    </header>
  ),
}));
// The test page itself runs in a frame.
vi.mock(import("./ApproveAgentSurface.logic"), async (original) => ({
  ...(await original()),
  pageIsFramed: () => false,
  approvalIsOn: () => mocks.approvalOn,
}));

import { ApproveAgentSurface } from "./ApproveAgentSurface";
import { ConnectAgentSurface } from "./ConnectAgentSurface";

const details = {
  clientName: "Example Agent",
  redirectHost: "agent.example",
  environmentHost: "box.example.net",
  csrfToken: "csrf",
  oneClickAccess: ["read-only", "approval-required", "auto-accept-edits", "auto"],
};
const answered = (answer: unknown) =>
  Result.succeed({
    answer,
    environmentUrl: "https://box.example.net/",
    environmentLabel: "Studio Mac",
  });
const QUERY = "?client_id=c1&resource=https%3A%2F%2Fevil.example%2Fmcp&environment=env-1";

/** One signed-in account and an environment that answers, at `search`. */
function setup(search: string): Disposable {
  vi.clearAllMocks();
  mocks.approvalOn = true;
  mocks.signedIn = true;
  mocks.accountIds = ["user_a"];
  mocks.approval.mockResolvedValue(answered({ kind: "details", details }));
  const previous = window.location.href;
  window.history.replaceState(null, "", `${window.location.pathname}${search}`);
  return { [Symbol.dispose]: () => window.history.replaceState(null, "", previous) };
}
const openPage = () => render(<ApproveAgentSurface />, { router: false });
const links = (container: HTMLElement) =>
  [...container.querySelectorAll("a")].map((link) => link.href);

describe("the hosted approval page", () => {
  it("shows the agent, the machine and the account, and approves only a picked level", async () => {
    using _setup = setup(QUERY);
    await using screen = await openPage();
    await expect.element(screen.getByRole("heading")).toHaveTextContent("Connect “Example Agent”");
    await expect.element(screen.getByText("Studio Mac")).toBeVisible();
    await expect.element(screen.getByText("a@example.test")).toBeVisible();
    await expect.element(screen.getByText(/^agent\.example/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Choose what it may do" }))
      .toBeDisabled();
    expect(mocks.approval).toHaveBeenCalledWith("env-1", "user_a", expect.anything());
    expect(links(screen.container)).toEqual([
      "https://box.example.net/connect-agent?client_id=c1&resource=https%3A%2F%2Fevil.example%2Fmcp",
    ]);

    await screen.getByRole("radio", { name: /^Auto\s?Supported/ }).click();
    await expect.element(screen.getByRole("button", { name: "Approve Auto" })).toBeEnabled();
    await screen.getByRole("radio", { name: /^Full access/ }).click();
    await expect.element(screen.getByText(/needs a sign-in code/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Approve Full access" }))
      .toBeDisabled();
  });

  it("asks a signed-out visitor to sign in, with a way back but no link from the query", async () => {
    using _setup = setup(QUERY);
    mocks.signedIn = false;
    await using screen = await openPage();
    await expect.element(screen.getByRole("heading")).toHaveTextContent("Sign in to approve");
    await expect.element(screen.getByText(/To use a sign-in code instead, go back/)).toBeVisible();
    expect(links(screen.container)).toEqual([]);
    expect(mocks.openSignIn).toHaveBeenCalledOnce();
    expect(mocks.approval).not.toHaveBeenCalled();
  });

  it.each([
    [
      "another account or an unreachable environment",
      Result.fail(new ConnectMcpApprovalUnavailableError({ cause: "refused" })),
      "Could not reach that environment through Lecturn Connect with this account.",
      /To use a sign-in code instead, go back/,
    ],
    [
      "an environment that still has to approve this browser",
      Result.fail(
        new ConnectMcpApprovalUnavailableError({
          cause: new ConnectionTransientError({
            reason: "approval-pending",
            detail: "Approve this device on Studio Mac. It shows code K7QM-2XRD.",
          }),
        }),
      ),
      "This browser is waiting for approval. Approve this device on Studio Mac. It shows code K7QM-2XRD. Then reload this page.",
      /To use a sign-in code instead, go back/,
    ],
    [
      "a request the environment refuses",
      answered({ kind: "refused", message: "This sign-in link is not valid." }),
      "This sign-in link is not valid.",
      /Use a sign-in code instead/,
    ],
  ])("offers the code and another account after %s", async (_state, answer, message, way) => {
    using _setup = setup(QUERY);
    mocks.approval.mockResolvedValue(answer);
    await using screen = await openPage();
    await expect.element(screen.getByText(message)).toBeVisible();
    await expect.element(screen.getByText(way)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Use another account" })).toBeVisible();
    expect(links(screen.container).some((href) => href.startsWith("https://evil"))).toBe(false);
  });

  it("says when the account has no manage access, and cannot approve", async () => {
    const { csrfToken: _csrf, oneClickAccess: _access, ...withoutAccess } = details;
    using _setup = setup(QUERY);
    mocks.approval.mockResolvedValue(answered({ kind: "details", details: withoutAccess }));
    await using screen = await openPage();
    await expect.element(screen.getByText(/This account cannot approve agents/)).toBeVisible();
    await screen.getByRole("radio", { name: /^Read only/ }).click();
    await expect.element(screen.getByRole("button", { name: "Approve Read only" })).toBeDisabled();
  });

  it("asks which of two accounts to use, then sends that one", async () => {
    using _setup = setup(QUERY);
    mocks.accountIds = ["user_a", "user_b"];
    await using screen = await openPage();
    await expect.element(screen.getByRole("heading")).toHaveTextContent("Choose an account");
    expect(mocks.approval).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Continue as b@example.test" }).click();
    await expect.element(screen.getByText("Studio Mac")).toBeVisible();
    expect(mocks.approval).toHaveBeenCalledWith("env-1", "user_b", expect.anything());
    await screen.getByRole("button", { name: "Use another account" }).click();
    await expect.element(screen.getByRole("heading")).toHaveTextContent("Choose an account");
    expect(mocks.requestSignOut).not.toHaveBeenCalled();
  });

  it("adds an account before it would sign the only one out", async () => {
    using _setup = setup(QUERY);
    await using screen = await openPage();
    await screen.getByRole("button", { name: "Use another account" }).click();
    expect(mocks.addAccount).toHaveBeenCalledOnce();
    expect(mocks.requestSignOut).not.toHaveBeenCalled();
  });
});

describe("the hosted approval page with hosted approval off", () => {
  it.each([true, false])(
    "ignores a full link, sends nothing and points to a code (signed in: %s)",
    async (signedIn) => {
      using _setup = setup(
        `${QUERY}&redirect_uri=https%3A%2F%2Fagent.example%2Fcb&response_type=code&code_challenge=abc&code_challenge_method=S256&scope=mcp&state=s1`,
      );
      mocks.approvalOn = false;
      mocks.signedIn = signedIn;
      await using screen = await openPage();
      await expect
        .element(screen.getByRole("heading"))
        .toHaveTextContent("Approval is not available here");
      await expect.element(screen.getByText(/use a sign-in code/)).toBeVisible();
      expect(screen.container.querySelectorAll("a, button, input, [role=radio]")).toHaveLength(0);
      expect(mocks.approval).not.toHaveBeenCalled();
      expect(mocks.primary).not.toHaveBeenCalled();
      expect(mocks.openSignIn).not.toHaveBeenCalled();
    },
  );
});

describe("the environment's own page", () => {
  it("takes a code with or without the hosted page", async () => {
    using _setup = setup("?client_id=c1");
    mocks.primary.mockResolvedValue({ kind: "ok", value: details });
    await using screen = await render(<ConnectAgentSurface />, { router: false });
    await expect.element(screen.getByLabelText("Sign-in code")).toBeVisible();
    expect(links(screen.container)).toEqual([]);

    await screen.unmount();
    const hostedApprovalUrl = "https://hosted.example/approve-agent?client_id=c1&environment=env-1";
    mocks.primary.mockResolvedValue({ kind: "ok", value: { ...details, hostedApprovalUrl } });
    await using offered = await render(<ConnectAgentSurface />, { router: false });
    await expect.element(offered.getByLabelText("Sign-in code")).toBeVisible();
    await expect.element(offered.getByText("Approve with Lecturn Connect")).toBeVisible();
    expect(links(offered.container)).toEqual([hostedApprovalUrl]);
  });
});
