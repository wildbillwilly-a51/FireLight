// Bookmarks and the "another device read further" prompt: pure logic shared by
// the server, the device store and the reader (unit-tested in tests/marks.test.ts).

import type { Anchor } from "./anchor.ts";

/**
 * A bookmark. Highlights and notes will later share this shape (the server's
 * `bookmarks.kind`). A delete is a tombstone (`deletedAt`) so it reaches every
 * device; for each id the newest `updatedAt` wins.
 */
export type Bookmark = {
  id: string;
  book: string;
  anchor: Anchor;
  /** A short passage from the place, shown in the list. */
  quote: string;
  label: string | null;
  device: string;
  deviceLabel: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export const BOOKMARK_ID = /^bm_[0-9a-f]{32}$/;

/** About this many words from a place: a passage starting at its word, cut at a word. */
export function excerpt(text: string, offset: number, max = 120): string {
  let start = Math.max(0, Math.min(offset, text.length));
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  const rest = text.slice(start).replace(/\s+/g, " ").trim();
  if (rest.length <= max) return rest;
  const cut = rest.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut.slice(0, max)).replace(/[\s,;:.–—-]+$/, "")}…`;
}

/** Joins two lists of bookmarks: for each id, the newest change wins. */
export function mergeBookmarks(...lists: Bookmark[][]): Bookmark[] {
  const byId = new Map<string, Bookmark>();
  for (const list of lists) {
    for (const mark of list) {
      const known = byId.get(mark.id);
      if (!known || known.updatedAt < mark.updatedAt) byId.set(mark.id, mark);
    }
  }
  return [...byId.values()];
}

/** A book's bookmarks that are not deleted, in reading order. */
export function bookmarksOf(list: Bookmark[], book: string): Bookmark[] {
  return list
    .filter((mark) => mark.book === book && !mark.deletedAt)
    .sort((a, b) => a.anchor.chapter - b.anchor.chapter || a.anchor.paragraph - b.anchor.paragraph || a.anchor.offset - b.anchor.offset);
}

/** Words read before a place, weighting chapters by their word counts. */
export function wordsBefore(chapters: Array<{ number: number; words: number }>, place: { chapter: number; fraction: number }): number {
  let words = 0;
  for (const chapter of chapters) {
    if (chapter.number < place.chapter) words += Math.max(1, chapter.words);
    else if (chapter.number === place.chapter) words += Math.max(1, chapter.words) * Math.max(0, Math.min(1, place.fraction));
  }
  return words;
}

/** Further apart than about one page of text. */
export const PAGE_WORDS = 250;

export type OtherPlace = { anchor: Anchor; direction: "further" | "earlier"; key: string };

/**
 * The place another device holds for this book, when it is worth offering:
 * newer than this device's place, more than about a page away, and not
 * dismissed with "Stay here" (dismissal lasts until that device moves again).
 */
export function otherDevicePlace({
  book,
  chapters,
  mine,
  positions,
  thisDevice,
  dismissed,
}: {
  book: string;
  chapters: Array<{ number: number; words: number }>;
  mine: Anchor | null;
  positions: Anchor[];
  thisDevice: string;
  dismissed: string | undefined;
}): OtherPlace | null {
  if (!mine) return null;
  let newest: Anchor | null = null;
  for (const anchor of positions) {
    if (anchor.book !== book || anchor.device === thisDevice) continue;
    if (!newest || newest.updatedAt < anchor.updatedAt) newest = anchor;
  }
  if (!newest || newest.updatedAt <= mine.updatedAt) return null;
  const key = `${newest.device}|${newest.updatedAt}`;
  if (dismissed === key) return null;
  const distance = wordsBefore(chapters, newest) - wordsBefore(chapters, mine);
  if (Math.abs(distance) <= PAGE_WORDS) return null;
  return { anchor: newest, direction: distance > 0 ? "further" : "earlier", key };
}
