"use client";

// Page mode (docs/mockups/ReaderPage.dc.html). Each chapter is its own strip
// of CSS columns, one column per page, side by side on a track that slides
// one page at a time. A chapter therefore always starts on a fresh page and
// its last page may be partly empty. Swipes follow the finger; taps on the
// left 30% go back, the right 40% forward, and the middle shows the controls.
//
// Only the current chapter and its neighbours are laid out. Page numbers are
// worked out from the layout; the place itself is always an anchor: the first
// character on the page.
//
// On a wide landscape screen the reader can choose two pages side by side, like
// an open book: the frame then holds two columns and a turn moves by both. A
// chapter still starts on a fresh left-hand page, and the place is the first
// character of the left page.
//
// When the view is laid out again at an anchor (opening, rotation, a new text
// size or a jump), a column break goes just before the anchor's character, so
// the line the reader was at is the first line of the page, not somewhere down
// it. The page before the break ends early. The break goes when the view is
// next laid out from an anchor, or when its chapter leaves the layout.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { device } from "@/lib/client/device.ts";
import { makeAnchor, resolveAnchor, type Anchor } from "@/lib/reader/anchor.ts";
import { END, pageAt, pagesFromExtent, step, swipeTurn, windowAround, type PageInfo, type PagePlace } from "@/lib/reader/pages.ts";
import { blockSelector, charRect, firstOffsetWhere, insertBefore, visibleOffset, wordStart } from "@/lib/reader/text-dom.ts";
import { ChapterSection, type Parsed } from "./chapter.tsx";

export type { PageInfo };

/** What the reader can ask a view: is this place on the screen now? (Bookmarks.) */
export type ViewHandle = { isShowing: (place: Anchor) => boolean };

const TURN = "transform var(--read-turn-duration, 280ms) cubic-bezier(0.2, 0.7, 0.3, 1)";

type Drag = { id: number; x: number; y: number; t: number; dx: number; active: boolean };

/** Single pages in a laid-out strip, from the right edge of its last line. */
function measure(strip: HTMLElement, stride: number): number {
  const base = strip.getBoundingClientRect().left;
  let right = base;
  const last = strip.lastElementChild;
  if (last) for (const rect of last.getClientRects()) right = Math.max(right, rect.right);
  return pagesFromExtent(right - base, stride);
}

export function PageView({
  ref,
  parsed,
  numbers,
  start,
  bookId,
  end,
  atEnd,
  onPlace,
  onReadForward,
  onPage,
  onOpenControls,
  columns = 1,
}: {
  ref?: React.Ref<ViewHandle>;
  parsed: Map<number, Parsed>;
  numbers: number[];
  /** Where to open. Read once, when the view mounts. */
  start: Anchor | null;
  bookId: string;
  end: React.ReactNode;
  /** True while the "end of book" page is showing. */
  atEnd: boolean;
  onPlace: (anchor: Anchor, byUser: boolean) => void;
  onReadForward: () => void;
  onPage: (info: PageInfo) => void;
  onOpenControls: (byKeyboard?: boolean) => void;
  /** Pages side by side: 2 on a wide landscape screen when the reader chooses it. */
  columns?: 1 | 2;
}) {
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [initial] = useState(start);
  const sequence = useMemo(() => [...numbers, END], [numbers]);
  const [center, setCenter] = useState(() => (initial && parsed.has(initial.chapter) ? initial.chapter : (numbers[0] ?? END)));
  const [fontsReady, setFontsReady] = useState(false);

  const at = useRef<PagePlace>({ chapter: center, page: 0 });
  /** The place: where the view opened, or the first character of the page turned to. */
  const anchor = useRef<Anchor | null>(initial);
  /** When set, the next layout finds the page from the anchor (opening, resizing, a revised chapter). */
  const relocate = useRef(true);
  const reported = useRef(false);
  /**
   * stride: one view (one page, or two side by side) plus the gap after it;
   * span: the text's width across the view; column: one page plus its gap.
   */
  const geometry = useRef({ stride: 0, span: 0, column: 0, columns: 0 });
  const pages = useRef(new Map<number, number>());
  const singles = useRef(new Map<number, number>());
  const offsets = useRef(new Map<number, number>());
  const shaOfCurrent = useRef<string | undefined>(undefined);
  const recenter = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  /** The column break placed before the anchor: what was added, to take it out again. */
  const pageBreak = useRef<{ element: HTMLElement; added: HTMLElement[]; classes: string[] } | null>(null);

  // The chapters laid out now. A new list (a turn into another chapter, a
  // download, a revision) means a new layout.
  const visible = useMemo(() => windowAround(center, sequence).filter((n) => n === END || parsed.has(n)), [center, sequence, parsed]);

  useEffect(() => {
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (!cancelled) setFontsReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const stripOf = useCallback((chapter: number) => track.current?.querySelector<HTMLElement>(`[data-strip="${chapter}"]`) ?? null, []);

  /** Moves the track to the current page. */
  const show = useCallback((animate: boolean) => {
    const element = track.current;
    if (!element) return;
    const x = (offsets.current.get(at.current.chapter) ?? 0) + at.current.page * geometry.current.stride;
    element.style.transition = animate ? TURN : "none";
    element.style.transform = `translate3d(${-x}px, 0, 0)`;
  }, []);

  const report = useCallback(() => {
    const { chapter, page } = at.current;
    const count = pages.current.get(chapter) ?? 1;
    onPage({ chapter, page, pages: count, across: geometry.current.columns || 1, singles: singles.current.get(chapter) ?? count });
  }, [onPage]);

  /** How far right of its chapter's first column an anchor is drawn (0 when it cannot be found). */
  const xOf = useCallback(
    (place: Anchor): number | null => {
      const chapter = parsed.get(place.chapter);
      const strip = stripOf(place.chapter);
      if (!chapter || !strip) return null;
      const spot = resolveAnchor(place, chapter);
      if (spot.paragraph === (chapter.blocks[0]?.index ?? 0) && spot.offset === 0) return 0;
      const element = strip.querySelector<HTMLElement>(blockSelector(place.chapter, spot.paragraph));
      if (!element) return 0;
      const rect = (spot.offset > 0 ? charRect(element, spot.offset) : null) ?? element.getClientRects()[0];
      if (!rect) return 0;
      return rect.left - strip.getBoundingClientRect().left;
    },
    [parsed, stripOf],
  );

  /** The page (or pair of pages) holding an anchor, in the laid-out chapters. */
  const pageOf = useCallback(
    (place: Anchor): PagePlace | null => {
      const count = pages.current.get(place.chapter);
      const x = xOf(place);
      if (count === undefined || x === null) return null;
      return { chapter: place.chapter, page: pageAt(x, geometry.current.stride, count) };
    },
    [xOf],
  );

  /** The first character on a page, as an anchor. */
  const anchorOf = useCallback(
    (place: PagePlace): Anchor | null => {
      const me = device();
      const context = { book: bookId, device: me.id, deviceLabel: me.label, mode: "pages" as const };
      if (place.chapter === END) {
        // The end of the book: the very end of the last chapter.
        const last = parsed.get(numbers[numbers.length - 1]);
        const block = last ? [...last.blocks].reverse().find((item) => item.kind === "paragraph") : undefined;
        return last && block && block.kind === "paragraph" ? makeAnchor(last, block.index, block.text.length, context) : null;
      }
      const chapter = parsed.get(place.chapter);
      const strip = stripOf(place.chapter);
      if (!chapter || !strip) return null;
      const { stride, span } = geometry.current;
      const columnLeft = strip.getBoundingClientRect().left + place.page * stride;
      const columnRight = columnLeft + span;
      for (const element of strip.querySelectorAll<HTMLElement>("p[data-p]")) {
        const rects = element.getClientRects();
        if (!rects.length) continue;
        if (rects[0].left >= columnRight - 1) break; // starts on a later page
        let onPage = false;
        for (const rect of rects) if (rect.right > columnLeft + 1 && rect.left < columnRight - 1) onPage = true;
        if (!onPage) continue;
        const paragraph = Number(element.dataset.p);
        // A paragraph carried over from the previous page: find its first character on this page.
        // The place starts on a letter, never on the space where a line wrapped.
        const offset =
          rects[0].left < columnLeft - 1 ? visibleOffset(element.textContent ?? "", firstOffsetWhere(element, (rect) => rect.left >= columnLeft - 1)) : 0;
        return makeAnchor(chapter, paragraph, offset, context);
      }
      return null;
    },
    [bookId, numbers, parsed, stripOf],
  );

  /** Takes out the column break before the anchor, restoring the paragraph as rendered. */
  const clearBreak = useCallback(() => {
    const placed = pageBreak.current;
    pageBreak.current = null;
    if (!placed) return;
    for (const node of placed.added) node.remove();
    placed.element.classList.remove(...placed.classes);
    placed.element.normalize();
  }, []);

  /** Whether a character (or a block's start, at offset 0) is drawn on the first line of a page. */
  const onFirstLine = useCallback((element: HTMLElement, offset: number): boolean => {
    const frameElement = frame.current;
    const rect = offset > 0 ? charRect(element, offset) : element.getClientRects()[0];
    if (!frameElement || !rect) return false;
    const style = getComputedStyle(element);
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.6;
    return rect.top - frameElement.getBoundingClientRect().top < line * 0.75;
  }, []);

  /**
   * Puts a column break just before the anchor's character, so it starts a
   * page. Returns true if the layout changed. If the browser does not break
   * there, the break is taken out again and the anchor stays mid-page.
   */
  const breakBefore = useCallback(
    (place: Anchor): boolean => {
      const chapter = parsed.get(place.chapter);
      const strip = stripOf(place.chapter);
      if (!chapter || !strip) return false;
      const spot = resolveAnchor(place, chapter);
      if (spot.paragraph === (chapter.blocks[0]?.index ?? 0) && spot.offset === 0) return false; // the chapter start
      const element = strip.querySelector<HTMLElement>(blockSelector(place.chapter, spot.paragraph));
      if (!element || onFirstLine(element, spot.offset)) return false;
      // Break at the start of the anchor's word (a page that began with the
      // end of a hyphenated word starts with the whole word instead).
      const text = element.textContent ?? "";
      // The chapter endpoint belongs to its existing last page.
      if (spot.offset >= text.length) return false;
      const at = wordStart(text, visibleOffset(text, spot.offset));
      if (at === 0 && spot.paragraph === (chapter.blocks[0]?.index ?? 0)) return false; // the chapter's first word
      if (at === 0) {
        element.classList.add("fl-break-before");
        pageBreak.current = { element, added: [], classes: ["fl-break-before"] };
      } else {
        // An empty block inside the paragraph: the text before it ends a page,
        // the text after it starts the next one.
        const mark = document.createElement("span");
        mark.className = "fl-break-mark";
        mark.setAttribute("aria-hidden", "true");
        if (!insertBefore(element, at, mark)) return false;
        pageBreak.current = { element, added: [mark], classes: [] };
        // Some browsers indent the continued line like a new paragraph: keep the
        // indent on the paragraph's real first line only.
        const rect = charRect(element, at);
        const stripLeft = strip.getBoundingClientRect().left;
        const { column } = geometry.current;
        if (rect && column && rect.left - (stripLeft + Math.floor((rect.left + 1 - stripLeft) / column) * column) > 1) {
          element.classList.add("fl-break-noindent");
          pageBreak.current.classes.push("fl-break-noindent");
          if (!element.classList.contains("fl-first")) {
            const indent = document.createElement("span");
            indent.className = "fl-break-indent";
            indent.setAttribute("aria-hidden", "true");
            insertBefore(element, 0, indent);
            pageBreak.current.added.push(indent);
          }
        }
      }
      if (onFirstLine(element, spot.offset)) return true;
      clearBreak();
      return false;
    },
    [clearBreak, onFirstLine, parsed, stripOf],
  );

  /** Lays out the strips, works out page counts and shows the current page. */
  const layout = useCallback(() => {
    const frameElement = frame.current;
    const trackElement = track.current;
    if (!frameElement || !trackElement) return;
    // Each page has the reader's margin on both sides, so two pages side by
    // side have a double margin between them, like the gutter of a book.
    const stride = frameElement.clientWidth;
    const column = stride / columns;
    const style = getComputedStyle(frameElement);
    const margin = Math.min(parseFloat(style.getPropertyValue("--read-margin")) || 30, column / 6);
    const width = Math.max(120, column - 2 * margin);
    const gap = column - width;
    // A change between one and two pages finds the place again.
    if (geometry.current.columns !== columns) relocate.current = true;
    geometry.current = { stride, span: stride - gap, column, columns };
    trackElement.style.setProperty("--page-w", `${width}px`);
    trackElement.style.setProperty("--page-gap", `${gap}px`);
    trackElement.style.setProperty("--page-h", `${frameElement.clientHeight}px`);

    const measureAll = () => {
      pages.current = new Map();
      singles.current = new Map();
      offsets.current = new Map();
      let left = 0;
      for (const strip of trackElement.querySelectorAll<HTMLElement>("[data-strip]")) {
        const chapter = Number(strip.dataset.strip);
        strip.style.left = `${gap / 2 + left}px`;
        const single = chapter === END ? 1 : measure(strip, column);
        const count = Math.ceil(single / columns);
        singles.current.set(chapter, single);
        pages.current.set(chapter, count);
        offsets.current.set(chapter, left);
        left += count * stride;
      }
    };

    // A revised current chapter: find the place again by its text.
    const sha = parsed.get(at.current.chapter)?.sha256;
    if (shaOfCurrent.current !== undefined && sha !== shaOfCurrent.current) relocate.current = true;
    // A break whose chapter left the layout went with it.
    if (pageBreak.current && !pageBreak.current.element.isConnected) pageBreak.current = null;
    if (relocate.current) clearBreak();
    measureAll();
    if (relocate.current && at.current.chapter !== END && anchor.current) {
      const found = pageOf(anchor.current);
      if (found) at.current = found;
      // Keep the reader's line at the top of the page.
      if (found && breakBefore(anchor.current)) {
        measureAll();
        // Two pages side by side: a line moved to the top of the right-hand
        // page would leave the left one ending early, a visible gap. Leave
        // the text as it falls there instead; the line is still on screen.
        const x = columns > 1 ? xOf(anchor.current) : null;
        if (x !== null && Math.floor((x + 1) / column) % columns !== 0) {
          clearBreak();
          measureAll();
        }
        at.current = pageOf(anchor.current) ?? at.current;
      }
    }
    relocate.current = false;
    if (!pages.current.has(at.current.chapter)) at.current = { chapter: visible[0] ?? END, page: 0 };
    const count = pages.current.get(at.current.chapter) ?? 1;
    at.current = { chapter: at.current.chapter, page: Math.max(0, Math.min(count - 1, at.current.page)) };
    shaOfCurrent.current = parsed.get(at.current.chapter)?.sha256;
    show(false);
    report();

    if (!reported.current) {
      reported.current = true;
      const place = anchor.current && parsed.has(anchor.current.chapter) ? anchor.current : anchorOf(at.current);
      if (place) {
        anchor.current = place;
        onPlace(place, false);
      }
      if (document.activeElement === document.body) frameElement.focus({ preventScroll: true });
    }
  }, [anchorOf, breakBefore, clearBreak, columns, onPlace, pageOf, parsed, report, show, visible, xOf]);

  useLayoutEffect(() => {
    if (fontsReady) layout();
  }, [fontsReady, layout]);

  // A place is showing when it falls on the current page (worked out from the
  // layout, so a page still sliding into view counts).
  useImperativeHandle(
    ref,
    () => ({
      isShowing: (place: Anchor) => {
        if (!reported.current || place.chapter !== at.current.chapter) return false;
        const found = pageOf(place);
        return Boolean(found && found.page === at.current.page);
      },
    }),
    [pageOf],
  );

  const forwardTurns = useRef(0);
  const turn = useCallback(
    (direction: 1 | -1) => {
      const next = step(at.current, direction, sequence, (chapter) => pages.current.get(chapter));
      if (!next) {
        show(true); // spring back after a drag
        // The neighbour is not laid out yet (very fast turning): bring it in.
        if (at.current.chapter !== center) setCenter(at.current.chapter);
        return;
      }
      at.current = next;
      show(true);
      report();
      const place = anchorOf(next);
      if (place) {
        anchor.current = place;
        onPlace(place, true);
        if (direction === 1) {
          forwardTurns.current += 1;
          if (forwardTurns.current >= 2) onReadForward();
        } else forwardTurns.current = 0;
      }
      // Once the turn has finished, lay out the chapters around the new one.
      clearTimeout(recenter.current);
      recenter.current = setTimeout(() => setCenter(at.current.chapter), 320);
    },
    [anchorOf, center, onPlace, onReadForward, report, sequence, show],
  );

  useEffect(() => () => clearTimeout(recenter.current), []);

  // Rotation or a window resize: lay out again and return to the same place.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let size = `${element.clientWidth}x${element.clientHeight}`;
    let animation = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(() => {
        const now = `${element.clientWidth}x${element.clientHeight}`;
        if (now === size || !reported.current) return;
        size = now;
        relocate.current = true;
        layout();
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(animation);
    };
  }, [layout]);

  // Keyboard: arrows, Page Up/Down and space turn pages.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable], [role='slider']")) return;
      const onButton = Boolean(target?.closest("button, a"));
      let direction: 1 | -1 | 0 = 0;
      if (event.key === "ArrowRight" || event.key === "ArrowDown" || event.key === "PageDown") direction = 1;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "PageUp") direction = -1;
      else if (event.key === " " && !onButton) direction = event.shiftKey ? -1 : 1;
      if (!direction) return;
      event.preventDefault();
      turn(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turn]);

  // Swipes: the page follows the finger, then turns or springs back.
  const onPointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".fl-page-end button, .fl-page-end a")) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, t: event.timeStamp, dx: 0, active: false };
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const current = drag.current;
    const element = track.current;
    if (!current || current.id !== event.pointerId || !element) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.active) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      current.active = true;
      root.current?.setPointerCapture(event.pointerId);
    }
    current.dx = dx;
    // Resist at the start and end of the book.
    const open = step(at.current, dx < 0 ? 1 : -1, sequence, (chapter) => pages.current.get(chapter)) !== null;
    const x = (offsets.current.get(at.current.chapter) ?? 0) + at.current.page * geometry.current.stride;
    element.style.transition = "none";
    element.style.transform = `translate3d(${-x + (open ? dx : dx / 4)}px, 0, 0)`;
  };

  const finishDrag = (event: React.PointerEvent, cancelled: boolean) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (!current.active) return;
    // The click that follows a swipe is not a tap.
    suppressClick.current = true;
    setTimeout(() => {
      suppressClick.current = false;
    }, 0);
    const direction = cancelled ? 0 : swipeTurn(current.dx, event.timeStamp - current.t, geometry.current.stride);
    if (direction) turn(direction);
    else show(true);
  };

  const tapBack = () => {
    if (!suppressClick.current) turn(-1);
  };
  const tapForward = () => {
    if (!suppressClick.current) turn(1);
  };
  const tapMiddle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!suppressClick.current) onOpenControls(event.detail === 0);
  };
  const tapEndPage = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!atEnd || suppressClick.current || (event.target as HTMLElement).closest("button, a")) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - left) / width;
    if (x >= 0.3 && x < 0.6) onOpenControls();
  };
  // A mouse click or tap must not park keyboard focus on a tap zone: the
  // browser would then draw the zone's focus ring at the next key press.
  // Focus still leaves whatever had it, so Space can't press that button.
  // Tabbing to a zone from the keyboard still shows its ring.
  const keepFocusOffZone = (event: React.MouseEvent) => {
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  return (
    <div
      className="fl-pages"
      data-columns={columns}
      ref={root}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finishDrag(event, false)}
      onPointerCancel={(event) => finishDrag(event, true)}
      onClick={tapEndPage}
    >
      <div className="fl-page-frame" ref={frame} tabIndex={-1}>
        <div className={fontsReady ? "fl-prose fl-page-track" : "fl-prose fl-page-track fl-page-pending"} ref={track} lang="en">
          {visible.map((number) =>
            number === END ? (
              <section key="end" className="fl-page-strip fl-page-end" data-strip={END}>
                {end}
              </section>
            ) : (
              <ChapterSection key={`${number}-${parsed.get(number)!.sha256}`} chapter={parsed.get(number)!} strip />
            ),
          )}
        </div>
      </div>
      <div className={atEnd ? "fl-page-zones fl-page-zones-end" : "fl-page-zones"}>
        <button type="button" className="fl-zone-prev" aria-label="Previous page" onMouseDown={keepFocusOffZone} onClick={tapBack} />
        <button type="button" className="fl-zone-middle" aria-label="Show reading controls" data-reader-controls-trigger onMouseDown={keepFocusOffZone} onClick={tapMiddle} />
        <button type="button" className="fl-zone-next" aria-label="Next page" onMouseDown={keepFocusOffZone} onClick={tapForward} />
      </div>
    </div>
  );
}
