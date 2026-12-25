import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Pressable: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  View: (props: { readonly className?: string; readonly children?: ReactNode }) => (
    <div className={props.className}>{props.children}</div>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <p>{props.children}</p>,
}));
vi.mock("../../components/NewThreadButton", () => ({ NewThreadButton: () => null }));
vi.mock("../../components/ui/FloatingActionButton", () => ({ FloatingActionButton: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));

import { WorkspaceEmptyDetail } from "./WorkspaceEmptyDetail";

it.each(["threads", "apps", "pullRequests"] as const)(
  "draws the Android %s empty detail on the content-card surface, not the darkest one",
  (tab) => {
    const markup = renderToStaticMarkup(<WorkspaceEmptyDetail tab={tab} />);
    expect(markup).toContain("rounded-t-[28px] bg-sheet-solid");
    expect(markup).not.toContain("bg-screen");
  },
);
