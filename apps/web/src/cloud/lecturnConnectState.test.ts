import { expect, it } from "vite-plus/test";

import { resolveLecturnConnectTurnOn } from "./lecturnConnectState";

const desktop = {
  desktopApp: true,
  linkableHere: true,
  localBrowser: false,
  cloudConfigured: true,
  canReadRelay: true,
  canWriteRelay: true,
  connectDenial: undefined,
};

it.each([
  ["the desktop app's own backend", desktop, "here"],
  // An SSH port forward looks like loopback, so only the server can tell it from its own session.
  ["a saved or SSH computer in the desktop app", { ...desktop, linkableHere: false }, "on-host"],
  // The server signs a link proof for a browser on its own machine, never for a remote one.
  [
    "a browser on the host",
    { ...desktop, desktopApp: false, linkableHere: false, localBrowser: true },
    "here",
  ],
  ["a remote browser", { ...desktop, desktopApp: false }, "on-host"],
  ["a session that cannot change the link", { ...desktop, canWriteRelay: false }, "on-host"],
  ["a policy that turns Connect off", { ...desktop, connectDenial: "Off by policy" }, "policy"],
] as const)("turns Lecturn Connect on where linking works: %s", (_name, input, kind) => {
  expect(resolveLecturnConnectTurnOn(input).kind).toBe(kind);
});
