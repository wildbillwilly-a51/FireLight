// Turns a book's documents into FireLight chapters (docs/architecture.md,
// "Chapters"): chapter starts from the table of contents, front matter kept
// only when it holds real text, very long chapters split into parts.

import { encodeBlocks, MAX_BLOCKS, MAX_SPANS } from "../text/blocks.ts";
import type { Block } from "./convert.ts";
import type { ImportFormat } from "./contract.ts";
import { BookError } from "./errors.ts";

export type Metadata = {
  title: string | null;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  language: string | null;
  identifiers: Array<{ value: string; scheme: string | null }>;
  /**
   * The publication date the file states ("2011", "2011-08", "2011-08-04"),
   * or null when it states none. Usually the edition's date, not the first
   * release. Absent in editions imported before dates were read: the scan
   * fills it in (scan.ts, "fillMetadata").
   */
  published?: string | null;
  /** The first author's "file as" name ("Le Guin, Ursula K."), when the file has one. */
  authorSort?: string | null;
};

/**
 * A stated publication date as "YYYY", "YYYY-MM" or "YYYY-MM-DD"; null for no
 * date or a placeholder (Calibre writes "0101-01-01" for unknown).
 */
export function publicationDate(text: string | null | undefined, now = new Date()): string | null {
  const match = /^\s*(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(text ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  if (year < 1000 || year > now.getUTCFullYear() + 1) return null;
  const month = match[2] ? Number(match[2]) : 0;
  if (month < 1 || month > 12) return match[1];
  const day = match[3] ? Number(match[3]) : 0;
  if (day < 1 || day > 31) return `${match[1]}-${match[2]}`;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export type ImportedChapter = { title: string; text: string; words: number };

export type ImportedBook = {
  format: ImportFormat;
  metadata: Metadata;
  chapters: ImportedChapter[];
  /** 1-based chapter a new reader opens at. */
  startChapter: number;
  /** A bounded JPEG thumbnail, base64 for the importer child's JSON response. */
  cover?: string;
};

export type DecodedBook = ImportedBook & { coverImage?: Buffer };

export type Document = { key: string; blocks: Block[]; ids: Map<string, number> };
export type Target = { key: string; fragment: string | null; title: string };

export const LIMITS = {
  maxChapters: 2_000,
  // About 2 million words: big omnibus editions fit; the reader holds a whole book in memory.
  maxBookBytes: 12 * 1024 * 1024,
  /** Below this many characters, front matter or a table-of-contents-less document is not a chapter. */
  minChapterChars: 200,
  /** Chapters longer than this are split into parts. */
  maxChapterWords: 20_000,
  partWords: 10_000,
};

const FRONT = /^(?:cover|title(?: page)?|half[- ]title|copyright|contents|table of contents|dedication|front ?matter|also by|other (?:books|titles) by|praise for|about the (?:author|book|publisher)|epigraph|acknowledg(?:e)?ments?)\b/i;

type Chapter = { title: string; blocks: Block[]; fromToc: boolean; start: { doc: number; block: number } };

export function buildChapters(input: {
  format: ImportedBook["format"];
  metadata: Metadata;
  documents: Document[];
  toc: Target[];
  start: { key: string; fragment: string | null } | null;
}): ImportedBook {
  const { documents } = input;
  const docIndex = new Map(documents.map((doc, index) => [doc.key, index]));
  const locate = (key: string, fragment: string | null) => {
    const doc = docIndex.get(key);
    if (doc === undefined) return null;
    const block = fragment ? (documents[doc].ids.get(fragment) ?? 0) : 0;
    return { doc, block: Math.min(block, documents[doc].blocks.length) };
  };

  const starts: Array<{ doc: number; block: number; title: string }> = [];
  for (const target of input.toc) {
    const at = locate(target.key, target.fragment);
    if (at) starts.push({ ...at, title: target.title });
  }
  starts.sort((a, b) => a.doc - b.doc || a.block - b.block);
  const unique = starts.filter((item, index) => index === 0 || item.doc !== starts[index - 1].doc || item.block !== starts[index - 1].block);

  let chapters: Chapter[] = [];
  if (unique.length) {
    const first = unique[0];
    const front = slice(documents, { doc: 0, block: 0 }, first);
    if (charCount(front) >= LIMITS.minChapterChars) {
      chapters.push({ title: firstHeading(front) ?? "Front matter", blocks: front, fromToc: false, start: { doc: 0, block: 0 } });
    }
    unique.forEach((item, index) => {
      const end = unique[index + 1] ?? { doc: documents.length, block: 0 };
      const blocks = slice(documents, item, end);
      chapters.push({ title: item.title || firstHeading(blocks) || "", blocks, fromToc: true, start: item });
    });
  } else {
    let carry: Block[] = [];
    let carryStart: { doc: number; block: number } | null = null;
    documents.forEach((doc, index) => {
      const blocks = [...carry, ...doc.blocks];
      const start = carryStart ?? { doc: index, block: 0 };
      if (charCount(blocks) < LIMITS.minChapterChars && index < documents.length - 1) {
        carry = blocks;
        carryStart = start;
        return;
      }
      carry = [];
      carryStart = null;
      chapters.push({ title: firstHeading(blocks) ?? "", blocks, fromToc: false, start });
    });
  }

  // Drop chapters with no words (image-only pages); split very long ones.
  chapters = chapters
    .map((chapter) => ({ ...chapter, blocks: trimBreaks(chapter.blocks) }))
    .filter((chapter) => chapter.blocks.some((block) => block.style !== "br"))
    .flatMap(splitLong);
  if (!chapters.length) throw new BookError("no_text", "The book has no readable text.");
  if (chapters.length > LIMITS.maxChapters) throw new BookError("too_large", "The book has too many chapters.");

  // The reader shows at most this much per chapter and paragraph: refuse rather than lose text.
  for (const chapter of chapters) {
    if (chapter.blocks.length > MAX_BLOCKS || chapter.blocks.some((block) => block.style !== "br" && block.spans.length > MAX_SPANS)) {
      throw new BookError("too_complex", "A part of the book is too complex to show.");
    }
  }
  let bytes = 0;
  const result: ImportedChapter[] = chapters.map((chapter, index) => {
    const text = encodeBlocks(chapter.blocks);
    bytes += Buffer.byteLength(text, "utf8");
    return { title: (chapter.title || `Section ${index + 1}`).slice(0, 200), text, words: wordCount(chapter.blocks) };
  });
  if (bytes > LIMITS.maxBookBytes) throw new BookError("too_large", "The book's text is too large.");

  return { format: input.format, metadata: input.metadata, chapters: result, startChapter: startChapter(chapters, input.start ? locate(input.start.key, input.start.fragment) : null) };
}

function startChapter(chapters: Chapter[], landmark: { doc: number; block: number } | null): number {
  if (landmark) {
    let found = 0;
    chapters.forEach((chapter, index) => {
      if (chapter.start.doc < landmark.doc || (chapter.start.doc === landmark.doc && chapter.start.block <= landmark.block)) found = index;
    });
    return found + 1;
  }
  const body = chapters.findIndex((chapter) => !FRONT.test(chapter.title.trim()) && (chapter.fromToc || chapters.length === 1 || chapter.title !== "Front matter"));
  return body < 0 ? 1 : body + 1;
}

function slice(documents: Document[], from: { doc: number; block: number }, to: { doc: number; block: number }): Block[] {
  const blocks: Block[] = [];
  for (let doc = from.doc; doc <= Math.min(to.doc, documents.length - 1); doc += 1) {
    const list = documents[doc].blocks;
    const start = doc === from.doc ? from.block : 0;
    const end = doc === to.doc ? to.block : list.length;
    for (let index = start; index < end; index += 1) blocks.push(list[index]);
  }
  return blocks;
}

function trimBreaks(blocks: Block[]): Block[] {
  let start = 0;
  let end = blocks.length;
  while (start < end && blocks[start].style === "br") start += 1;
  while (end > start && blocks[end - 1].style === "br") end -= 1;
  const result: Block[] = [];
  for (const block of blocks.slice(start, end)) {
    if (block.style === "br" && result[result.length - 1]?.style === "br") continue;
    result.push(block);
  }
  return result;
}

function charCount(blocks: Block[]): number {
  return blocks.reduce((sum, block) => sum + (block.style === "br" ? 0 : block.text.length), 0);
}

function wordCount(blocks: Block[]): number {
  return blocks.reduce((sum, block) => sum + (block.style === "br" ? 0 : (block.text.match(/\S+/g)?.length ?? 0)), 0);
}

function firstHeading(blocks: Block[]): string | null {
  const heading = blocks.find((block) => block.style === "h1" || block.style === "h2" || block.style === "h3");
  return heading && heading.style !== "br" ? heading.text.trim().slice(0, 200) || null : null;
}

/** A chapter over the word limit becomes parts, at headings when possible, else at paragraph ends. */
function splitLong(chapter: Chapter): Chapter[] {
  if (wordCount(chapter.blocks) <= LIMITS.maxChapterWords) return [chapter];
  const parts: Block[][] = [];
  let current: Block[] = [];
  let words = 0;
  for (const block of chapter.blocks) {
    const isHeading = block.style === "h1" || block.style === "h2" || block.style === "h3";
    const blockWords = block.style === "br" ? 0 : (block.text.match(/\S+/g)?.length ?? 0);
    const breakHere = current.length && ((isHeading && words >= LIMITS.partWords / 2) || words >= LIMITS.partWords);
    if (breakHere) {
      parts.push(current);
      current = [];
      words = 0;
    }
    current.push(block);
    words += blockWords;
  }
  if (current.length) parts.push(current);
  return parts.map((blocks, index) => ({
    ...chapter,
    blocks: trimBreaks(blocks),
    title: index === 0 ? chapter.title : `${chapter.title || "Section"} (${index + 1})`,
    fromToc: index === 0 ? chapter.fromToc : false,
  }));
}
