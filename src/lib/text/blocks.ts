// "blocks1": how a book file's chapter is stored (docs/architecture.md,
// "Content conversion"). Versioned JSON of paragraphs with a style and spans
// with italic/bold flags, or scene breaks. The importer writes it; the reader
// reads it back into the same display blocks as sample library prose. Reading
// validates every field: the text came from an untrusted file, and anything
// unexpected becomes plain text, never markup.

import type { BlockStyle, InlineSpan, ProseBlock } from "./prose.ts";

/** A span: [text] or [text, flags] with flags 1 = italic, 2 = bold. */
export type StoredSpan = [string] | [string, number];
export type StoredBlock = [BlockStyle, StoredSpan[]] | ["br"];
export type StoredChapter = { v: 1; b: StoredBlock[] };

export const BLOCK_STYLES: readonly BlockStyle[] = ["p", "h1", "h2", "h3", "quote", "line"];
/** Limits shared by the importer (which refuses a book over them) and the reader. */
export const MAX_BLOCKS = 200_000;
export const MAX_SPANS = 20_000;

export function spanFlags(span: InlineSpan): number {
  return (span.em ? 1 : 0) | (span.strong ? 2 : 0);
}

export function encodeBlocks(blocks: Array<{ style: BlockStyle; spans: InlineSpan[] } | { style: "br" }>): string {
  const stored: StoredBlock[] = blocks.map((block) =>
    block.style === "br"
      ? ["br"]
      : [block.style, block.spans.map((span): StoredSpan => (spanFlags(span) ? [span.text, spanFlags(span)] : [span.text]))],
  );
  return JSON.stringify({ v: 1, b: stored } satisfies StoredChapter);
}

/** Display blocks from stored blocks1 text. Never throws. */
export function decodeBlocks(text: string): ProseBlock[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [unreadable()];
  }
  const list = (value as { v?: unknown; b?: unknown } | null)?.b;
  if ((value as { v?: unknown } | null)?.v !== 1 || !Array.isArray(list)) return [unreadable()];
  const blocks: ProseBlock[] = [];
  let index = 0;
  for (const item of list.slice(0, MAX_BLOCKS)) {
    if (!Array.isArray(item)) continue;
    if (item[0] === "br") {
      if (blocks.length && blocks[blocks.length - 1].kind !== "break") blocks.push({ kind: "break", index: index++ });
      continue;
    }
    const style = BLOCK_STYLES.includes(item[0] as BlockStyle) ? (item[0] as BlockStyle) : "p";
    const spans = readSpans(item[1]);
    const joined = spans.map((span) => span.text).join("");
    if (!joined.trim()) continue;
    if (style === "p") blocks.push({ kind: "paragraph", index: index++, spans, text: joined });
    else blocks.push({ kind: "paragraph", index: index++, spans, text: joined, style });
  }
  while (blocks.length && blocks[blocks.length - 1].kind === "break") blocks.pop();
  return blocks;
}

function readSpans(value: unknown): InlineSpan[] {
  if (!Array.isArray(value)) return [];
  const spans: InlineSpan[] = [];
  for (const item of value.slice(0, MAX_SPANS)) {
    if (!Array.isArray(item) || typeof item[0] !== "string" || !item[0]) continue;
    const flags = typeof item[1] === "number" ? item[1] : 0;
    const span: InlineSpan = { text: item[0] };
    if (flags & 1) span.em = true;
    if (flags & 2) span.strong = true;
    spans.push(span);
  }
  return spans;
}

function unreadable(): ProseBlock {
  const text = "This part of the book could not be shown.";
  return { kind: "paragraph", index: 0, spans: [{ text, em: true }], text };
}
