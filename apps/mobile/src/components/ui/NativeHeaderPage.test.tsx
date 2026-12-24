import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// The compiler transform inlines `Platform.OS`; the package script runs this file per platform.
const harness = vi.hoisted(() => ({
  platform: { OS: process.env.LECTURN_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios" },
  canGoBack: true,
  goBack: vi.fn(),
  togglePrimarySidebar: vi.fn(),
  sidebarToggle: true,
}));

vi.mock("react-native", () => ({
  Platform: harness.platform,
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  Keyboard: { dismiss: () => {} },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ canGoBack: () => harness.canGoBack, goBack: harness.goBack }),
  useIsFocused: () => true,
}));
// The real Android bar; the platform file is what Metro resolves `./AppBar` to on Android.
vi.mock("./AppBar", async () => {
  const android = await vi.importActual<typeof import("./AppBar.android")>("./AppBar.android");
  return {
    AppBar: harness.platform.OS === "android" ? android.AppBar : () => <p>iOS AppBar</p>,
  };
});
vi.mock("./AndroidScreenHeader.android", () => ({
  AndroidHeaderIconButton: (props: { accessibilityLabel: string; onPress?: () => void }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress} />
  ),
  AndroidScreenHeader: (props: {
    readonly title: string;
    readonly leading?: ReactNode;
    readonly onBack?: () => void;
  }) => (
    <header>
      {props.onBack ? (
        <button type="button" aria-label="Navigate up" onClick={props.onBack} />
      ) : null}
      {props.leading}
      <h1>{props.title}</h1>
    </header>
  ),
}));
vi.mock("./WorkspaceAppBar.android", () => ({
  useHasWorkspaceAppBar: () => false,
  WorkspaceAppBar: () => <p>workspace bar</p>,
}));
vi.mock("./Menu", () => ({ Menu: (props: { readonly children?: ReactNode }) => props.children }));
vi.mock("./ScreenHeaderButton.android", () => ({ ScreenHeaderButton: () => null }));
vi.mock("./SearchField", () => ({ SearchField: () => null }));
vi.mock("./Button", () => ({ Button: () => null }));
vi.mock("../../features/layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("./useToolbarLayout", () => ({
  useToolbarLayout: () => ({ height: 48, paddingTop: 0, paddingBottom: 0 }),
}));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../features/layout/useSidebarToggle", () => ({
  useSidebarToggle: () =>
    harness.sidebarToggle
      ? {
          visible: false,
          accessibilityLabel: "Show sidebar",
          icon: "sidebar.left",
          onPress: harness.togglePrimarySidebar,
        }
      : null,
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { NativeHeaderPage } from "./NativeHeaderPage";

const roots: Root[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  harness.canGoBack = true;
  harness.sidebarToggle = true;
  harness.goBack.mockClear();
  harness.togglePrimarySidebar.mockClear();
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

const android = harness.platform.OS === "android";

function render(element: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

const page = (onBack?: () => void) => (
  <NativeHeaderPage title="Pull request watch" onBack={onBack}>
    <main>Watch</main>
  </NativeHeaderPage>
);

it.runIf(android)("draws one Android app bar with the sidebar toggle above the page", () => {
  const container = render(page());

  expect(container.querySelectorAll("header")).toHaveLength(1);
  expect(container.textContent).not.toContain("workspace bar");
  expect(container.querySelector("h1")?.textContent).toBe("Pull request watch");
  expect(container.querySelector("header + main")?.textContent).toBe("Watch");
  act(() => container.querySelector<HTMLElement>("[aria-label='Show sidebar']")?.click());
  expect(harness.togglePrimarySidebar).toHaveBeenCalledOnce();
  act(() => container.querySelector<HTMLElement>("[aria-label='Navigate up']")?.click());
  expect(harness.goBack).toHaveBeenCalledOnce();
});

it.runIf(android)("goes back only when the stack can, unless the page owns Back", () => {
  harness.canGoBack = false;
  const container = render(page());
  act(() => container.querySelector<HTMLElement>("[aria-label='Navigate up']")?.click());
  expect(harness.goBack).not.toHaveBeenCalled();

  const onBack = vi.fn();
  const owned = render(page(onBack));
  act(() => owned.querySelector<HTMLElement>("[aria-label='Navigate up']")?.click());
  expect(onBack).toHaveBeenCalledOnce();
});

it.runIf(android)("leaves the toggle out where no sidebar sits beside the pane", () => {
  harness.sidebarToggle = false;
  const container = render(page());

  expect(container.querySelectorAll("header")).toHaveLength(1);
  expect(container.querySelector("[aria-label='Show sidebar']")).toBeNull();
});

it.runIf(!android)("draws the same AppBar on iOS, which writes the route's native bar", () => {
  const container = render(page());

  expect(container.querySelectorAll("p")).toHaveLength(1);
  expect(container.textContent).toBe("iOS AppBarWatch");
});
