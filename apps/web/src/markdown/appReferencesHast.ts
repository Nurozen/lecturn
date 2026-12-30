import type { Element, ElementContent, Root } from "hast";
import {
  formatAppReferenceHref,
  splitAppReferences,
  wholeAppReference,
} from "@lecturn/shared/appReferences";

// A reference inside a link is that link's text, and fenced code stays literal.
const IGNORED_TAGS = new Set(["a", "pre", "svg"]);

const appReferenceLink = (ref: string): Element => ({
  type: "element",
  tagName: "a",
  properties: { href: formatAppReferenceHref(ref) },
  children: [{ type: "text", value: ref }],
});

const codeText = (node: Element) =>
  node.children.map((child) => (child.type === "text" ? child.value : "")).join("");

/** Turns app references in message text into links the markdown renderer draws as chips. */
export function linkAppReferences(node: Root | Element, refPrefixes: ReadonlyArray<string>) {
  if (refPrefixes.length === 0) return;
  node.children = (node.children as ElementContent[]).flatMap((child): ElementContent[] => {
    if (child.type === "text") {
      const segments = splitAppReferences(child.value, refPrefixes);
      if (!segments.some((segment) => segment.type === "ref")) return [child];
      return segments.map((segment) =>
        segment.type === "text"
          ? { type: "text", value: segment.text }
          : appReferenceLink(segment.ref),
      );
    }
    if (child.type !== "element" || IGNORED_TAGS.has(child.tagName)) return [child];
    // Agents quote references as code even when told not to; a span that is only a reference is one.
    if (child.tagName === "code") {
      const ref = wholeAppReference(codeText(child), refPrefixes);
      return [ref === null ? child : appReferenceLink(ref)];
    }
    linkAppReferences(child, refPrefixes);
    return [child];
  });
}
