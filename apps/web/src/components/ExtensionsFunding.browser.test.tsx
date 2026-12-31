import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@lecturn/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

const mocks = vi.hoisted(() => ({
  command: vi.fn(),
  refresh: vi.fn(),
  access: true,
  configured: false,
  account: "account-one",
  ensureLink: vi.fn(),
  remoteLink: vi.fn(),
  canConfigure: true,
  state: {} as Record<string, unknown>,
  queryError: null as string | null,
}));
vi.mock(import("../cloud/linkEnvironmentAtoms"), async (original) => ({
  ...(await original()),
  linkRemoteDecisionEnvironment: "remote-link" as never,
}));
vi.mock(import("../cloud/accountTokens"), async (original) => ({
  ...(await original()),
  readToken: (async () => "clerk-token") as never,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: (() => ({})) as never,
  readEnvironmentCanConfigureRelay: () => mocks.canConfigure,
  useEnvironmentSessionState: (() => ({
    data: { authenticated: true, scopes: ["relay:write"] },
  })) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map([["remote", { environment: { capabilities: { manualCloudLink: true } } }]])) as never,
}));
vi.mock(import("../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  resolveCloudPublicConfig: (() => ({
    clerkPublishableKey: mocks.configured ? "key" : null,
    relayUrl: "https://relay.example.test",
  })) as never,
}));
vi.mock(import("../cloud/useCloudLinkController"), async (original) => ({
  ...(await original()),
  useCloudLinkController: (() => ({
    linked: false,
    operationError: null,
    reconcileCloudState: mocks.ensureLink,
  })) as never,
}));
vi.mock(import("@clerk/react"), async (original) => ({
  ...(await original()),
  useUser: (() => ({
    user: {
      id: mocks.account,
      primaryEmailAddress: { emailAddress: `${mocks.account}@example.test` },
    },
  })) as never,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => ({ label: "Fixture host" })) as never,
  usePrimaryEnvironmentId: (() => "host") as never,
}));
vi.mock(import("../state/contextual"), async (original) => ({
  ...(await original()),
  contextualEnvironment: { fundingStatus: (input: unknown) => input, funding: {} } as never,
  useContextualAvailable: (() => true) as never,
  useContextualAccess: (() => ({ funding: mocks.access })) as never,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: mocks.state,
    error: mocks.queryError,
    isPending: false,
    refresh: mocks.refresh,
  })) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === "remote-link" ? mocks.remoteLink : mocks.command) as never,
}));

import { act, fakeTimers, render as renderUi, type Screen } from "../../test/render";
import { ExtensionsFunding } from "./ExtensionsFunding";
import { LegacyDecisionsFunding } from "./LegacyDecisionsFunding";
import {
  FUNDING_OBSERVATION_LIMIT,
  FUNDING_OBSERVATION_INTERVAL_MS,
} from "./ExtensionsFunding.logic";

const challenge = {
  featureId: "contextual",
  environmentId: "host",
  challengeId: "challenge-one",
  generation: 3,
  approvalUrl: "https://example.test/approve",
  expiresAt: "2026-09-26T13:00:00.000Z",
};
const success = (value: unknown) => ({ _tag: "Success", value });
const observed = (state = "awaiting-approval") => ({
  featureId: challenge.featureId,
  environmentId: challenge.environmentId,
  challengeId: challenge.challengeId,
  generation: challenge.generation,
  expiresAt: challenge.expiresAt,
  state,
  accountLabel: state === "awaiting-approval" ? null : "payer@example.test",
});
let view: Screen | undefined;
function button(label: string) {
  return [...view!.container.querySelectorAll("button")].find(
    (node) => node.textContent === label,
  )!;
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
}
const text = () => view!.container.textContent ?? "";
async function render(host = "host") {
  const ui = <ExtensionsFunding environmentId={EnvironmentId.make(host)} featureId="contextual" />;
  if (view) await view.rerender(ui);
  else view = await renderUi(ui, { router: false });
}
function calls(operation: string) {
  return mocks.command.mock.calls.filter(([input]) => input.input.operation === operation);
}
function setup(): AsyncDisposable {
  const timers = fakeTimers();
  vi.setSystemTime(new Date("2026-09-26T12:00:00.000Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.command.mockReset();
  mocks.refresh.mockReset();
  mocks.ensureLink.mockReset();
  mocks.remoteLink.mockReset();
  mocks.canConfigure = true;
  mocks.access = true;
  mocks.configured = false;
  mocks.account = "account-one";
  mocks.queryError = null;
  mocks.state = {
    featureId: "contextual",
    environmentId: "host",
    state: "unfunded",
    generation: 3,
    accountLabel: null,
    eligible: false,
    reason: "not-paid",
    allowance: null,
    remoteRevocationPending: false,
  };
  mocks.command.mockImplementation(async ({ input }) =>
    success(input.operation === "create" ? challenge : observed()),
  );
  return {
    async [Symbol.asyncDispose]() {
      const current = view;
      view = undefined;
      await current?.[Symbol.asyncDispose]();
      timers[Symbol.dispose]();
      vi.restoreAllMocks();
    },
  };
}

describe("feature funding host linking", () => {
  it("accepts redemption completed by observe without redeeming twice", async () => {
    await using _setup = setup();
    mocks.command.mockImplementation(async ({ input }) =>
      success(
        input.operation === "create"
          ? challenge
          : {
              ...mocks.state,
              state: "active",
              generation: 4,
              eligible: true,
              reason: "eligible",
              accountLabel: "payer@example.test",
            },
      ),
    );
    await render();
    await click("Link membership");
    expect(calls("redeem")).toHaveLength(0);
    expect(text()).toContain("Membership linked");
    expect(text()).not.toContain("request changed");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(calls("observe")).toHaveLength(1);
  });
  it.each(["active", "revoked"])(
    "reconciles a recovery race to the actual newer %s state without claiming this approval succeeded",
    async (state) => {
      await using _setup = setup();
      mocks.state = {
        ...mocks.state,
        state: "active",
        eligible: true,
        reason: "eligible",
        accountLabel: "old@example.test",
      };
      let recovered = false;
      mocks.command.mockImplementation(async ({ input }) => {
        if (input.operation === "create") return success(challenge);
        if (recovered) throw new Error("This approval changed or expired. Start a new approval.");
        return success(observed());
      });
      mocks.refresh.mockImplementation(() => {
        if (recovered)
          mocks.state = {
            ...mocks.state,
            state,
            generation: 4,
            eligible: state === "active",
            accountLabel: "current@example.test",
          };
      });
      await render();
      await click("Change membership");
      recovered = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FUNDING_OBSERVATION_INTERVAL_MS);
      });
      const content = text();
      expect(content).toContain(state === "active" ? "Linked" : "Revoked");
      expect(content).toContain("current@example.test");
      expect(content).not.toContain("Approve in your browser");
      expect(content).not.toContain("Automatic checks stopped");
      expect(content).not.toContain("changed or expired");
      expect(content).not.toContain("Membership linked");
      expect(calls("redeem")).toHaveLength(0);
      const count = calls("observe").length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(calls("observe")).toHaveLength(count);
    },
  );
  it("does not discard an approval using an unconfirmed newer cached status", async () => {
    await using _setup = setup();
    await render();
    await click("Link membership");
    mocks.state = { ...mocks.state, state: "active", generation: 4 };
    mocks.queryError = "Connection unavailable";
    await render();
    expect(text()).toContain("Approve in your browser");
    expect(text()).not.toContain("Membership linked");
  });
  it("does not create or approve funding on render and preserves read-only access", async () => {
    await using _setup = setup();
    mocks.access = false;
    await render();
    expect(mocks.command).not.toHaveBeenCalled();
    expect(button("Link membership")).toBeUndefined();
    expect(text()).toContain("relay management permission");
  });
  it("registers the primary host before requesting the named feature approval", async () => {
    await using _setup = setup();
    mocks.configured = true;
    mocks.ensureLink.mockResolvedValue(true);
    await render();
    await click("Link membership");
    expect(mocks.ensureLink).toHaveBeenCalledWith({
      managedTunnel: false,
      publish: false,
      decisions: true,
    });
    expect(calls("create")[0]?.[0].input).toEqual({
      featureId: "contextual",
      operation: "create",
      expectedGeneration: 3,
    });
    expect(calls("redeem")).toHaveLength(0);
  });
  it("asks a linked remote host for funding without permission to configure its relay", async () => {
    await using _setup = setup();
    mocks.configured = true;
    mocks.remoteLink.mockResolvedValue(
      AsyncResult.failure(Cause.fail(new Error("relay:configure is required"))),
    );
    await render("remote");
    await click("Link membership");
    expect(calls("create")).toHaveLength(0);
    expect(text()).toContain("relay:configure is required");

    mocks.canConfigure = false;
    await click("Link membership");
    expect(mocks.remoteLink).toHaveBeenCalledTimes(2);
    expect(calls("create")).toHaveLength(1);
  });
  it("asks a linked remote host for decision funding the same way", async () => {
    await using _setup = setup();
    mocks.configured = true;
    mocks.remoteLink.mockResolvedValue(
      AsyncResult.failure(Cause.fail(new Error("relay:configure is required"))),
    );
    view = await renderUi(
      <LegacyDecisionsFunding environmentId={EnvironmentId.make("remote")} onChange={() => {}} />,
      { router: false },
    );
    await click("Link membership…");
    expect(calls("challenge")).toHaveLength(0);
    expect(text()).toContain("relay:configure is required");

    mocks.canConfigure = false;
    await click("Link membership…");
    expect(mocks.remoteLink).toHaveBeenCalledTimes(2);
    expect(calls("challenge")).toHaveLength(1);
    expect(text()).not.toContain("relay:configure is required");
  });
  it("observes exact consent and automatically redeems once at the next funding generation", async () => {
    await using _setup = setup();
    let approved = false;
    mocks.command.mockImplementation(async ({ input }) =>
      success(
        input.operation === "create"
          ? challenge
          : input.operation === "redeem"
            ? {
                ...mocks.state,
                state: "active",
                generation: 4,
                eligible: true,
                reason: "eligible",
                accountLabel: "payer@example.test",
              }
            : observed(approved ? "approved-awaiting-host" : "awaiting-approval"),
      ),
    );
    await render();
    await click("Link membership");
    expect(calls("redeem")).toHaveLength(0);
    approved = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FUNDING_OBSERVATION_INTERVAL_MS);
    });
    expect(calls("redeem")).toHaveLength(1);
    expect(calls("redeem")[0]?.[0].input).toEqual({
      featureId: "contextual",
      operation: "redeem",
      challengeId: "challenge-one",
      expectedGeneration: 3,
    });
    expect(text()).toContain("Membership linked");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(calls("redeem")).toHaveLength(1);
  });
  it.each(["featureId", "environmentId", "challengeId", "generation", "expiresAt"])(
    "never redeems an approval with mismatched %s",
    async (field) => {
      await using _setup = setup();
      mocks.command.mockImplementation(async ({ input }) =>
        success(
          input.operation === "create"
            ? challenge
            : {
                ...observed("approved-awaiting-host"),
                [field]: field === "generation" ? 99 : "different",
              },
        ),
      );
      await render();
      await click("Link membership");
      expect(calls("redeem")).toHaveLength(0);
      expect(text()).toContain("approval request changed");
    },
  );
  it("does not report an active link when redemption returns the challenge generation", async () => {
    await using _setup = setup();
    mocks.command.mockImplementation(async ({ input }) =>
      success(
        input.operation === "create"
          ? challenge
          : input.operation === "redeem"
            ? { ...mocks.state, state: "active" }
            : observed("approved-awaiting-host"),
      ),
    );
    await render();
    await click("Link membership");
    expect(text()).toContain("host link changed");
    expect(text()).not.toContain("Membership linked");
  });
  it("cancels the exact pending challenge and preserves prior active funding", async () => {
    await using _setup = setup();
    mocks.state = {
      ...mocks.state,
      state: "active",
      eligible: true,
      reason: "eligible",
      accountLabel: "existing@example.test",
    };
    await render();
    await click("Change membership");
    await click("Cancel request");
    expect(calls("cancel")[0]?.[0].input).toEqual({
      featureId: "contextual",
      operation: "cancel",
      challengeId: "challenge-one",
      expectedGeneration: 3,
    });
    expect(calls("revoke")).toHaveLength(0);
    expect(text()).toContain("existing@example.test");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(calls("redeem")).toHaveLength(0);
  });
  it("bounds automatic checks and supports explicit retry without a new challenge", async () => {
    await using _setup = setup();
    await render();
    await click("Link membership");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        FUNDING_OBSERVATION_INTERVAL_MS * FUNDING_OBSERVATION_LIMIT,
      );
    });
    expect(calls("observe")).toHaveLength(FUNDING_OBSERVATION_LIMIT);
    expect(text()).toContain("Automatic checks stopped");
    await click("Check approval");
    expect(calls("observe")).toHaveLength(FUNDING_OBSERVATION_LIMIT + 1);
    expect(calls("create")).toHaveLength(1);
  });
  it("stops observing the prior account's challenge when the signed-in account changes", async () => {
    await using _setup = setup();
    mocks.configured = true;
    mocks.ensureLink.mockResolvedValue(true);
    await render();
    await click("Link membership");
    const count = calls("observe").length;
    mocks.account = "account-two";
    await render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(calls("observe")).toHaveLength(count);
    expect(calls("redeem")).toHaveLength(0);
  });
  it("expires locally without redeeming an expired approval", async () => {
    await using _setup = setup();
    mocks.command.mockImplementation(async ({ input }) =>
      success(
        input.operation === "create"
          ? { ...challenge, expiresAt: "2026-09-26T11:59:00.000Z" }
          : observed("approved-awaiting-host"),
      ),
    );
    await render();
    await click("Link membership");
    expect(calls("observe")).toHaveLength(0);
    expect(calls("redeem")).toHaveLength(0);
    expect(text()).toContain("Request expired");
  });
});
