"use client";

// Scroll mode (docs/mockups/ReaderScroll.dc.html): one continuous column across
// chapters, a few chapters rendered around the reader's place, more added as
// they approach. The place is the first paragraph more than half visible.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { device } from "@/lib/client/device.ts";
import { makeAnchor, resolveAnchor, type Anchor } from "@/lib/reader/anchor.ts";
import { blockSelector, charRect } from "@/lib/reader/text-dom.ts";
import { ChapterSection, type Parsed } from "./chapter.tsx";
import type { ViewHandle } from "./page-view.tsx";

const WINDOW_MAX = 7;

/** Scrolls so the anchor's line is near the top of the screen. */
function scrollToAnchor(container: HTMLElement, parsed: Map<number, Parsed>, anchor: Anchor | null, topInset: number) {
  const chapter = anchor ? parsed.get(anchor.chapter) : undefined;
  if (!anchor || !chapter) {
    container.scrollTop = 0;
    return;
  }
  const spot = resolveAnchor(anchor, chapter);
  const firstBlock = chapter.blocks[0]?.index ?? 0;
  if (spot.paragraph === firstBlock && spot.offset === 0) {
    // The chapter's start: show its heading too.
    const section = container.querySelector<HTMLElement>(`section[data-chapter="${anchor.chapter}"]`);
    container.scrollTop = section ? Math.max(0, section.offsetTop - topInset) : 0;
    return;
  }
  const element = container.querySelector<HTMLElement>(blockSelector(anchor.chapter, spot.paragraph));
  if (!element) return;
  const rect = (spot.offset > 0 ? charRect(element, spot.offset) : null) ?? element.getBoundingClientRect();
  container.scrollTop = Math.max(0, container.scrollTop + rect.top - container.getBoundingClientRect().top - topInset - 24);
}

export function ScrollView({
  ref,
  parsed,
  numbers,
  start,
  bookId,
  end,
  getTopControlsHeight,
  onPlace,
  onReadForward,
  onOpenControls,
}: {
  ref?: React.Ref<ViewHandle>;
  parsed: Map<number, Parsed>;
  numbers: number[];
  /** Where to open. Read once, when the view mounts. */
  start: Anchor | null;
  bookId: string;
  end: React.ReactNode;
  getTopControlsHeight: () => number;
  onPlace: (anchor: Anchor, byUser: boolean) => void;
  onReadForward: () => void;
  onOpenControls: (byKeyboard?: boolean) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [initial] = useState(start);
  const first = numbers[0] ?? 1;
  const last = numbers[numbers.length - 1] ?? 1;
  const [range, setRange] = useState(() => {
    const target = initial && parsed.has(initial.chapter) ? initial.chapter : first;
    return { from: Math.max(first, target - 1), to: Math.min(last, target + 1) };
  });
  const restored = useRef(false);
  const userMoved = useRef(false);
  const readingScroll = useRef({ until: 0, top: 0, forward: 0 });
  const current = useRef<Anchor | null>(initial);
  const keep = useRef<{ chapter: string; paragraph: string; top: number } | null>(null);

  const topParagraph = useCallback((): HTMLElement | null => {
    const container = scroller.current;
    if (!container) return null;
    const viewTop = container.getBoundingClientRect().top;
    const items = container.querySelectorAll<HTMLElement>("[data-p]");
    // First paragraph more than half visible at the top.
    let low = 0;
    let high = items.length - 1;
    let found: HTMLElement | null = null;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const rect = items[mid].getBoundingClientRect();
      if (rect.top + rect.height / 2 >= viewTop) {
        found = items[mid];
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    return found;
  }, []);

  const anchorAtTop = useCallback((): Anchor | null => {
    const element = topParagraph();
    if (!element) return null;
    const chapter = parsed.get(Number(element.dataset.c));
    if (!chapter) return null;
    const me = device();
    return makeAnchor(chapter, Number(element.dataset.p), 0, { book: bookId, device: me.id, deviceLabel: me.label, mode: "scroll" });
  }, [bookId, parsed, topParagraph]);

  // After the first window renders and fonts are ready, scroll to the place.
  useLayoutEffect(() => {
    const container = scroller.current;
    if (restored.current || !container) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (cancelled || restored.current) return;
      restored.current = true;
      // Keyboard scrolling (space, arrows, Page Down) goes to the text.
      if (document.activeElement === document.body) container.focus({ preventScroll: true });
      scrollToAnchor(container, parsed, initial, getTopControlsHeight());
      readingScroll.current = { until: 0, top: container.scrollTop, forward: 0 };
      const place = initial && parsed.has(initial.chapter) ? initial : anchorAtTop();
      if (place) {
        current.current = place;
        onPlace(place, false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [parsed, initial, anchorAtTop, getTopControlsHeight, onPlace]);

  // Keep the paragraph at the top of the screen steady when chapters are
  // added above or removed from the window.
  useLayoutEffect(() => {
    const container = scroller.current;
    const held = keep.current;
    if (!container || !held) return;
    keep.current = null;
    const element = container.querySelector<HTMLElement>(`[data-c="${held.chapter}"][data-p="${held.paragraph}"]`);
    if (element) container.scrollTop += element.getBoundingClientRect().top - held.top;
    readingScroll.current.top = container.scrollTop;
  }, [range]);

  const growWindow = useCallback(() => {
    const container = scroller.current;
    if (!container || !restored.current) return;
    const nearTop = container.scrollTop < 1500;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 1500;
    let { from, to } = range;
    if (nearBottom && to < last) to += 1;
    if (nearTop && from > first) from -= 1;
    if (to - from + 1 > WINDOW_MAX) {
      // Drop the chapter farthest from the reader.
      if (nearBottom) from += 1;
      else to -= 1;
    }
    if (from === range.from && to === range.to) return;
    const element = topParagraph();
    if (element) {
      keep.current = { chapter: element.dataset.c!, paragraph: element.dataset.p!, top: element.getBoundingClientRect().top };
    }
    setRange({ from, to });
  }, [range, first, last, topParagraph]);

  // Scroll: track the place once the reader has moved, extend the window.
  useEffect(() => {
    const container = scroller.current;
    if (!container) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!restored.current) return;
        const reading = readingScroll.current;
        const top = container.scrollTop;
        if (performance.now() < reading.until && top > reading.top) {
          reading.forward += top - reading.top;
          if (reading.forward >= container.clientHeight) onReadForward();
        } else if (top < reading.top) reading.forward = 0;
        reading.top = top;
        // Until the reader moves, the place stays exactly where it was opened,
        // so switching modes back and forth never drifts.
        if (userMoved.current) {
          const anchor = anchorAtTop();
          if (anchor) {
            current.current = anchor;
            onPlace(anchor, true);
          }
        }
        growWindow();
      });
    };
    const moved = (event: Event) => {
      userMoved.current = true;
      if (event.type === "touchmove"
          || (event instanceof WheelEvent && event.deltaY > 0 && !event.ctrlKey)
          || (event instanceof KeyboardEvent && (event.key === "ArrowDown" || event.key === "PageDown" || (event.key === " " && !event.shiftKey)))) {
        readingScroll.current.until = performance.now() + 800;
      }
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    for (const name of ["wheel", "touchmove", "keydown", "pointerdown"]) container.addEventListener(name, moved, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      container.removeEventListener("scroll", onScroll);
      for (const name of ["wheel", "touchmove", "keydown", "pointerdown"]) container.removeEventListener(name, moved);
    };
  }, [anchorAtTop, growWindow, onPlace, onReadForward]);

  // Rotation or a window resize re-wraps the text: return to the same place.
  useEffect(() => {
    const container = scroller.current;
    if (!container) return;
    let width = container.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!restored.current || container.clientWidth === width) return;
        width = container.clientWidth;
        scrollToAnchor(container, parsed, current.current, getTopControlsHeight());
        readingScroll.current = { until: 0, top: container.scrollTop, forward: 0 };
      });
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [parsed, getTopControlsHeight]);

  // A place is showing when its line is on the screen.
  useImperativeHandle(
    ref,
    () => ({
      isShowing: (place: Anchor) => {
        const container = scroller.current;
        const chapter = parsed.get(place.chapter);
        if (!container || !chapter || !restored.current) return false;
        const spot = resolveAnchor(place, chapter);
        const element = container.querySelector<HTMLElement>(blockSelector(place.chapter, spot.paragraph));
        if (!element) return false;
        const rect = (spot.offset > 0 ? charRect(element, spot.offset) : null) ?? element.getClientRects()[0];
        const view = container.getBoundingClientRect();
        return Boolean(rect && rect.bottom > view.top && rect.top < view.bottom);
      },
    }),
    [parsed],
  );

  const openFromText = (event: React.MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button, a")) return;
    if (window.getSelection()?.toString()) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - left) / width;
    if (x >= 0.3 && x < 0.6) onOpenControls();
  };

  const visible = numbers.filter((n) => n >= range.from && n <= range.to);

  return (
    <div className="fl-reader-scroll" ref={scroller} tabIndex={-1} onClick={openFromText}>
      <button
        type="button"
        className="fl-text-button fl-scroll-controls"
        data-reader-controls-trigger
        onClick={(event) => onOpenControls(event.detail === 0)}
      >
        Show reading controls
      </button>
      <article className="fl-prose" lang="en">
        {visible.map((number) => (
          <ChapterSection key={`${number}-${parsed.get(number)!.sha256}`} chapter={parsed.get(number)!} />
        ))}
        {range.to === last ? end : null}
      </article>
    </div>
  );
}
