import {
  AuthAccessStreamEvent,
  DEFAULT_SERVER_SETTINGS,
  ServerSettings,
  type ServerSettingsPatch,
} from "@lecturn/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { hostHoldsConnectDevices, turnOnConnectDeviceApproval } from "./connectDeviceApproval";

const decodeAccess = Schema.decodeUnknownSync(AuthAccessStreamEvent);
const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeSettings = Schema.encodeUnknownSync(ServerSettings);

const accessAnswer = (payload: object) =>
  decodeAccess({
    version: 1,
    revision: 1,
    type: "snapshot",
    payload: { pairingLinks: [], clientSessions: [], ...payload },
  });

/** What a 0.0.52 host sends for any settings write: it has never heard of the setting. */
function settingsAnswerFrom0_0_52(): ServerSettings {
  const { requireConnectDeviceApproval: _unknownToHost, ...sent } = encodeSettings(
    DEFAULT_SERVER_SETTINGS,
  ) as Record<string, unknown>;
  return decodeSettings(sent);
}

type SaveOptions = {
  readonly onFailed?: () => void;
  readonly onSaved?: (saved?: ServerSettings) => void;
};

it("does not offer approval on a 0.0.52 host, although its setting reads as off", () => {
  expect(settingsAnswerFrom0_0_52().requireConnectDeviceApproval).toBe(false);
  expect(hostHoldsConnectDevices(accessAnswer({}))).toBe(false);
  expect(hostHoldsConnectDevices(null)).toBe(false);
});

it("offers approval on a host that sends its device list, also an empty one", () => {
  expect(hostHoldsConnectDevices(accessAnswer({ connectDevices: [] }))).toBe(true);
});

it("reports approval as off when a 0.0.52 host accepts the write and drops it", async () => {
  const update = vi.fn((_patch: ServerSettingsPatch, options?: SaveOptions) =>
    options?.onSaved?.(settingsAnswerFrom0_0_52()),
  );
  expect(await turnOnConnectDeviceApproval(update)).toBe(false);
  expect(update.mock.calls[0]?.[0]).toEqual({ requireConnectDeviceApproval: true });
});

it("reports approval as on only when the host sends it back as on", async () => {
  expect(
    await turnOnConnectDeviceApproval((_patch, options) =>
      options?.onSaved?.({ ...DEFAULT_SERVER_SETTINGS, requireConnectDeviceApproval: true }),
    ),
  ).toBe(true);
  expect(await turnOnConnectDeviceApproval((_patch, options) => options?.onFailed?.())).toBe(false);
  expect(await turnOnConnectDeviceApproval((_patch, options) => options?.onSaved?.())).toBe(false);
});
