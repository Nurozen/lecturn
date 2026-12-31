import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    values: new Map<unknown, unknown>(),
    capabilities: {} as Record<string, boolean>,
    choose: vi.fn(),
    confirm: vi.fn(),
    atoms: {
      raw: { name: "voiceGrant" },
      active: { name: "activeVoiceGrant" },
      transcriber: { name: "localVoiceTranscriber" },
      preferences: { name: "preferences" },
      permission: { name: "permission" },
      connection: { name: "connection" },
      cloudConnection: { name: "cloudConnection" },
    },
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Platform: { OS: "ios" },
  Linking: { openSettings: () => {} },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: Children },
  ReduceMotion: { System: "system" },
  useAnimatedStyle: () => ({}),
  withTiming: (value: number) => value,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-audio", () => ({
  getRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  requestRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => mocks.values.get(atom),
  useAtomSet: () => () => {},
}));
vi.mock("../../lib/permissionStatusAtom", () => ({
  makePermissionStatusAtom: () => mocks.atoms.permission,
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: mocks.atoms.preferences,
  saveMobilePreferences: {},
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => {} }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    isReady: true,
    environments: [
      {
        environmentId: "relay-host",
        label: "Relay host",
        displayUrl: "relay.test",
        connection: { phase: "connected" },
        serverConfig: { environment: { capabilities: { ...mocks.capabilities } } },
      },
    ],
  }),
}));
vi.mock("../voice-input/voiceDestination", () => ({
  activeVoiceGrantAtom: mocks.atoms.active,
  chooseVoiceDestination: mocks.choose,
  hasEnvironmentVoiceCapture: true,
  voiceConnectionAtom: () => mocks.atoms.connection,
  cloudVoiceConnectionAtom: () => mocks.atoms.cloudConnection,
  voiceGrantAtom: mocks.atoms.raw,
}));
vi.mock("../voice-input/VoiceInputProvider", () => ({
  deviceMicrophoneOrder: () => [],
  localVoiceTranscriberAtom: mocks.atoms.transcriber,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
}));
vi.mock("../../components/ui/ListRowLayout", () => ({ ListRowLayout: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: () => null }));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: {
    label: string;
    selected: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      role="radio"
      aria-checked={props.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: () => {}, confirm: mocks.confirm }));
vi.mock("./CloudVoiceSection", () => ({
  CloudVoiceChoice: ({ environment, open }: { environment: { label: string }; open: boolean }) => (
    <p>
      Cloud dictation on {environment.label} {open ? "open" : "closed"}
    </p>
  ),
}));
vi.mock("./VoiceModelSection", () => ({
  LocalModelChoice: ({ label }: { label: string }) => <p>Models on {label}</p>,
}));
vi.mock("../home/thread-swipe-actions", () => ({ ThreadSwipeable: () => null }));
vi.mock("./components/SettingsDragHandle", () => ({ SettingsDragHandle: () => null }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));

import { SettingsVoiceRouteScreen } from "./SettingsVoiceRouteScreen";

const grant = {
  id: "grant-1",
  destination: { kind: "environment", environmentId: "relay-host" },
  accountId: "account-a",
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.values = new Map<unknown, unknown>([
    [mocks.atoms.transcriber, null],
    [mocks.atoms.preferences, AsyncResult.success({ microphones: [] })],
    [mocks.atoms.permission, "granted"],
    [mocks.atoms.connection, {}],
    [mocks.atoms.cloudConnection, null],
  ]);
  mocks.capabilities = { voiceTranscription: true };
  mocks.choose.mockReset();
  mocks.confirm.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
});

const radio = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (button) => button.textContent === label,
  )!;

it("shows This device when the stored grant was dropped for a changed Connect owner", () => {
  // The stored grant names account-a, but the environment's owner changed, so none is in effect.
  mocks.values.set(mocks.atoms.raw, grant);
  mocks.values.set(mocks.atoms.active, null);
  act(() => root.render(<SettingsVoiceRouteScreen />));

  expect(radio("This device").getAttribute("aria-checked")).toBe("true");
  expect(radio("Relay host").getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).toContain("Dictation on this device needs");
  expect(container.textContent).not.toContain("Models on Relay host");

  // One tap re-grants the environment, now to its new owner.
  act(() => radio("Relay host").click());
  expect(mocks.confirm).toHaveBeenCalledOnce();
  mocks.confirm.mock.calls[0]![0].onConfirm();
  expect(mocks.choose).toHaveBeenCalledWith("relay-host");
});

it("marks the environment chosen while its grant is in effect", () => {
  mocks.values.set(mocks.atoms.raw, grant);
  mocks.values.set(mocks.atoms.active, grant);
  act(() => root.render(<SettingsVoiceRouteScreen />));

  expect(radio("This device").getAttribute("aria-checked")).toBe("false");
  expect(radio("Relay host").getAttribute("aria-checked")).toBe("true");
  expect(container.textContent).not.toContain("Dictation on this device needs");
  expect(container.textContent).toContain("Models on Relay host");
});

it("offers no cloud dictation without the capability, even with a stored cloud grant", () => {
  mocks.values.set(mocks.atoms.raw, {
    id: "grant-cloud",
    destination: { kind: "cloud", environmentId: "relay-host", provider: "openai" },
    accountId: "account-a",
  });
  mocks.values.set(mocks.atoms.active, null);
  act(() => root.render(<SettingsVoiceRouteScreen />));
  expect(container.textContent).not.toContain("Cloud dictation on");
  expect(radio("This device").getAttribute("aria-checked")).toBe("true");

  // Nor beside a local grant, whose environment shows its method section.
  mocks.values.set(mocks.atoms.active, grant);
  act(() => root.render(<SettingsVoiceRouteScreen />));
  expect(container.textContent).toContain("Models on Relay host");
  expect(container.textContent).not.toContain("Cloud dictation on");

  mocks.capabilities = { voiceTranscription: true, cloudVoiceTranscription: true };
  act(() => root.render(<SettingsVoiceRouteScreen />));
  expect(container.textContent).toContain("Cloud dictation on Relay host closed");
});

it("opens the cloud providers for an environment that has no local model support", () => {
  mocks.values.set(mocks.atoms.active, null);
  mocks.values.set(mocks.atoms.connection, null);
  act(() => root.render(<SettingsVoiceRouteScreen />));
  expect(radio("Relay host").disabled).toBe(true);

  mocks.values.set(mocks.atoms.cloudConnection, {});
  mocks.capabilities = { cloudVoiceTranscription: true };
  act(() => root.render(<SettingsVoiceRouteScreen />));
  act(() => radio("Relay host").click());
  expect(mocks.confirm).not.toHaveBeenCalled();
  expect(mocks.choose).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Cloud dictation on Relay host open");
});
