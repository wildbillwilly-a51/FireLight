// Page-mode arithmetic (docs/architecture.md "Rendering"). Each chapter is laid
// out on its own in CSS columns one page wide, so a chapter always starts on a
// fresh page and its last page can be partly empty. A page is identified by
// its chapter and its index within that chapter; the saved place is always an
// anchor, never a page number.

/** The "end of book" page after the last chapter. */
export const END = -1;

export type PagePlace = { chapter: number; page: number };

/**
 * The view showing: `page` and `pages` count views (one page, or two side by
 * side when `across` is 2, as on a wide landscape screen); `singles` is the
 * chapter's length in single pages.
 */
export type PageInfo = { chapter: number; page: number; pages: number; across: number; singles: number };

/** The page numbers on screen and the chapter's pages, e.g. "3–4" of 19. */
export function pageNumbers(info: PageInfo): { shown: string; total: number } {
  const first = info.page * info.across + 1;
  const last = Math.min(first + info.across - 1, info.singles);
  return { shown: last > first ? `${first}–${last}` : String(first), total: Math.max(info.singles, first) };
}

/**
 * Pages a chapter needs, from how far its content reaches to the right of its
 * first column. `stride` is one page plus the gap between columns.
 */
export function pagesFromExtent(extent: number, stride: number): number {
  if (!(stride > 0) || !(extent > 0)) return 1;
  return Math.max(1, Math.floor((extent - 1) / stride) + 1);
}

/** The page holding a point `x` pixels right of the chapter's first column. */
export function pageAt(x: number, stride: number, pages: number): number {
  if (!(stride > 0)) return 0;
  return Math.max(0, Math.min(pages - 1, Math.floor((x + 1) / stride)));
}

/**
 * The next or previous page. Turning past a chapter's last page goes to the
 * first page of the next chapter; turning back from a first page goes to the
 * last page of the previous one. `sequence` is the chapter order, ending with
 * END. Returns null at either end, or when the neighbour is not laid out yet.
 */
export function step(
  at: PagePlace,
  direction: 1 | -1,
  sequence: number[],
  pagesOf: (chapter: number) => number | undefined,
): PagePlace | null {
  const pages = pagesOf(at.chapter);
  if (pages === undefined) return null;
  if (direction === 1 && at.page < pages - 1) return { chapter: at.chapter, page: at.page + 1 };
  if (direction === -1 && at.page > 0) return { chapter: at.chapter, page: at.page - 1 };
  const index = sequence.indexOf(at.chapter);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= sequence.length) return null;
  const chapter = sequence[next];
  const neighbourPages = pagesOf(chapter);
  if (neighbourPages === undefined) return null;
  return { chapter, page: direction === 1 ? 0 : neighbourPages - 1 };
}

/** The chapters laid out at once: the current one and one on each side. */
export function windowAround(center: number, sequence: number[]): number[] {
  const index = Math.max(0, sequence.indexOf(center));
  return sequence.slice(Math.max(0, index - 1), index + 2);
}

/**
 * Whether a finished swipe turns the page: 1 forward (finger moved left),
 * -1 back, 0 stay. A long drag or a quick flick both count.
 */
export function swipeTurn(dx: number, milliseconds: number, stride: number): 1 | -1 | 0 {
  const speed = milliseconds > 0 ? dx / milliseconds : 0;
  const far = Math.abs(dx) > Math.max(40, stride * 0.18);
  const flick = Math.abs(dx) > 24 && Math.abs(speed) > 0.35;
  if (!far && !flick) return 0;
  return dx < 0 ? 1 : -1;
}

/** Reading time left in a chapter, in whole minutes (at least 1 when any is left). */
export function minutesLeft(words: number, fraction: number, wordsPerMinute = 230): number {
  const left = Math.max(0, words) * (1 - Math.max(0, Math.min(1, fraction)));
  return left < 1 ? 0 : Math.max(1, Math.round(left / wordsPerMinute));
}
