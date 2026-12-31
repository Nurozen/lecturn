import * as UsageFormat from "@lecturn/shared/usageFormat";
import * as Gt from "gt-react-native";
import * as React from "react";
import * as ReactCompilerRuntime from "react/compiler-runtime";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vite-plus/test";

import * as Messages from "../../i18n/messages";
import { loadCompiledMobileModule } from "../../lib/reactCompilerModule.test-support";
import * as ThreadRouteControlsModule from "./threadRouteControls";

interface InlineControlProps {
  readonly label?: string;
  readonly accessibilityLabel?: string;
  readonly selected?: boolean;
  readonly onPress?: () => void;
}
let controls: InlineControlProps[] = [];
let commandMenu: { readonly onOpenModelPicker?: () => void } | null = null;

// What the composer reads but this test does not look at.
const unused: unknown = new Proxy(function unusedExport() {}, {
  get: (_, key) => {
    if (key === "__esModule") return true;
    if (key === "prototype") return undefined;
    if (key === Symbol.toPrimitive) return () => "";
    if (key === Symbol.iterator) return () => [][Symbol.iterator]();
    return unused;
  },
  apply: () => unused,
});
const passthrough: unknown = new Proxy(function Passthrough() {}, {
  get: (_, key) => {
    // React reads these off a component and warns when they are set.
    if (key === "prototype" || /context|derived/i.test(String(key))) return undefined;
    if (key === Symbol.toPrimitive) return () => "";
    return passthrough;
  },
  apply: (_, __, [props]) =>
    typeof props === "object" && props !== null ? <>{props.children}</> : passthrough,
});
const stubbed = (overrides: Record<string, unknown> = {}) =>
  new Proxy(overrides, {
    get: (target, key) => {
      if (key === "__esModule") return true;
      if (typeof key === "string" && key in target) return target[key];
      return typeof key === "string" && /^([A-Z]|default$)/.test(key) ? passthrough : unused;
    },
  });

let Composer: (props: Record<string, unknown>) => React.ReactNode;
beforeAll(() => {
  const modules: Record<string, unknown> = {
    react: {
      ...React,
      useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
    },
    "react/jsx-runtime": ReactJsxRuntime,
    "react/compiler-runtime": ReactCompilerRuntime,
    "gt-react-native": Gt,
    "../../i18n/messages": Messages,
    "@lecturn/shared/usageFormat": UsageFormat,
    "./threadRouteControls": ThreadRouteControlsModule,
    "./use-composer-command-menu": stubbed({
      useComposerCommandMenu: (input: { readonly onOpenModelPicker?: () => void }) => {
        commandMenu = input;
        return unused;
      },
    }),
    "../../components/ComposerToolbar": stubbed({
      ComposerInlineControl: (props: InlineControlProps) => {
        controls.push(props);
        return null;
      },
    }),
  };
  const exports = loadCompiledMobileModule({
    file: "src/features/threads/ThreadComposer.tsx",
    modules: new Proxy(modules, {
      has: () => true,
      get: (target, key: string) => (key in target ? target[key] : stubbed()),
    }),
  }).exports;
  Composer = exports.ThreadComposer as typeof Composer;
});

function renderComposer(
  compactBeforeSend: Record<string, unknown> | null,
  threadControls?: ThreadRouteControlsModule.ThreadRouteControls,
) {
  controls = [];
  commandMenu = null;
  const props = {
    draftMessage: "",
    draftAttachments: [],
    canOperateThread: true,
    activeThreadBusy: false,
    canStopThread: false,
    onResumeQueue: null,
    queuedEdit: null,
    compactBeforeSend,
    controls: threadControls,
  };
  const Rendered = () =>
    Composer(
      new Proxy(props as Record<string, unknown>, {
        get: (target, key) => (key in target ? target[key as string] : unused),
      }),
    );
  renderToStaticMarkup(<Rendered />);
  return controls.filter((control) => control.accessibilityLabel?.startsWith("Next send"));
}

// The strip above the composer that used to say this is gone, so the chip is the only sign.
it("says in the composer that the next send compacts, and lets the user keep the history", () => {
  const toggleKeepFullHistory = vi.fn();
  const [chip] = renderComposer({ tokens: 248_000, keepFullHistory: false, toggleKeepFullHistory });
  expect(chip).toMatchObject({
    label: "248K",
    selected: true,
    accessibilityLabel: "Next send compacts 248K tokens of history first",
  });
  chip!.onPress!();
  expect(toggleKeepFullHistory).toHaveBeenCalledOnce();

  expect(
    renderComposer({ tokens: 248_000, keepFullHistory: true, toggleKeepFullHistory }),
  ).toMatchObject([
    { selected: false, accessibilityLabel: "Next send keeps all 248K tokens of history" },
  ]);
  expect(renderComposer(null)).toEqual([]);
});

it("hands /model its picker only where the thread allows the model picker", () => {
  renderComposer(null);
  expect(commandMenu?.onOpenModelPicker).toBeTypeOf("function");
  renderComposer(null, ThreadRouteControlsModule.SQUIRE_THREAD_CONTROLS);
  expect(commandMenu).not.toBeNull();
  expect(commandMenu?.onOpenModelPicker).toBeUndefined();
});
