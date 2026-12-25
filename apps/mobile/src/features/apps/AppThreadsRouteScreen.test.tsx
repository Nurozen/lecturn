import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  workspaceBack: () => {},
  pageBack: null as (() => void) | null,
  screenBack: null as (() => void) | null,
}));

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: { readonly title: string }) => <h2>{props.title}</h2>,
}));
vi.mock("../../components/ui/NativeHeaderPage", () => ({
  NativeHeaderPage: (props: {
    readonly title: string;
    readonly onBack?: () => void;
    readonly children: ReactNode;
  }) => {
    harness.pageBack = props.onBack ?? null;
    return <section data-title={props.title}>{props.children}</section>;
  },
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useAndroidWorkspaceBack: () => harness.workspaceBack,
}));
vi.mock("./AppThreadsScreen", () => ({
  AppThreadsScreen: (props: { readonly appId: string; readonly onBack: () => void }) => {
    harness.screenBack = props.onBack;
    return <h2>{props.appId}</h2>;
  },
}));

import { AppThreadsRouteScreen } from "./AppThreadsRouteScreen";

const render = (appId: string) =>
  renderToStaticMarkup(
    <AppThreadsRouteScreen
      {...({ route: { params: { appId } } } as Parameters<typeof AppThreadsRouteScreen>[0])}
    />,
  );

it("draws the bar on the unknown-app guard, with Back to the Apps list", () => {
  expect(render("Not An Id")).toBe(
    '<section data-title=""><div><h2>App not found</h2></div></section>',
  );
  expect(harness.pageBack).toBe(harness.workspaceBack);
});

it("hands the Apps list Back to the app's page, which draws its bar", () => {
  expect(render("com.example.notes")).toBe("<h2>com.example.notes</h2>");
  expect(harness.screenBack).toBe(harness.workspaceBack);
});
