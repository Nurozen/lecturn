import { m } from "~/i18n/messages";
import { describe, expect, it } from "vite-plus/test";
import { relayHealthLabel, relayHealthStatus } from "./RelaySettings.logic";

const linked = { linked: true, managedTunnel: true, checking: false, offline: false } as const;
describe("relayHealthLabel", () => {
  it("shows a device lease conflict even when stale discovery says online", () => {
    expect(
      relayHealthLabel(
        {
          ...linked,
          availability: "online",
          deviceRelayConflict: "Another installation holds this device relay",
        },
        m,
      ),
    ).toBe("Relay in use by another installation");
    expect(
      relayHealthLabel(
        {
          ...linked,
          linked: false,
          deviceRelayConflict: "Another installation holds this device relay",
        },
        m,
      ),
    ).toBe("Relay in use by another installation");
  });
  it("does not mistake a configured link for online health", () => {
    expect(relayHealthLabel(linked, m)).toContain("sign in");
    expect(relayHealthLabel({ ...linked, availability: "online" }, m)).toContain("Online");
    expect(relayHealthLabel({ ...linked, availability: "offline" }, m)).toContain("Offline");
  });
  it("does not show stale online status during refresh or client outage", () => {
    expect(relayHealthLabel({ ...linked, availability: "online", checking: true }, m)).toContain(
      "Checking",
    );
    expect(relayHealthLabel({ ...linked, availability: "online", offline: true }, m)).toContain(
      "client is offline",
    );
    expect(relayHealthLabel({ ...linked, availability: "online", error: "Unauthorized" }, m)).toBe(
      "Unauthorized",
    );
  });
  it("distinguishes activity-only publishing and unlinking from a failed relay", () => {
    expect(relayHealthLabel({ ...linked, managedTunnel: false }, m)).toContain(
      "Activity publishing only",
    );
    expect(relayHealthLabel({ ...linked, linked: false }, m)).toBe("Not linked");
  });
});

describe("relay health indicator", () => {
  it("never shows healthy green from stale online discovery", () => {
    const online = { ...linked, availability: "online" as const };
    expect(relayHealthStatus(online, m).tone).toBe("online");
    expect(relayHealthStatus({ ...online, checking: true }, m).tone).toBe("checking");
    expect(relayHealthStatus({ ...online, offline: true }, m).tone).toBe("offline");
    expect(relayHealthStatus({ ...online, linked: false }, m).tone).toBe("inactive");
    expect(relayHealthStatus({ ...online, managedTunnel: false }, m).tone).toBe("inactive");
    expect(relayHealthStatus({ ...online, error: "Unauthorized" }, m).tone).toBe("error");
    expect(relayHealthStatus({ ...online, deviceRelayConflict: "In use" }, m).tone).toBe("error");
  });
  it("distinguishes unknown health from an offline or checking environment", () => {
    expect(relayHealthStatus(linked, m).tone).toBe("inactive");
    expect(relayHealthStatus({ ...linked, availability: "checking" }, m).tone).toBe("checking");
    expect(relayHealthStatus({ ...linked, availability: "offline" }, m).tone).toBe("offline");
    expect(relayHealthStatus({ ...linked, availability: "error" }, m).tone).toBe("error");
  });
});
