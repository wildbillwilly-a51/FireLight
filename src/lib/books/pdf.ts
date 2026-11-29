// PDF books, reflowed as text (docs/architecture.md, "PDF as text"). pdf.js
// (pdfjs-dist, pinned) parses the file inside the importer child only: no
// script evaluation, no font loading, no network. Text items become lines,
// lines become paragraphs; running headers, footers and page numbers are
// dropped only when clearly not words; chapters come from the outline, else
// from headings. A PDF with no text, or one that needs a password, is refused.

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { isSceneBreak } from "../text/prose.ts";
import { buildChapters, type ImportedBook, type Target } from "./chapters.ts";
import type { Block } from "./convert.ts";
import { BookError } from "./errors.ts";
import { namesFromFile } from "./txt.ts";

export const MAX_PAGES = 3_000;
const HEADING = /^(?:chapter|part|book|prologue|epilogue|interlude)\b[^\n]{0,70}$/i;
const PAGE_NUMBER = /^(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})$/i;

type Line = { page: number; y: number; x: number; size: number; text: string; width: number };

type TextItem = { str: string; transform: number[]; height: number; width: number; hasEOL?: boolean };

export async function importPdf(data: Buffer, fileName: string): Promise<ImportedBook> {
  // pdf.js 6 never evaluates code from the file; fonts are not loaded, XFA forms
  // are not rendered, and the data is given directly (nothing is fetched).
  const task = getDocument({
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    disableFontFace: true,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableStream: true,
    stopAtErrors: false,
    verbosity: 0,
    password: "",
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => undefined);
    const name = (error as { name?: string }).name ?? "";
    if (name === "PasswordException") throw new BookError("drm", "The PDF needs a password.");
    if (name === "InvalidPDFException") throw new BookError("bad_book", "This is not a readable PDF.");
    throw new BookError("bad_book", "The PDF could not be read.");
  }
  try {
    if (doc.numPages > MAX_PAGES) throw new BookError("too_large", "The PDF has too many pages.");
    const lines: Line[] = [];
    const heights: number[] = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const [, , , top] = page.view;
      heights.push(top);
      const content = await page.getTextContent();
      lines.push(...linesOf(content.items as TextItem[], number - 1));
      page.cleanup();
    }
    if (!lines.some((line) => /\p{L}/u.test(line.text))) throw new BookError("no_text", "The PDF has no text (it may be scanned pages).");
    const body = withoutMargins(lines, heights);
    const { blocks, ids, headings } = paragraphs(body);
    const toc: Target[] = [];
    const outline = await outlineTargets(doc, ids);
    if (outline.length >= 2) toc.push(...outline);
    else toc.push(...headings);
    const info = ((await doc.getMetadata().catch(() => null))?.info ?? {}) as { Title?: string; Author?: string };
    const names = namesFromFile(fileName);
    const junk = (value: string | undefined) => !value || !value.trim() || /^(?:microsoft word|untitled)|\.(?:docx?|rtf|txt|indd)$/i.test(value.trim());
    const title = junk(info.Title) ? names.title : info.Title!.replace(/\s+/g, " ").trim().slice(0, 300);
    const author = junk(info.Author) ? names.author : info.Author!.replace(/\s+/g, " ").trim().slice(0, 200);
    return buildChapters({
      format: "pdf",
      metadata: { title, authors: author ? [author] : [], series: null, seriesIndex: null, language: null, identifiers: [] },
      documents: [{ key: "pdf", blocks, ids }],
      toc,
      start: null,
    });
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

/** Text items to lines: items on the same baseline (in the order pdf.js gives them) form one line. */
function linesOf(items: TextItem[], page: number): Line[] {
  const lines: Line[] = [];
  let current: Line | null = null;
  for (const item of items) {
    if (typeof item.str !== "string" || !Array.isArray(item.transform)) continue;
    const x = item.transform[4];
    const y = item.transform[5];
    const size = Math.abs(item.transform[3]) || item.height || 10;
    if (!item.str) {
      if (item.hasEOL && current) current = null;
      continue;
    }
    if (current && Math.abs(current.y - y) <= Math.max(2, size * 0.3)) {
      const gap = x - (current.x + current.width);
      current.text += (gap > size * 0.15 && !current.text.endsWith(" ") && !item.str.startsWith(" ") ? " " : "") + item.str;
      current.width = Math.max(current.width, x + item.width - current.x);
      current.size = Math.max(current.size, size);
    } else {
      current = { page, y, x, size, text: item.str, width: item.width };
      lines.push(current);
    }
    if (item.hasEOL) current = null;
  }
  return lines.map((line) => ({ ...line, text: line.text.replace(/\s+/g, " ").trim() })).filter((line) => line.text);
}

/**
 * Drops running headers and footers: short lines in the top or bottom 8% of
 * the page whose text (digits ignored) repeats on many pages, and page numbers
 * alone in those margins. Anything else, even if repeated, stays.
 */
function withoutMargins(lines: Line[], heights: number[]): Line[] {
  const pages = heights.length;
  const zone = (line: Line) => {
    const height = heights[line.page] || 792;
    return line.y > height * 0.92 ? "top" : line.y < height * 0.08 ? "bottom" : null;
  };
  const key = (line: Line) => `${zone(line)}|${Math.round(line.y / 3)}|${line.text.toLowerCase().replace(/\d+/g, "#")}`;
  // Only a page's first or last line can be a running header or footer, and
  // never one that ends like a sentence ("Run!" stays).
  const edge = new Set<Line>();
  for (let i = 0; i < lines.length; i += 1) {
    if (i === 0 || lines[i - 1].page !== lines[i].page) edge.add(lines[i]);
    if (i === lines.length - 1 || lines[i + 1].page !== lines[i].page) edge.add(lines[i]);
  }
  const candidate = (line: Line) => zone(line) && edge.has(line) && line.text.split(" ").length <= 10 && !/[.!?"”’]$/.test(line.text);
  const counts = new Map<string, Set<number>>();
  for (const line of lines) {
    if (!candidate(line)) continue;
    const pagesOf = counts.get(key(line)) ?? new Set<number>();
    pagesOf.add(line.page);
    counts.set(key(line), pagesOf);
  }
  const repeated = (line: Line) => (counts.get(key(line))?.size ?? 0) >= Math.max(3, pages * 0.3);
  return lines.filter((line) => !(candidate(line) && (PAGE_NUMBER.test(line.text) || repeated(line))));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Lines to paragraphs, headings and scene breaks; an id marks the first block of each page. */
function paragraphs(lines: Line[]): { blocks: Block[]; ids: Map<string, number>; headings: Target[] } {
  const bodySize = median(lines.map((line) => line.size)) || 11;
  const left = median(lines.map((line) => Math.round(line.x)));
  const fullWidth = median(lines.filter((line) => line.size <= bodySize * 1.1).map((line) => line.width));
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].page === lines[i - 1].page) gaps.push(lines[i - 1].y - lines[i].y);
  }
  const spacing = median(gaps.filter((gap) => gap > 0)) || bodySize * 1.3;
  // Words that occur unhyphenated: a line-end hyphen is removed only when the joined word is one of them.
  const known = new Set<string>();
  for (const line of lines) for (const word of line.text.toLowerCase().match(/\p{L}+/gu) ?? []) known.add(word);

  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  const headings: Target[] = [];
  let text = "";
  let previous: Line | null = null;
  const flush = () => {
    const value = text.replace(/\s+/g, " ").trim();
    text = "";
    if (!value) return;
    if (isSceneBreak(value)) {
      if (blocks.length && blocks[blocks.length - 1].style !== "br") blocks.push({ style: "br" });
      return;
    }
    blocks.push({ style: "p", spans: [{ text: value }], text: value });
  };
  for (const line of lines) {
    if (!ids.has(`p${line.page}`)) ids.set(`p${line.page}`, blocks.length + (text ? 1 : 0));
    const heading = line.size >= bodySize * 1.25 || (HEADING.test(line.text) && line.text.length < 60 && Math.abs(line.x - left) > bodySize);
    if (heading) {
      flush();
      const id = `h${headings.length}`;
      ids.set(id, blocks.length);
      headings.push({ key: "pdf", fragment: id, title: line.text.slice(0, 200) });
      blocks.push({ style: "h2", spans: [{ text: line.text }], text: line.text });
      previous = null;
      continue;
    }
    const startsParagraph =
      !previous ||
      line.x - left > bodySize * 0.8 ||
      (line.page === previous.page && previous.y - line.y > spacing * 1.6) ||
      (/[.!?"”’)]$/.test(previous.text) && previous.width < fullWidth * 0.8);
    if (startsParagraph) {
      flush();
      text = line.text;
    } else if (/\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(line.text)) {
      // "won-" + "derful": the hyphen goes only if "wonderful" is a word elsewhere in the book.
      const head = text.match(/(\p{L}+)-$/u)?.[1] ?? "";
      const tail = line.text.match(/^\p{L}+/u)?.[0] ?? "";
      text = known.has(`${head}${tail}`.toLowerCase()) ? text.slice(0, -1) + line.text : text + line.text;
    } else {
      text += ` ${line.text}`;
    }
    previous = line;
  }
  flush();
  return { blocks, ids, headings };
}

/** Outline (bookmark) entries, in order, as chapter starts at the first block of their page. */
async function outlineTargets(doc: { getOutline(): Promise<unknown>; getDestination(name: string): Promise<unknown>; getPageIndex(ref: unknown): Promise<number> }, ids: Map<string, number>): Promise<Target[]> {
  const outline = (await doc.getOutline().catch(() => null)) as Array<{ title: string; dest: unknown; items?: unknown[] }> | null;
  const targets: Target[] = [];
  const visit = async (items: Array<{ title: string; dest: unknown; items?: unknown[] }>, depth: number) => {
    for (const item of items.slice(0, 2_000)) {
      if (targets.length >= 2_000) return;
      try {
        const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
        const ref = Array.isArray(dest) ? dest[0] : null;
        const page = ref === null ? null : typeof ref === "number" ? ref : await doc.getPageIndex(ref);
        if (page !== null && ids.has(`p${page}`)) targets.push({ key: "pdf", fragment: `p${page}`, title: String(item.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200) });
      } catch {
        // An entry pointing nowhere is skipped.
      }
      if (depth < 1 && Array.isArray(item.items)) await visit(item.items as Array<{ title: string; dest: unknown; items?: unknown[] }>, depth + 1);
    }
  };
  if (Array.isArray(outline)) await visit(outline, 0);
  return targets;
}
