import { RegistryContext } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import { connectAccountsReadyAtom, knownConnectAccountsAtom } from "../cloud/knownAccounts";
import { ConnectDeviceApprovalCoordinator } from "./ConnectDeviceApprovalCoordinator";

const mocks = vi.hoisted(() => ({ alert: vi.fn(), links: [] as unknown[] }));
const catalog = Atom.make({
  isReady: true,
  entries: new Map<string, { target: Record<string, string>; alternateRoutes: unknown[] }>(),
}).pipe(Atom.keepAlive);

vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    get catalogValueAtom() {
      return catalog;
    },
  },
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../persistence/imperative", () => ({
  loadPreferences: async () => ({}),
  updatePreferences: async () => {},
}));
vi.mock("../../state/auth", () => ({ authEnvironment: { accessChanges: () => null } }));
vi.mock("../../state/entities", () => ({ useListedThreadShells: () => [] }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "env",
        label: "Mac mini",
        connection: { phase: "connected" },
        serverConfig: { settings: { requireConnectDeviceApproval: true } },
      },
    ],
  }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { type: "snapshot", payload: { pairingLinks: mocks.links } },
  }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentsWithScope: () => new Set(["env"]) }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

const account = (accountId: string) => ({
  accountId,
  email: `${accountId}@example.com`,
  label: accountId,
  preset: "jade",
  signedIn: true,
});
const setHost = (target: Record<string, string>) =>
  appAtomRegistry.set(catalog, {
    isReady: true,
    entries: new Map([
      ["env", { target: { environmentId: "env", ...target }, alternateRoutes: [] }],
    ]),
  });
const messages = () => mocks.alert.mock.calls.map((call) => call[1] as string);

let root: Root;
const render = () =>
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ConnectDeviceApprovalCoordinator />
      </RegistryContext.Provider>,
    ),
  );
const loadAccounts = () =>
  act(() => {
    appAtomRegistry.set(knownConnectAccountsAtom, [account("home"), account("work")]);
    appAtomRegistry.set(connectAccountsReadyAtom, true);
  });

beforeEach(() => {
  vi.useFakeTimers();
  const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  const container = {
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document,
    addEventListener() {},
    removeEventListener() {},
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container as unknown as HTMLElement);
  mocks.alert.mockClear();
  mocks.links = [
    {
      id: "request",
      createdAt: DateTime.makeUnsafe(1_000),
      expiresAt: DateTime.makeUnsafe(601_000),
      connectDeviceRequest: { verificationCode: "ABCD-EFGH" },
    },
  ];
  appAtomRegistry.set(knownConnectAccountsAtom, []);
  appAtomRegistry.set(connectAccountsReadyAtom, false);
  setHost({ _tag: "RelayConnectionTarget", accountId: "work" });
});

afterEach(async () => {
  await act(() => root.unmount());
  // The prompt queue outlives the component, so answer what a test left on screen.
  for (const call of mocks.alert.mock.calls) call[3].onDismiss();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ConnectDeviceApprovalCoordinator", () => {
  it("holds a request until the accounts load, then asks once and names the account", async () => {
    await render();
    expect(messages()).toEqual([]);

    await loadAccounts();
    await act(() => vi.advanceTimersByTime(60_000));
    expect(messages()).toEqual([expect.stringContaining("signed in as work@example.com")]);
  });

  it("asks without the account when the accounts do not load, and not again when they do", async () => {
    await render();
    await act(() => vi.advanceTimersByTime(5_000));
    expect(messages()).toEqual([expect.not.stringContaining("signed in as")]);

    await loadAccounts();
    expect(messages()).toHaveLength(1);
  });

  it("keeps the wait of a request when the host sends another snapshot", async () => {
    await render();
    await act(() => vi.advanceTimersByTime(4_000));
    mocks.links = [...mocks.links];
    await render();
    expect(messages()).toEqual([]);
    await act(() => vi.advanceTimersByTime(1_000));
    expect(messages()).toHaveLength(1);
  });

  it("asks at once for a host that no account owns", async () => {
    setHost({ _tag: "BearerConnectionTarget" });
    await render();
    expect(messages()).toHaveLength(1);
  });
});
