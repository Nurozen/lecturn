import { type AuthSessionState, EnvironmentId } from "@lecturn/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({ permissions: [] as string[], config: null as unknown }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("@lecturn/client-runtime/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lecturn/client-runtime/state/session")>()),
  createEnvironmentSessionAtoms: () => ({
    sessionStateAtom: () =>
      Atom.make(
        AsyncResult.success({
          authenticated: true,
          scopes: [],
          permissions: host.permissions,
        } as unknown as AuthSessionState),
      ),
    initialConfigValueAtom: () => Atom.make(host.config),
  }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => Atom.make(host.config) },
}));

import { canLinkToConnect, canUpdateConnect } from "./connectPermissions";

const environmentId = EnvironmentId.make("environment");
const current = { environment: { capabilities: { accessTokenRenewal: true } } };
const older = { environment: { capabilities: {} } };

it.each([
  ["a current host granting both", ["relay:write", "relay:configure"], current, true, true],
  ["a current host granting only relay:write", ["relay:write"], current, true, false],
  ["an older host, which never reports relay:configure", ["relay:write"], older, true, true],
  ["an older host granting only relay:read", ["relay:read"], older, false, false],
  ["a host granting only relay:configure", ["relay:configure"], current, false, false],
] as const)("answers for %s", (_name, permissions, config, update, link) => {
  host.permissions = [...permissions];
  host.config = config;
  expect(canUpdateConnect(environmentId)).toBe(update);
  expect(canLinkToConnect(environmentId)).toBe(link);
});
