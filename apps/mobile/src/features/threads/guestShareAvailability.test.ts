import { describe, expect, it } from "vite-plus/test";

import { canShareWithGuest, isGuestShareableThread } from "./guestShareAvailability";

describe("mobile guest sharing availability", () => {
  it("requires permission and the beta, and respects the environment's Connect policy", () => {
    const enabled = { settings: { guestSharingEnabled: true } };
    expect(canShareWithGuest(true, enabled)).toBe(true);
    expect(canShareWithGuest(false, enabled)).toBe(false);
    expect(canShareWithGuest(true, undefined)).toBe(false);
    expect(canShareWithGuest(true, { settings: { guestSharingEnabled: false } })).toBe(false);
    expect(
      canShareWithGuest(true, {
        ...enabled,
        managedPolicy: {
          organization: "Example",
          lockedSettings: [],
          limits: { connect: false },
        },
      }),
    ).toBe(false);
    expect(
      canShareWithGuest(true, {
        ...enabled,
        managedPolicy: { organization: "Example", lockedSettings: [] },
      }),
    ).toBe(true);
  });

  it("offers a guest link on ordinary threads only", () => {
    const appProject = { appBinding: { appId: "app" } };
    const squire = { squire: { squireId: "squire-1", role: "home" } };
    expect(isGuestShareableThread({}, null)).toBe(true);
    expect(isGuestShareableThread(null, null)).toBe(false);
    expect(isGuestShareableThread(squire, {})).toBe(false);
    expect(isGuestShareableThread({}, appProject)).toBe(false);
  });
});
