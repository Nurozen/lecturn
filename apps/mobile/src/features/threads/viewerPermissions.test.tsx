import * as Contracts from "@lecturn/contracts";
import { EnvironmentId, RuntimeRequestId } from "@lecturn/contracts";
import * as Option from "effect/Option";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { loadStubbedModule, renderStubbed, stubbed } from "../../lib/stubbedModules.test-support";
import * as MenuActionItems from "../../components/ui/menuActionItems";
import * as ThreadQueueControlPresentation from "./threadQueueControlPresentation";

/** Whether this connection may change threads, which each screen below reads its own way. */
let canOperate = true;
/** The host said no; unlike `!canOperate`, never true while it is offline. */
let denied = false;
let buttons: Array<{ readonly label: string; readonly disabled?: boolean }> = [];
let inputs = 0;
beforeEach(() => {
  canOperate = true;
  denied = false;
  buttons = [];
  inputs = 0;
});
const enabledButtons = () =>
  buttons.filter((button) => button.disabled !== true).map((button) => button.label);
const Button = (props: (typeof buttons)[number]) => {
  buttons.push(props);
  return null;
};
const Menu = (props: {
  readonly actions: ReadonlyArray<{
    readonly title: string;
    readonly attributes?: { readonly disabled?: boolean };
  }>;
}) => {
  for (const { title, attributes } of props.actions) {
    buttons.push({ label: title, disabled: attributes?.disabled === true });
  }
  return null;
};
const Input = () => {
  inputs += 1;
  return null;
};
const queue = {
  isHeld: true,
  canSendNow: true,
  queuedRuns: [{ run: { id: "run-1" }, text: "Later", attachments: [] }],
};
const shared = {
  "@effect/atom-react": {
    useAtomValue: (atom: unknown) =>
      atom === "permission" ? canOperate : atom === "queue" ? queue : null,
  },
  "../../components/ui/Button": { Button },
  "../../state/session": {
    useEnvironmentScope: () => canOperate,
    useEnvironmentScopeDenied: () => denied,
  },
};
const environmentId = EnvironmentId.make("mac");

const { SecretRequestCard } = loadStubbedModule({
  file: "src/features/threads/SecretRequestCard.tsx",
  modules: {
    ...shared,
    "@lecturn/client-runtime/secret-request": {
      secretRequestDisplay: () => ({ kind: "pending" }),
      secretRequestInputs: () => [{ key: "value", label: "Value", secret: true }],
      secretRequestSources: () => [],
      secretRequestAnswerInput: () => ({}),
      secretRequestLink: () => null,
      secretRequestPrivacyNote: () => "Kept private",
      secretRequestValue: () => "",
    },
    "../../components/ui/SecretTextInput": { SecretTextInput: Input },
    "../../state/server": {
      serverEnvironment: {
        answerSecretRequest: { permissionAtom: () => "permission" },
        configValueAtom: () => "config",
      },
    },
  },
});
const { SetupDetailsSheet } = loadStubbedModule({
  file: "src/features/threads/worktree-setup-card.tsx",
  modules: shared,
  expose: ["SetupDetailsSheet"],
});
const { PendingUserInputCard } = loadStubbedModule({
  file: "src/features/threads/PendingUserInputCard.tsx",
  modules: shared,
});
const { ThreadQueueSheet } = loadStubbedModule({
  file: "src/features/threads/ThreadQueueControl.tsx",
  modules: {
    ...shared,
    "@lecturn/client-runtime/queued-run-edit": stubbed({ queuedRunEditBlockedReason: () => null }),
    "../../components/ui/Menu": { Menu },
    "../../state/threads": stubbed({
      environmentThreadDetails: stubbed({ queueWorkflowAtom: () => "queue" }),
    }),
    "./threadQueueControlPresentation": ThreadQueueControlPresentation,
  },
});
let nameEditable: boolean | null = null;
const { ProjectOverviewContent } = loadStubbedModule({
  file: "src/features/settings/SettingsProjectOverviewRouteScreen.tsx",
  expose: ["ProjectOverviewContent"],
  modules: {
    ...shared,
    "../../state/session": {
      useEnvironmentScope: () => canOperate,
      useEnvironmentsWithScope: () => new Set(canOperate ? [environmentId] : []),
    },
    "../../components/ui/AppText": stubbed({
      AppTextInput: (props: { readonly editable: boolean }) => {
        nameEditable = props.editable;
        return null;
      },
    }),
  },
});
const { DevicePreviewScreen } = loadStubbedModule({
  file: "src/features/devices/DevicePreviewRouteScreen.tsx",
  modules: {
    ...shared,
    "../../components/ui/Menu": { Menu },
    "../../components/ui/menuActionItems": MenuActionItems,
    "../../state/device": stubbed({
      deviceEnvironment: stubbed({ shutdown: { permissionAtom: () => "permission" } }),
    }),
    "./threadDevicePreviews": stubbed({
      selectedThreadDevicePreview: () => ({ key: "phone", name: "Phone", session: {} }),
    }),
  },
});
const { BrowserTabMenu } = loadStubbedModule({
  file: "src/features/browser/BrowserTabMenu.tsx",
  modules: {
    ...shared,
    "@lecturn/contracts": Contracts,
    "@lecturn/shared/previewViewport": { PREVIEW_VIEWPORT_PRESETS: [] },
    "../../components/ui/Menu": { Menu },
    "../../state/preview": stubbed({
      previewEnvironment: stubbed({
        adjust: { permissionAtom: () => "permission" },
        close: { permissionAtom: () => "permission" },
      }),
    }),
    "./browserTabs": { browserTabUrl: () => null, loopbackUrlForDevice: () => null },
  },
});
let setupActions: Record<string, unknown> | null = null;
const { ThreadRouteContent } = loadStubbedModule({
  file: "src/features/threads/ThreadRouteScreen.tsx",
  expose: ["ThreadRouteContent"],
  modules: {
    ...shared,
    "../../state/use-thread-selection": stubbed({
      useThreadSelection: () =>
        stubbed({
          selectedThread: stubbed({ environmentId, id: "thread-1" }),
          selectedThreadCreation: null,
          selectedThreadProject: stubbed({ workspaceRoot: "/work" }),
        }),
    }),
    "./use-worktree-setup": {
      useWorktreeSetup: () => ({ visible: { phase: "running" } }),
    },
    "effect/Option": Option,
    "./ThreadScreenHost": stubbed({
      ThreadScreenBinding: (props: { readonly worktreeSetup: Record<string, unknown> }) => {
        setupActions = props.worktreeSetup;
        return null;
      },
    }),
  },
});

describe("a viewer who may not change the thread", () => {
  it.each([
    [true, 1, ["Save securely", "Decline"]],
    [false, 0, []],
  ])("answers a secret request: %s", (allowed, fields, actions) => {
    canOperate = allowed;
    const markup = renderStubbed(SecretRequestCard, {
      environmentId,
      projectedItem: {
        item: { type: "secret_request", label: "API key", reason: "To deploy" },
        visibility: "local",
      },
    });
    expect(markup).toContain("API key");
    expect(inputs).toBe(fields);
    expect(enabledButtons()).toEqual(actions);
    expect(markup.includes("Only someone who can run agents")).toBe(!allowed);
  });

  it.each([
    [() => {}, ["Cancel setup"]],
    [null, []],
  ])("cancels a worktree setup only when given the action", (onCancel, actions) => {
    renderStubbed(SetupDetailsSheet, {
      snapshot: { phase: "running", stages: [], error: null },
      turnStarted: false,
      onCancel,
      onWorkLocally: null,
    });
    expect(enabledButtons()).toEqual(actions);
  });

  it.each([
    ["a member", true, async () => {}, true],
    ["a viewer", false, async () => {}, false],
    ["a Squire's home thread", true, null, false],
  ])("dismisses a question as %s: %s", (_name, allowed, onDismiss, offered) => {
    renderStubbed(PendingUserInputCard, {
      canOperateThread: allowed,
      onDismiss,
      answers: null,
      respondingUserInputId: null,
      pendingUserInput: {
        requestId: RuntimeRequestId.make("request"),
        responseCapability: "resumable",
        dismissible: true,
        questions: [],
      },
    });
    expect(enabledButtons().includes("Dismiss without answering")).toBe(offered);
  });

  it.each([
    ["an owner", true, false, ["Resume queue", "Send now", "Edit", "Remove"]],
    ["an owner whose host is offline", false, false, ["Edit"]],
    ["a viewer", false, true, []],
  ])("changes the message queue: %s", (_who, allowed, refused, actions) => {
    canOperate = allowed;
    denied = refused;
    renderStubbed(ThreadQueueSheet, {
      route: { params: { environmentId, threadId: "thread-1" } },
    });
    expect(enabledButtons()).toEqual(actions);
  });

  it.each([true, false])("cancels a worktree's setup or works locally: %s", (allowed) => {
    canOperate = allowed;
    renderStubbed(ThreadRouteContent, {
      selectedThreadDetailState: stubbed({
        data: Option.some({ messages: [{ role: "user" }], runs: [], thread: {} }),
      }),
    });
    expect(typeof setupActions?.onCancel === "function").toBe(allowed);
    expect(typeof setupActions?.onWorkLocally === "function").toBe(allowed);
  });

  it.each([true, false])("renames a project: %s", (allowed) => {
    canOperate = allowed;
    renderStubbed(ProjectOverviewContent, {
      group: { members: [{ project: { environmentId, id: "project" } }] },
      members: [{ environmentId, id: "project", title: "Project", workspaceRoot: "/work" }],
      environments: [],
      connectedTargets: [],
    });
    expect(nameEditable).toBe(allowed);
  });

  it.each([
    [true, ["Hard reload", "Appearance", "Zoom (100%)", "Viewport", "Site data", "Close tab"]],
    [false, ["Close tab"]],
  ])("changes a streamed browser tab: %s", (allowed, offered) => {
    canOperate = allowed;
    renderStubbed(BrowserTabMenu, {
      environmentId,
      tab: { threadId: "thread-1", tabId: "tab-1", zoomFactor: 1 },
      streaming: true,
      onPaste: undefined,
      onReleaseControl: undefined,
    });
    expect(buttons.map((button) => button.label)).toEqual(offered);
    expect(enabledButtons().includes("Close tab")).toBe(allowed);
  });

  it.each([true, false])("shuts a device down: %s", (allowed) => {
    canOperate = allowed;
    renderStubbed(DevicePreviewScreen, { environmentId, threadId: "thread-1", onMaximize: null });
    expect(buttons.map((button) => button.label)).toContain("Shut down device");
    expect(enabledButtons().includes("Shut down device")).toBe(allowed);
  });
});
