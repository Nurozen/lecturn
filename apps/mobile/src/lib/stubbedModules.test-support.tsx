import * as Gt from "gt-react-native";
import * as React from "react";
import * as ReactCompilerRuntime from "react/compiler-runtime";
import * as ReactJsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import * as Messages from "../i18n/messages";
import { loadCompiledMobileModule } from "./reactCompilerModule.test-support";

/**
 * Renders one real screen file with every import it does not name stubbed, so a test can read
 * what the screen hands its children without a native runtime.
 */

/** Callable, chainable, empty when spread, and blank when stringified or compared. */
export const unused: unknown = new Proxy(function unusedExport() {}, {
  get: (_, key) => {
    if (key === "__esModule") return true;
    if (key === "prototype") return undefined;
    if (key === Symbol.toPrimitive) return () => "";
    if (key === Symbol.iterator) return () => [][Symbol.iterator]();
    return unused;
  },
  apply: () => unused,
});
/** Rendered as a component, read as a namespace, or chained as a builder. */
const passthrough: unknown = new Proxy(function Passthrough() {}, {
  get: (_, key) => {
    if (key === "prototype" || key === "childContextTypes") return undefined;
    if (key === Symbol.toPrimitive) return () => "";
    return passthrough;
  },
  apply: (_, __, [props]) =>
    typeof props === "object" && props !== null ? <>{props.children}</> : passthrough,
});

export const stubbed = (overrides: Record<string, unknown> = {}) =>
  new Proxy(overrides, {
    get: (target, key) => {
      if (key === "__esModule") return true;
      if (typeof key === "string" && key in target) return target[key];
      return typeof key === "string" && /^([A-Z]|default$)/.test(key) ? passthrough : unused;
    },
  });

/** A record these tests name some fields of, with every other field stubbed. */
export const onlyTheFields = <T,>(fields: Record<string, unknown>): T =>
  new Proxy(fields, {
    get: (target, key) => (key in target ? target[key as string] : unused),
  }) as T;

export function loadStubbedModule(input: {
  readonly file: string;
  readonly modules: Record<string, unknown>;
  readonly expose?: readonly string[];
  /** Runs effects while rendering, for a screen whose whole work is an effect. */
  readonly runEffects?: boolean;
}): Record<string, unknown> {
  const modules = new Proxy(
    {
      react: {
        ...React,
        // Static markup rendering rejects a store subscription that has no server snapshot.
        useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
        ...(input.runEffects
          ? { useEffect: (run: () => unknown) => void run(), useEffectEvent: (run: unknown) => run }
          : {}),
      },
      "react/jsx-runtime": ReactJsxRuntime,
      "react/compiler-runtime": ReactCompilerRuntime,
      "gt-react-native": Gt,
      "../../i18n/messages": Messages,
      ...input.modules,
    } as Record<string, unknown>,
    {
      has: () => true,
      get: (target, key: string) => (key in target ? target[key] : stubbed()),
    },
  );
  return loadCompiledMobileModule({
    file: input.file,
    modules,
    ...(input.expose ? { expose: input.expose } : {}),
  }).exports;
}

/** Calls the component itself, because React copies a props object and would lose the stubs. */
export function renderStubbed(component: unknown, props: Record<string, unknown> = {}): string {
  const Rendered = () => (component as (props: unknown) => React.ReactNode)(onlyTheFields(props));
  return renderToStaticMarkup(<Rendered />);
}
