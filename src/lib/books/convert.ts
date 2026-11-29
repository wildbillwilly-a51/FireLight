// XHTML to FireLight blocks (docs/architecture.md, "Content conversion").
// Only words and a few kinds of formatting survive; tags, attributes, classes
// and CSS are otherwise ignored, and dangerous elements are dropped with
// everything inside them.

import { BookError } from "./errors.ts";
import type { BlockStyle, InlineSpan } from "../text/prose.ts";
import { isSceneBreak } from "../text/prose.ts";
import type { Token } from "./xml.ts";

export type Block = { style: BlockStyle; spans: InlineSpan[]; text: string } | { style: "br" };

export type Converted = {
  blocks: Block[];
  /** Element id → index of the block that starts at or after it. */
  ids: Map<string, number>;
};

export const MAX_DEPTH = 256;

const SKIP = new Set([
  "script", "style", "head", "title", "svg", "math", "iframe", "frame", "frameset", "object", "embed", "applet",
  "template", "noscript", "form", "select", "textarea", "button", "audio", "video", "canvas", "map", "picture",
]);
const VOID = new Set(["br", "img", "hr", "meta", "link", "input", "col", "area", "base", "wbr", "source", "track", "param", "keygen", "image"]);
const BLOCK = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "td", "th", "dt", "dd", "pre", "section",
  "article", "aside", "header", "footer", "figure", "figcaption", "caption", "tr", "table", "tbody", "thead",
  "tfoot", "ul", "ol", "dl", "body", "nav", "main", "address", "center", "hgroup", "details", "summary",
]);
const ITALIC = new Set(["i", "em", "cite", "dfn", "var"]);
const BOLD = new Set(["b", "strong"]);
const MEANINGLESS_ALT = /^(?:cover|image|img|picture|illustration|figure|photo|logo|graphic|ornament|decoration|separator|divider|\d+|.*\.(?:jpe?g|png|gif|svg|webp))$/i;

export function convertDocument(tokens: Token[]): Converted {
  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  const stack: string[] = [];
  const hasBody = tokens.some((token) => token.type === "open" && token.name === "body");
  let inBody = !hasBody;
  let skipName = "";
  let skipCount = 0;
  let spans: InlineSpan[] = [];
  let lineMode = false;

  const has = (names: Set<string> | string) =>
    typeof names === "string" ? stack.includes(names) : stack.some((name) => names.has(name));

  const headingStyle = (): BlockStyle | null => {
    for (let at = stack.length - 1; at >= 0; at -= 1) {
      const match = /^h([1-6])$/.exec(stack[at]);
      if (match) return match[1] === "1" ? "h1" : match[1] === "2" ? "h2" : "h3";
    }
    return null;
  };

  const flush = () => {
    const merged = mergeSpans(spans);
    spans = [];
    if (!merged.length) return;
    const text = merged.map((span) => span.text).join("");
    if (!text.trim()) return;
    if (isSceneBreak(text)) {
      pushBreak(blocks);
      return;
    }
    const style: BlockStyle = headingStyle() ?? (lineMode ? "line" : has("blockquote") ? "quote" : "p");
    blocks.push({ style, spans: merged, text });
  };

  const addText = (raw: string) => {
    const flags = { em: has(ITALIC), strong: has(BOLD) };
    if (has("pre")) {
      const lines = raw.replace(/\r\n?/g, "\n").split("\n");
      lines.forEach((line, index) => {
        if (index > 0) {
          lineMode = true;
          flush();
        }
        if (line) spans.push({ text: line.replace(/\t/g, "    "), ...flagsOf(flags) });
      });
      return;
    }
    const text = raw.replace(/[ \t\n\r\f]+/g, " ");
    if (!text) return;
    spans.push({ text, ...flagsOf(flags) });
  };

  for (const token of tokens) {
    if (skipCount > 0) {
      if (token.type === "open" && token.name === skipName && !token.selfClosing) skipCount += 1;
      else if (token.type === "close" && token.name === skipName) skipCount -= 1;
      continue;
    }
    if (token.type === "text") {
      if (inBody) addText(token.text);
      continue;
    }
    if (token.type === "open") {
      const { name, attrs, selfClosing } = token;
      if (name === "body") inBody = true;
      if (SKIP.has(name)) {
        if (!selfClosing) {
          skipName = name;
          skipCount = 1;
        }
        continue;
      }
      if (!inBody) continue;
      const id = attrs.id ?? (name === "a" ? attrs.name : undefined);
      // The block being built (if any) starts at blocks.length. Kindle (KF8)
      // positions may point at an "aid" attribute instead of an id.
      if (id && !ids.has(id)) ids.set(id, blocks.length);
      if (attrs.aid && !ids.has(`aid:${attrs.aid}`)) ids.set(`aid:${attrs.aid}`, blocks.length);
      if (name === "br") {
        if (has("pre")) addText("\n");
        else if (hasText(spans)) {
          lineMode = true;
          flush();
        }
        continue;
      }
      if (name === "hr") {
        flush();
        pushBreak(blocks);
        continue;
      }
      if (name === "img") {
        const alt = (attrs.alt ?? "").replace(/\s+/g, " ").trim();
        if (alt && !MEANINGLESS_ALT.test(alt) && alt.length <= 300) {
          flush();
          blocks.push({ style: "p", spans: [{ text: alt, em: true }], text: alt });
        }
        continue;
      }
      if (VOID.has(name) || selfClosing) continue;
      if (BLOCK.has(name)) {
        flush();
        lineMode = false;
      }
      stack.push(name);
      if (stack.length > MAX_DEPTH) throw new BookError("too_complex", "A part of the book is nested too deeply.");
      continue;
    }
    // A close tag: pop to the matching open tag, tolerating bad nesting.
    const at = stack.lastIndexOf(token.name);
    if (at < 0) continue;
    const closesBlock = stack.slice(at).some((name) => BLOCK.has(name));
    if (closesBlock) flush();
    stack.length = at;
    if (closesBlock) lineMode = false;
    if (token.name === "body") inBody = false;
  }
  flush();
  return { blocks, ids };
}

function flagsOf(flags: { em: boolean; strong: boolean }): Partial<InlineSpan> {
  const result: Partial<InlineSpan> = {};
  if (flags.em) result.em = true;
  if (flags.strong) result.strong = true;
  return result;
}

function hasText(spans: InlineSpan[]): boolean {
  return spans.some((span) => span.text.trim());
}

function pushBreak(blocks: Block[]) {
  if (blocks.length && blocks[blocks.length - 1].style !== "br") blocks.push({ style: "br" });
}

/** Trims the paragraph's ends, drops empty spans, joins neighbours with the same formatting. */
export function mergeSpans(spans: InlineSpan[]): InlineSpan[] {
  const result: InlineSpan[] = [];
  for (const span of spans) {
    const previous = result[result.length - 1];
    let text = span.text;
    // Collapse a space that meets another across a span boundary.
    if (previous && previous.text.endsWith(" ") && text.startsWith(" ")) text = text.slice(1);
    if (!text) continue;
    if (previous && Boolean(previous.em) === Boolean(span.em) && Boolean(previous.strong) === Boolean(span.strong)) {
      previous.text += text;
    } else {
      result.push({ ...span, text });
    }
  }
  if (result.length) {
    result[0].text = result[0].text.replace(/^[ \t]+/, "");
    const last = result[result.length - 1];
    last.text = last.text.replace(/[ \t]+$/, "");
  }
  return result.filter((span) => span.text);
}
