import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { createMarkdownRenderer } from "./markdownRenderer";

// Visible in the markup, so every URL attribute must pass through it.
const urlTransform = (url: string) => `${url}#seen`;

describe("createMarkdownRenderer", () => {
  const renderer = createMarkdownRenderer({
    markdown: { math: false, breaks: false, escapeHtml: false, insights: false, extensions: {} },
    components: {},
    urlTransform,
  });
  const render = (text: string) => renderer.element(renderer.parse(text));
  const renderAndRemember = (text: string) => {
    const entry = renderer.parse(text);
    renderer.remember(text, entry);
    return renderer.element(entry);
  };

  it("passes every URL attribute through the transform", () => {
    const html = renderToStaticMarkup(
      render('![shot](./shot.png) and [a link](https://example.com "t") and <img src="b.png">'),
    );
    expect(html).toContain('src="./shot.png#seen"');
    expect(html).toContain('href="https://example.com#seen"');
    expect(html).toContain('src="b.png#seen"');
  });

  it("reuses a remembered message's element", () => {
    const element = renderAndRemember("# Title\n\nText with `code` and **bold**.");
    expect(render("# Title\n\nText with `code` and **bold**.")).toBe(element);
  });

  it("parses a streamed block again only when its text changes", () => {
    // Every parse passes the block's one link through the transform once.
    let parses = 0;
    const counted = (suffix: string) =>
      createMarkdownRenderer({
        markdown: {
          math: false,
          breaks: false,
          escapeHtml: false,
          insights: false,
          extensions: {},
        },
        components: {},
        urlTransform: (url) => {
          parses++;
          return `${url}${suffix}`;
        },
      });
    const streamed = counted("#seen");

    const growing = streamed.parse("[a](https://a.example)");
    const finished = streamed.parse("[a](https://a.example) done");
    expect(parses).toBe(2);
    expect(finished).not.toBe(growing);
    // The next delta makes the finished block cacheable with the same text.
    streamed.remember("[a](https://a.example) done", finished);
    expect(streamed.parse("[a](https://a.example) done")).toBe(finished);
    expect(streamed.element(finished)).toBe(streamed.element(finished));
    expect(parses).toBe(2);

    // A block that was never remembered is parsed again, and each renderer keeps its own.
    streamed.parse("[a](https://a.example)");
    expect(parses).toBe(3);
    const other = counted("#other");
    const otherEntry = other.parse("[a](https://a.example) done");
    expect(parses).toBe(4);
    expect(renderToStaticMarkup(other.element(otherEntry))).toContain(
      'href="https://a.example#other"',
    );
  });

  it("keeps cached messages when one far larger than the cache is rendered", () => {
    const element = renderAndRemember("Kept *message*");
    renderAndRemember("x".repeat(600_000));
    expect(render("Kept *message*")).toBe(element);
  });
});
