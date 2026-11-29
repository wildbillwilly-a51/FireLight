// Turns stored chapter text into display blocks. The stored text is never
// changed. Rendering is always as text: there is no HTML in the output.
//
// Verify against real chapters which inline formatting actually occurs
// (docs/handoff.md "Not yet verified"); this handles the likely subset:
// *italic*, **bold**, and scene breaks such as "***", "* * *" or "---".

export type InlineSpan = { text: string; em?: boolean; strong?: boolean };

/**
 * How a paragraph is shown. sample library prose only has "p"; book files
 * (src/lib/text/blocks.ts) also have headings, block quotes and verse lines.
 */
export type BlockStyle = "p" | "h1" | "h2" | "h3" | "quote" | "line";

export type ProseBlock =
  | { kind: "paragraph"; index: number; spans: InlineSpan[]; text: string; style?: Exclude<BlockStyle, "p"> }
  | { kind: "break"; index: number };

const SCENE_BREAK = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|#|~{3,}|⁂|(?:·\s*){3,})\s*$/;

/** A line that is only a scene-break mark ("***", "* * *", "---", "#", "⁂" …). */
export function isSceneBreak(line: string): boolean {
  return SCENE_BREAK.test(line);
}

/**
 * The prose minus a leading heading line that repeats the chapter title, as
 * Sample Library's own reader does.
 */
export function withoutDuplicateHeading(text: string, title: string): string {
  const newline = text.indexOf("\n");
  if (newline < 0) return text;
  const first = text.slice(0, newline);
  if (cleanHeading(first) !== cleanHeading(title)) return text;
  return text.slice(newline + 1).replace(/^[\r\n]+/, "");
}

function cleanHeading(line: string): string {
  return line.replace(/^[#*\s]+|[*#\s]+$/g, "").trim();
}

/** Ordered display blocks. Paragraph indexes are stable anchors for positions. */
export function toBlocks(text: string): ProseBlock[] {
  const blocks: ProseBlock[] = [];
  let index = 0;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (SCENE_BREAK.test(line)) {
      // Collapse repeated breaks; never start a chapter with one.
      if (blocks.length && blocks[blocks.length - 1].kind !== "break") blocks.push({ kind: "break", index: index++ });
      continue;
    }
    const spans = parseInline(line);
    blocks.push({ kind: "paragraph", index: index++, spans, text: spans.map((span) => span.text).join("") });
  }
  while (blocks.length && blocks[blocks.length - 1].kind === "break") blocks.pop();
  return blocks;
}

/** Splits **bold** and *italic* (or _italic_) markers into spans. Unmatched markers stay as text. */
export function parseInline(line: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const pattern = /(\*\*)(?=\S)(.+?)(?<=\S)\*\*|(\*)(?=\S)(.+?)(?<=\S)\*|(?<![\w])_(?=\S)(.+?)(?<=\S)_(?![\w])/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last) spans.push({ text: line.slice(last, start) });
    if (match[1]) spans.push({ text: match[2], strong: true });
    else if (match[3]) spans.push({ text: match[4], em: true });
    else spans.push({ text: match[5], em: true });
    last = start + match[0].length;
  }
  if (last < line.length) spans.push({ text: line.slice(last) });
  return merge(spans);
}

function merge(spans: InlineSpan[]): InlineSpan[] {
  const result: InlineSpan[] = [];
  for (const span of spans) {
    const previous = result[result.length - 1];
    if (previous && Boolean(previous.em) === Boolean(span.em) && Boolean(previous.strong) === Boolean(span.strong)) {
      previous.text += span.text;
    } else {
      result.push({ ...span });
    }
  }
  return result;
}
