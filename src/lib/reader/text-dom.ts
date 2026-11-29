// Browser helpers that connect anchors (paragraph + character offset in the
// display text) to where that text is drawn. A paragraph element's text
// content is exactly its block's display text (src/lib/text/prose.ts).

/** The text node and local offset holding a character of an element's text. */
function locate(element: HTMLElement, offset: number): { node: Text; at: number } | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.data.length;
    if (remaining < length) return { node, at: remaining };
    remaining -= length;
    last = node;
  }
  return last ? { node: last, at: last.data.length } : null;
}

/**
 * The first letter at or after an offset. A space where a line wraps has no
 * place of its own (it hangs past the end of the line before), so places and
 * measurements use the letter after it.
 */
export function visibleOffset(text: string, offset: number): number {
  let at = Math.max(0, Math.min(offset, text.length));
  while (at < text.length && /\s/.test(text[at])) at += 1;
  return at < text.length ? at : Math.max(0, Math.min(offset, text.length));
}

/** The box of one character of an element's text (the next letter, for a space), or null. */
export function charRect(element: HTMLElement, offset: number): DOMRect | null {
  const text = element.textContent ?? "";
  const length = text.length;
  if (!length) return null;
  const clamped = Math.max(0, Math.min(visibleOffset(text, offset), length - 1));
  const start = locate(element, clamped);
  if (!start) return null;
  const range = document.createRange();
  range.setStart(start.node, start.at);
  range.setEnd(start.node, Math.min(start.at + 1, start.node.data.length));
  // A letter just after a hyphenation break also reports a box at the end of
  // the line before (empty, or the drawn hyphen). The letter's own box comes
  // last: take the last box with any width.
  const rects = [...range.getClientRects()];
  return rects.findLast((rect) => rect.width > 0) ?? rects.findLast((rect) => rect.height > 0) ?? rects[0] ?? null;
}

/**
 * The smallest character offset for which `after(rect)` holds, assuming it
 * holds for every later character too (for example "drawn on page 3 or
 * later"). Returns the text length when no character qualifies.
 */
export function firstOffsetWhere(element: HTMLElement, after: (rect: DOMRect) => boolean): number {
  const length = element.textContent?.length ?? 0;
  let low = 0;
  let high = length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const rect = charRect(element, mid);
    if (rect && after(rect)) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * Inserts an element (one with no text, so offsets stay the same) just before
 * a character of an element's text, splitting its text node if needed.
 */
export function insertBefore(element: HTMLElement, offset: number, node: HTMLElement): boolean {
  const spot = locate(element, offset);
  if (!spot) return false;
  if (spot.at === 0) spot.node.before(node);
  else if (spot.at < spot.node.data.length) spot.node.splitText(spot.at).before(node);
  else spot.node.after(node);
  return true;
}

/** The start of the word holding a character: a page break never splits a word. */
export function wordStart(text: string, offset: number): number {
  let start = Math.max(0, Math.min(offset, text.length));
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  return start;
}

/** The selector for a display block's element. */
export function blockSelector(chapter: number, paragraph: number): string {
  return `[data-c="${chapter}"][data-p="${paragraph}"]`;
}
