import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  act,
  cloneElement,
  Component,
  createRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("expo", () => ({ requireOptionalNativeModule: () => null, requireNativeView: () => null }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "26.0" },
  ScrollView: (props: { children?: ReactNode; ref?: Ref<HTMLDivElement> }) => (
    <div data-testid="scroll" ref={props.ref}>
      {props.children}
    </div>
  ),
}));
vi.mock("react-native-screens", () => ({
  ScrollViewMarker: (props: { children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("./scrollEdgeEffects", () => ({ nativeHeaderScrollEdgeEffects: () => undefined }));

import { NativeScrollView, renderNativeScrollView } from "./NativeScrollViewMarker";

type RenderScroll = (props: object) => ReactElement<{ ref?: Ref<HTMLDivElement> }>;

/** Calls the prop the way VirtualizedList.render does: as a function, then clones cells in. */
class ReactNativeList extends Component<{
  readonly renderScrollComponent: RenderScroll;
  readonly scrollRef: Ref<HTMLDivElement>;
}> {
  override render() {
    return cloneElement(
      this.props.renderScrollComponent({}),
      { ref: this.props.scrollRef },
      <p>cell</p>,
    );
  }
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

it("renders a React Native list's cells inside the scroll view, with its ref", () => {
  const scrollRef = createRef<HTMLDivElement>();
  act(() =>
    root.render(
      <ReactNativeList
        renderScrollComponent={renderNativeScrollView as RenderScroll}
        scrollRef={scrollRef}
      />,
    ),
  );
  const scroll = container.querySelector('[data-testid="scroll"]');
  expect(scroll?.textContent).toBe("cell");
  expect(scrollRef.current).toBe(scroll);
});

it("cannot hand a React Native list the compiled component itself", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() =>
    act(() =>
      root.render(
        <ReactNativeList
          renderScrollComponent={NativeScrollView as RenderScroll}
          scrollRef={null}
        />,
      ),
    ),
  ).toThrow(/Invalid hook call|useMemoCache|321/);
  vi.restoreAllMocks();
});

it("every React Native list takes its scroll view through the render function", () => {
  const source = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
  const offenders = NodeFS.readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
    .filter((file) => {
      const code = NodeFS.readFileSync(NodePath.join(source, file), "utf8");
      return (
        /<(?:Animated\.)?(?:FlatList|SectionList|VirtualizedList)\b/.test(code) &&
        /renderScrollComponent=\{(?!renderNativeScrollView\})/.test(code)
      );
    });
  expect(offenders).toEqual([]);
});
