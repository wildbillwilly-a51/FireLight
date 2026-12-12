// Layout-independent reading positions (docs/architecture.md "Position anchor").
// A place is a paragraph and character offset in a chapter's display blocks,
// plus a short quote and a fraction so it survives chapter revisions.

import type { ProseBlock } from "../text/prose.ts";

export type ReadingMode = "scroll" | "pages";

export type Anchor = {
  book: string;
  chapter: number;
  chapterSha256: string;
  /** Index of the display block (ProseBlock.index). */
  paragraph: number;
  /** Character offset inside that paragraph's display text. */
  offset: number;
  /** About 32 characters starting at the anchor, to find it again after a revision. */
  quote: string;
  /** Position within the chapter, 0..1, by characters. */
  fraction: number;
  device: string;
  deviceLabel: string;
  updatedAt: string;
  mode: ReadingMode;
  /**
   * Book files only: the book's content revision the place was made in, and
   * the share of the whole book read. A place from another revision (a new
   * edition) is found again with `resolveInBook`.
   */
  rev?: string;
  bookFraction?: number;
};

export type ChapterBlocks = { number: number; sha256: string; blocks: ProseBlock[] };

export type Resolved = { paragraph: number; offset: number; method: "exact" | "quote" | "fraction" | "start" };

const QUOTE_LENGTH = 32;

function textOf(block: ProseBlock | undefined): string {
  return block && block.kind === "paragraph" ? block.text : "";
}

function totalChars(blocks: ProseBlock[]): number {
  return blocks.reduce((sum, block) => sum + textOf(block).length, 0);
}

/** Characters before (paragraph, offset). */
function charsBefore(blocks: ProseBlock[], paragraph: number, offset: number): number {
  let sum = 0;
  for (const block of blocks) {
    if (block.index >= paragraph) break;
    sum += textOf(block).length;
  }
  return sum + offset;
}

export function makeAnchor(
  chapter: ChapterBlocks,
  paragraph: number,
  offset: number,
  context: { book: string; device: string; deviceLabel: string; mode: ReadingMode; now?: Date },
): Anchor {
  const block = chapter.blocks.find((item) => item.index === paragraph);
  const text = textOf(block);
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  const total = totalChars(chapter.blocks);
  return {
    book: context.book,
    chapter: chapter.number,
    chapterSha256: chapter.sha256,
    paragraph,
    offset: safeOffset,
    quote: text.slice(safeOffset, safeOffset + QUOTE_LENGTH),
    fraction: total ? Math.min(1, charsBefore(chapter.blocks, paragraph, safeOffset) / total) : 0,
    device: context.device,
    deviceLabel: context.deviceLabel,
    updatedAt: (context.now ?? new Date()).toISOString(),
    mode: context.mode,
  };
}

/** Finds an anchor's place in the chapter as it is now. */
export function resolveAnchor(anchor: Pick<Anchor, "chapterSha256" | "paragraph" | "offset" | "quote" | "fraction">, chapter: ChapterBlocks): Resolved {
  const blocks = chapter.blocks;
  if (!blocks.length) return { paragraph: 0, offset: 0, method: "start" };

  if (anchor.chapterSha256 === chapter.sha256) {
    const block = blocks.find((item) => item.index === anchor.paragraph);
    if (block) return { paragraph: block.index, offset: Math.min(anchor.offset, textOf(block).length), method: "exact" };
  }

  // The chapter was revised: look for the quote, nearest the old paragraph first.
  for (const quote of quoteCandidates(anchor.quote)) {
    const found = nearestQuote(blocks, quote.text, anchor.paragraph, quote.window);
    if (found) return { paragraph: found.paragraph, offset: Math.max(0, found.offset - quote.shift), method: "quote" };
  }

  return { ...atFraction(blocks, anchor.fraction), method: anchor.fraction > 0 ? "fraction" : "start" };
}

function quoteCandidates(quote: string): Array<{ text: string; shift: number; window: number }> {
  const candidates: Array<{ text: string; shift: number; window: number }> = [];
  if (quote.trim().length >= 12) candidates.push({ text: quote, shift: 0, window: Infinity });
  // A smaller middle piece survives small edits around the anchor. It is
  // short enough to repeat elsewhere, so only look near the old place.
  if (quote.length >= 24) candidates.push({ text: quote.slice(8, 24), shift: 8, window: 15 });
  return candidates;
}

function nearestQuote(blocks: ProseBlock[], quote: string, near: number, window: number) {
  let best: { paragraph: number; offset: number; distance: number } | null = null;
  for (const block of blocks) {
    if (Math.abs(block.index - near) > window) continue;
    const text = textOf(block);
    let at = text.indexOf(quote);
    while (at >= 0) {
      const distance = Math.abs(block.index - near);
      if (!best || distance < best.distance) best = { paragraph: block.index, offset: at, distance };
      at = text.indexOf(quote, at + 1);
    }
  }
  return best;
}

/** The paragraph whose start is nearest the target share of the chapter: never mid-word. */
function atFraction(blocks: ProseBlock[], fraction: number): { paragraph: number; offset: number } {
  const total = totalChars(blocks);
  const target = Math.max(0, Math.min(1, fraction)) * total;
  let sum = 0;
  let best: { index: number; distance: number } | null = null;
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      const distance = Math.abs(sum - target);
      if (!best || distance < best.distance) best = { index: block.index, distance };
    }
    sum += textOf(block).length;
  }
  return { paragraph: best ? best.index : blocks[0].index, offset: 0 };
}

/** Share of the whole book read at this place, weighting chapters by words. */
export function bookProgress(
  chapters: Array<{ number: number; words: number }>,
  place: { chapter: number; fraction: number } | null,
): number {
  if (!place || !chapters.length) return 0;
  const total = chapters.reduce((sum, chapter) => sum + Math.max(1, chapter.words), 0);
  let before = 0;
  for (const chapter of chapters) {
    if (chapter.number < place.chapter) before += Math.max(1, chapter.words);
  }
  const current = chapters.find((chapter) => chapter.number === place.chapter);
  const within = current ? Math.max(1, current.words) * Math.max(0, Math.min(1, place.fraction)) : 0;
  return Math.max(0, Math.min(1, (before + within) / total));
}

/** An anchor at the start of the paragraph nearest a share of the chapter. */
export function anchorAtFraction(
  chapter: ChapterBlocks,
  fraction: number,
  context: { book: string; device: string; deviceLabel: string; mode: ReadingMode; now?: Date },
): Anchor {
  const spot = atFraction(chapter.blocks, fraction);
  return makeAnchor(chapter, spot.paragraph, spot.offset, context);
}

/** Seek by characters so even a single long paragraph can be scrubbed. */
export function chapterSeekAnchor(chapter: ChapterBlocks, fraction: number, context: Parameters<typeof makeAnchor>[3]): Anchor {
  if (fraction <= 0) return makeAnchor(chapter, chapter.blocks[0]?.index ?? 0, 0, context);
  const textBlocks = chapter.blocks.filter(
    (block): block is Extract<ProseBlock, { kind: "paragraph" }> => block.kind === "paragraph" && block.text.length > 0,
  );
  const last = textBlocks.at(-1);
  if (!last) return makeAnchor(chapter, chapter.blocks[0]?.index ?? 0, 0, context);
  let offset = Math.round(Math.max(0, Math.min(1, fraction)) * totalChars(textBlocks));
  for (const block of textBlocks) {
    if (offset < block.text.length) {
      // Keep a UTF-16 surrogate pair together when the target lands inside it.
      const unit = block.text.charCodeAt(offset);
      if (unit >= 0xdc00 && unit <= 0xdfff && offset > 0) offset -= 1;
      return makeAnchor(chapter, block.index, offset, context);
    }
    offset -= block.text.length;
  }
  return makeAnchor(chapter, last.index, last.text.length, context);
}

/** Finished means on the last chapter and nearly at its end. */
export function isFinished(chapters: Array<{ number: number }>, place: { chapter: number; fraction: number } | null): boolean {
  if (!place || !chapters.length) return false;
  const last = Math.max(...chapters.map((chapter) => chapter.number));
  return place.chapter >= last && place.fraction >= 0.97;
}

// ---------------------------------------------------------------------------
// Book files (phase 5): a place made in another revision of the book (a new
// edition) is found again across the whole book. Places are never rewritten
// where they are stored; the reader translates them when the book opens.

/** Share of the whole book, by characters, at a place in these chapters (ordered). */
export function bookShare(chapters: ChapterBlocks[], place: { chapter: number; paragraph: number; offset: number }): number {
  const total = chapters.reduce((sum, chapter) => sum + totalChars(chapter.blocks), 0);
  if (!total) return 0;
  let before = 0;
  for (const chapter of chapters) {
    if (chapter.number === place.chapter) {
      before += charsBefore(chapter.blocks, place.paragraph, place.offset);
      break;
    }
    before += totalChars(chapter.blocks);
  }
  return Math.max(0, Math.min(1, before / total));
}

export type BookResolved = { chapter: number; paragraph: number; offset: number; method: "quote" | "fraction" | "start" | "end" };

/**
 * Finds a place from another revision of the book: its quote anywhere in the
 * book, the match nearest its old share of the book; else that share itself
 * (approximate). `chapters` must be the whole book, in order.
 */
export function resolveInBook(
  anchor: Pick<Anchor, "chapter" | "quote" | "fraction" | "bookFraction">,
  chapters: ChapterBlocks[],
): BookResolved {
  const first = chapters[0];
  if (!first) return { chapter: anchor.chapter, paragraph: 0, offset: 0, method: "start" };
  const target =
    typeof anchor.bookFraction === "number"
      ? anchor.bookFraction
      : Math.max(0, Math.min(1, (anchor.chapter - 1 + anchor.fraction) / Math.max(1, chapters.length)));
  if (anchor.quote.trim().length >= 12) {
    let best: { chapter: number; paragraph: number; offset: number; distance: number } | null = null;
    for (const chapter of chapters) {
      for (const block of chapter.blocks) {
        if (block.kind !== "paragraph") continue;
        let at = block.text.indexOf(anchor.quote);
        while (at >= 0) {
          const distance = Math.abs(bookShare(chapters, { chapter: chapter.number, paragraph: block.index, offset: at }) - target);
          if (!best || distance < best.distance) best = { chapter: chapter.number, paragraph: block.index, offset: at, distance };
          at = block.text.indexOf(anchor.quote, at + 1);
        }
      }
    }
    if (best) return { chapter: best.chapter, paragraph: best.paragraph, offset: best.offset, method: "quote" };
  }
  const last = chapters[chapters.length - 1];
  if (target >= 0.999) {
    const block = [...last.blocks].reverse().find((item) => item.kind === "paragraph");
    return block && block.kind === "paragraph"
      ? { chapter: last.number, paragraph: block.index, offset: block.text.length, method: "end" }
      : { chapter: last.number, paragraph: 0, offset: 0, method: "end" };
  }
  const total = chapters.reduce((sum, chapter) => sum + totalChars(chapter.blocks), 0);
  let remaining = target * total;
  for (const chapter of chapters) {
    const size = totalChars(chapter.blocks);
    if (remaining < size || chapter === last) {
      const spot = atFraction(chapter.blocks, size ? remaining / size : 0);
      return { chapter: chapter.number, paragraph: spot.paragraph, offset: spot.offset, method: target > 0 ? "fraction" : "start" };
    }
    remaining -= size;
  }
  return { chapter: first.number, paragraph: 0, offset: 0, method: "start" };
}

/**
 * The anchor as a place in this revision of a book file. An anchor from the
 * same revision (or with none) is returned as it is; one from another
 * revision is found again with `resolveInBook`, keeping its device and time.
 */
export function translateAnchor(anchor: Anchor, chapters: ChapterBlocks[], rev: string): Anchor {
  if (!anchor.rev || anchor.rev === rev || !chapters.length) return anchor;
  const spot = resolveInBook(anchor, chapters);
  const chapter = chapters.find((item) => item.number === spot.chapter) ?? chapters[0];
  const moved = makeAnchor(chapter, spot.paragraph, spot.offset, {
    book: anchor.book,
    device: anchor.device,
    deviceLabel: anchor.deviceLabel,
    mode: anchor.mode,
    now: new Date(anchor.updatedAt),
  });
  return { ...moved, rev, bookFraction: bookShare(chapters, moved) };
}

/** Adds the revision and the share of the book to a place in a book file. */
export function withBookPlace(anchor: Anchor, chapters: ChapterBlocks[], rev: string): Anchor {
  return { ...anchor, rev, bookFraction: Math.round(bookShare(chapters, anchor) * 1e6) / 1e6 };
}

/** The share of a book read, for the library: a place from another revision uses its own share of the book. */
export function progressOf(book: { chapters: Array<{ number: number; words: number }>; revision: string | null }, place: Anchor | null): number {
  if (place?.rev && book.revision && place.rev !== book.revision && typeof place.bookFraction === "number") return place.bookFraction;
  return bookProgress(book.chapters, place);
}

/** Finished, for the library, with the same allowance for another revision. */
export function finishedOf(book: { chapters: Array<{ number: number }>; revision: string | null }, place: Anchor | null): boolean {
  if (place?.rev && book.revision && place.rev !== book.revision && typeof place.bookFraction === "number") return place.bookFraction >= 0.99;
  return isFinished(book.chapters, place);
}
