import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@lecturn/contracts";
import { formatAppReferenceHref, parseAppReferenceHref } from "@lecturn/shared/appReferences";
import {
  formatAssistantCitationHref,
  serializeAssistantCitation,
} from "@lecturn/shared/assistantCitations";
import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { markdownWithAppReferences } from "../lib/markdownDocument";
import { SelectableMarkdownText } from "./SelectableMarkdownText";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

vi.mock("react-native", () => ({
  Image: { resolveAssetSource: () => ({ uri: "asset://icon" }) },
  Platform: { OS: "ios", select: (values: Record<string, unknown>) => values.ios },
  Share: { share: vi.fn() },
  StyleSheet: { hairlineWidth: 1, create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-enriched-markdown", () => ({
  // Reports and draws every Markdown link, with the pill the app gave for its address.
  EnrichedMarkdownText: (props: {
    markdown: string;
    onLinksChange: (links: Array<{ url: string }>) => void;
    onLinkPress?: (event: { url: string }) => void;
    linkPillContent: Record<string, { label?: string; iconUri?: string }>;
  }) => {
    const { markdown, onLinksChange } = props;
    const links = [...markdown.matchAll(/\[([^\]]*)\]\(<?([^\s>)]+)>?\)/g)];
    useEffect(() => {
      onLinksChange(
        [...markdown.matchAll(/\]\(<?([^\s>)]+)>?\)/g)].map((match) => ({ url: match[1]! })),
      );
    }, [markdown]);
    return links.map(([, text, url]) => (
      <button
        key={url}
        data-icon={props.linkPillContent[url!]?.iconUri}
        data-url={url}
        onClick={() => props.onLinkPress?.({ url: url! })}
      >
        {props.linkPillContent[url!]?.label ?? text}
      </button>
    ));
  },
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeAppearance: "light",
    mathRenderingEnabled: false,
    themeVariables: new Proxy({}, { get: () => "#3366ff" }),
  }),
}));
vi.mock("../components/AssistantCitationSheet", () => ({
  AssistantCitationSheet: (props: { citation: AssistantCitation }) => (
    <section>{props.citation.text}</section>
  ),
}));
vi.mock("../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("../lib/markdownFileIcons", () => ({ markdownFileIconSource: () => 1 }));
vi.mock("../lib/markdownLinkIcons", () => ({ markdownLinkIcon: () => null }));
vi.mock("../lib/contextChipIcons.generated", () => ({ CONTEXT_CHIP_ICON_SOURCES: {} }));
vi.mock("../lib/contextChipIconSource", () => ({
  contextChipIconSource: () => 1,
  modelChipIcon: () => ({}),
}));
vi.mock("./HighlightedCodeBlock", () => ({ HighlightedCodeBlock: () => null }));
vi.mock("./MermaidCodeBlock", () => ({ MermaidCodeBlock: () => null }));

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("home"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("message-1"),
  text: "fins are too heavy",
  start: 4,
  end: 22,
  prefix: "The ",
  suffix: ".",
};
const textStyle = {
  fontFamily: "Regular",
  boldFontFamily: "Bold",
  fontSize: 16,
  lineHeight: 24,
  color: "#000",
} as NativeMarkdownTextStyle;
const container = document.createElement("div");
const onLinkPress = vi.fn();
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  onLinkPress.mockReset();
  vi.unstubAllGlobals();
});

function draw(
  markdown: string,
  linkCustomization?: (href: string) => { label: string } | undefined,
) {
  act(() =>
    root.render(
      <SelectableMarkdownText
        markdown={markdown}
        textStyle={textStyle}
        onLinkPress={onLinkPress}
        linkCustomization={linkCustomization}
      />,
    ),
  );
  return [...container.querySelectorAll("button")];
}

it.each([
  ["the current scheme", serializeAssistantCitation(citation)],
  [
    "the scheme of an older stored message",
    `[Assistant quote](${formatAssistantCitationHref(citation).replace("lecturn-", "t3-")})`,
  ],
])("draws a quote as its own words and opens it, in %s", (_scheme, quote) => {
  const [chip] = draw(`About ${quote}`);
  expect(chip!.textContent).toBe(citation.text);
  expect(container.querySelector("section")).toBeNull();

  act(() => chip!.click());
  expect(container.querySelector("section")!.textContent).toBe(citation.text);
  expect(onLinkPress).not.toHaveBeenCalled();
});

it("hands every other link of a message with a quote to the app", () => {
  const links = draw(`${serializeAssistantCitation(citation)} [docs](https://example.com/docs)`);
  act(() => links[1]!.click());
  expect(onLinkPress).toHaveBeenCalledWith("https://example.com/docs");
  expect(container.querySelector("section")).toBeNull();
});

it("draws an app reference as a chip with the app's name for it", () => {
  const [chip] = draw(markdownWithAppReferences("Trim rw:c/fins.", ["rw:"]), (href) =>
    parseAppReferenceHref(href) === "rw:c/fins" ? { label: "Tail fins" } : undefined,
  );
  expect(chip!.dataset.url).toBe(formatAppReferenceHref("rw:c/fins"));
  expect(chip!.textContent).toBe("Tail fins");
});
