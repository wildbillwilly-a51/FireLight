"use client";

// The reader: loads a book's chapters from the device, shows them in scroll
// mode or page mode, and keeps the reader's place as a layout-independent
// anchor. A display change that moves line breaks re-opens the view at that
// anchor. Bookmarks, contents and another device's newer place live here too.

import { Bookmark as BookmarkIcon, BookOpen, ChevronLeft, Columns2, List, RectangleVertical, ScrollText } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { device } from "@/lib/client/device.ts";
import { chaptersOf, type StoredChapter } from "@/lib/client/idb.ts";
import {
  addBookmark,
  dismissOtherPlace,
  downloadBook,
  flushPlaces,
  locateBook,
  markSeen,
  setOpenBook,
  removeBookmark,
  removeDownload,
  saveReadingPlace,
  type Snapshot,
} from "@/lib/client/library-store.ts";
import {
  anchorAtFraction,
  bookProgress,
  placeAtProgress,
  resolveAnchor,
  translateAnchor,
  withBookPlace,
  type Anchor,
  type ReadingMode,
} from "@/lib/reader/anchor.ts";
import { bookmarksOf, excerpt, otherDevicePlace, type Bookmark } from "@/lib/reader/marks.ts";
import { END, minutesLeft, pageNumbers, type PageInfo } from "@/lib/reader/pages.ts";
import {
  fontOf,
  layoutKey,
  readerStyle,
  readingTheme,
  readSettings,
  SPREAD_QUERY,
  writeSettings,
  type ReaderSettings,
  type ReadingTheme,
} from "@/lib/reader/settings.ts";
import { onBeforeStop } from "@/lib/client/account.ts";
import { Prompt } from "./prompt.tsx";
import { RemoveBookPrompt } from "./remove-book.tsx";
import { parse } from "./reader/chapter.tsx";
import { DisplayMenu } from "./reader/display-menu.tsx";
import { NavigateSheet } from "./reader/navigate-sheet.tsx";
import { PageView, type ViewHandle } from "./reader/page-view.tsx";
import { PositionSlider } from "./reader/position-slider.tsx";
import { ScrollView } from "./reader/scroll-view.tsx";

/** Loads a reading font's faces before text is measured in it. */
function loadFont(family: string): Promise<void> {
  if (typeof document === "undefined" || !document.fonts?.load) return Promise.resolve();
  return Promise.all(["1em", "italic 1em", "bold 1em"].map((style) => document.fonts.load(`${style} ${family}`))).then(
    () => undefined,
    () => undefined,
  );
}

/** "about 2 hours ago", for the other-device prompt. */
function ago(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "about an hour ago" : `about ${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** Whether the screen is wide and landscape enough to offer two pages side by side. */
function useWideLandscape(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(SPREAD_QUERY);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => matchMedia(SPREAD_QUERY).matches,
    () => false,
  );
}

function samePlace(a: Anchor | null, b: Anchor): boolean {
  return Boolean(a && a.chapter === b.chapter && a.paragraph === b.paragraph && a.offset === b.offset && a.chapterSha256 === b.chapterSha256);
}

export function Reader({
  bookId,
  view,
  theme,
  onTheme,
  onBack,
  onOpen,
}: {
  bookId: string;
  view: Snapshot;
  theme: "light" | "dark";
  /** Sets the app's light or dark theme (the library's button sets the same one). */
  onTheme: (theme: "light" | "dark") => void;
  onBack: () => void;
  onOpen: (bookId: string) => void;
}) {
  const [chapters, setChapters] = useState<StoredChapter[] | null>(null);
  const [download, setDownload] = useState<"pending" | "done" | "failed">("pending");
  const [settings, setSettings] = useState<ReaderSettings>(readSettings);
  /** The place to re-open at after a mode or size change (undefined: the saved place). */
  const [resume, setResume] = useState<Anchor | null | undefined>(undefined);
  const [place, setPlace] = useState<Anchor | null>(null);
  const [page, setPage] = useState<PageInfo | null>(null);
  const [controls, setControls] = useState(false);
  const [sheet, setSheet] = useState<"display" | "contents" | "bookmarks" | null>(null);
  /** "Remove from library" waiting for the reader's yes. */
  const [removingBook, setRemovingBook] = useState(false);
  /** Bookmarks on the page (or screen) showing now. */
  const [marked, setMarked] = useState<string[]>([]);
  /** The reading font is loaded (text is only measured once it is). */
  const [fontReady, setFontReady] = useState(false);
  /** Counts jumps from the slider: each one re-opens the view at the new place. */
  const [jumps, setJumps] = useState(0);
  const current = useRef<Anchor | null>(null);
  const userMoved = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const viewHandle = useRef<ViewHandle>(null);

  const located = locateBook(view, bookId);
  const book = located?.book ?? null;
  /** A book file: places carry its revision and are translated from older editions. */
  // Taken from the chapters on the device when they say (another tab may have
  // installed a new edition while this one was open).
  const fileRev = book?.format === "blocks1" ? (chapters?.find((chapter) => chapter.rev)?.rev ?? book.revision ?? null) : null;
  const retained = Boolean(located?.retained);
  const localSignature = useMemo(() => {
    const local = view.local.get(bookId);
    return local ? [...local.entries()].map(([n, sha]) => `${n}:${sha.slice(0, 8)}`).join(",") : "";
  }, [view.local, bookId]);

  // Load this book's chapters from the device; reload when downloads change.
  useEffect(() => {
    let cancelled = false;
    void chaptersOf(bookId).then((rows) => {
      if (!cancelled) setChapters(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [bookId, localSignature]);

  // While a book file is open, a new edition of it waits (library-store setOpenBook).
  useEffect(() => {
    setOpenBook(bookId);
    return () => setOpenBook(null);
  }, [bookId]);

  // The page behind the reader takes the reading colour (globals.css), so a
  // strip iOS keeps below a Home Screen app matches the book, not the library.
  const pageTheme = readingTheme(settings, theme);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.readingTheme = pageTheme;
    return () => {
      delete root.dataset.readingTheme;
    };
  }, [pageTheme]);

  // Opening a book downloads it (a sample library book: its whole series) and clears its "new" badge.
  // Keyed on the book and its chapter count, not the book object: every sync
  // brings a new manifest object, and re-running this on each one started
  // another sync, over and over, while a book was open.
  const hasBook = Boolean(book);
  const chapterCount = book?.chapters.length ?? 0;
  useEffect(() => {
    if (!hasBook) return;
    void markSeen(bookId, chapterCount);
    // A book kept on this device after it left the library has nothing to download.
    if (retained) return;
    downloadBook(bookId).then(
      () => setDownload("done"),
      () => setDownload("failed"),
    );
  }, [bookId, hasBook, chapterCount, retained]);

  const parsed = useMemo(() => new Map((chapters ?? []).map((chapter) => [chapter.number, parse(chapter)])), [chapters]);
  const numbers = useMemo(() => [...parsed.keys()].sort((a, b) => a - b), [parsed]);
  const ordered = useMemo(() => numbers.map((number) => parsed.get(number)!), [numbers, parsed]);

  /* The React Compiler is not enabled; these memos are kept by hand (its lint
     cannot tell that the derived values are never mutated). */
  /* eslint-disable react-hooks/preserve-manual-memoization */
  /** A place from another edition of a book file, found in the copy on this device. */
  const translate = useCallback(
    (anchor: Anchor | null): Anchor | null => (anchor && fileRev && ordered.length ? translateAnchor(anchor, ordered, fileRev) : anchor),
    [fileRev, ordered],
  );
  /**
   * A place saved in a book file carries the revision and its share of the
   * book. Applied where places are saved (timers and handlers, after render).
   */
  const decorate = useRef((anchor: Anchor) => anchor);
  useEffect(() => {
    decorate.current = (anchor: Anchor) => (fileRev && ordered.length ? withBookPlace(anchor, ordered, fileRev) : anchor);
  }, [fileRev, ordered]);

  const stored = view.positions.get(bookId) ?? null;
  const saved = useMemo(() => translate(stored), [translate, stored]);
  // A book file with no place yet opens at its body matter, not its copyright page.
  const startChapter = book?.startChapter ?? 1;
  const firstPlace = useMemo(() => {
    const chapter = startChapter > 1 ? parsed.get(startChapter) : undefined;
    if (!chapter) return null;
    const me = device();
    return anchorAtFraction(chapter, 0, { book: bookId, device: me.id, deviceLabel: me.label, mode: settings.mode });
  }, [startChapter, parsed, bookId, settings.mode]);
  /* eslint-enable react-hooks/preserve-manual-memoization */
  // A place kept across a re-layout carries its revision, so a new edition installed meanwhile still finds it.
  const start = resume !== undefined ? translate(resume) : (saved ?? firstPlace);
  const offline = view.phase === "offline" || view.phase === "unreachable";
  const downloaded = retained ? "done" : download;
  // Open once the saved place's chapter is here (or it never will be).
  const canOpen = numbers.length > 0 && (!start || parsed.has(start.chapter) || downloaded !== "pending" || offline);

  const onPlace = useCallback((anchor: Anchor, byUser: boolean) => {
    current.current = anchor;
    setPlace((previous) => (samePlace(previous, anchor) ? previous : anchor));
    if (!byUser) return;
    userMoved.current = true;
    // Reading on (a page turn or a scroll) hides the controls, as in the mockup.
    setControls(false);
    clearTimeout(saveTimer.current);
    // Saved on every page turn, and when scrolling pauses.
    saveTimer.current = setTimeout(() => void saveReadingPlace(decorate.current(anchor)), anchor.mode === "pages" ? 250 : 700);
  }, []);

  const onPage = useCallback((info: PageInfo) => {
    setPage((previous) =>
      previous &&
      previous.chapter === info.chapter &&
      previous.page === info.page &&
      previous.pages === info.pages &&
      previous.across === info.across &&
      previous.singles === info.singles
        ? previous
        : info,
    );
  }, []);

  const onToggleControls = useCallback(() => {
    setControls((value) => !value);
  }, []);

  // Leaving or hiding the app saves the place immediately.
  useEffect(() => {
    const flush = () => {
      clearTimeout(saveTimer.current);
      const anchor = current.current;
      if (anchor && userMoved.current) void saveReadingPlace(decorate.current(anchor)).then(() => flushPlaces());
    };
    const onVisibility = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    // Another tab signing out: the place still waiting to be saved goes to the device first, so it is counted and uploaded.
    const offBeforeStop = onBeforeStop(async () => {
      clearTimeout(saveTimer.current);
      const anchor = current.current;
      if (anchor && userMoved.current) await saveReadingPlace(decorate.current(anchor));
    });
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      offBeforeStop();
      flush();
    };
  }, []);

  // The first layout waits for the reading font; later font changes load it first (change()).
  const family = fontOf(settings).family;
  useEffect(() => {
    let cancelled = false;
    void loadFont(family).then(() => {
      if (!cancelled) setFontReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [family]);

  const closeSheet = useCallback(() => setSheet(null), []);

  const marks = useMemo(
    () => bookmarksOf(view.bookmarks, bookId).map((mark) => ({ ...mark, anchor: translate(mark.anchor) ?? mark.anchor })),
    [view.bookmarks, bookId, translate],
  );

  // Which bookmarks are on the page showing: after each move, layout or bookmark change.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const handle = viewHandle.current;
      const showing = handle ? marks.filter((mark) => handle.isShowing(mark.anchor)).map((mark) => mark.id) : [];
      setMarked((previous) => (previous.join() === showing.join() ? previous : showing));
    });
    return () => cancelAnimationFrame(frame);
  }, [marks, place, page, jumps, settings]);

  /** Applies new settings. A change to how lines break re-opens the view at the current place. */
  const apply = (next: ReaderSettings) => {
    if (layoutKey(next) !== layoutKey(settings)) {
      setResume(current.current ? decorate.current(current.current) : start);
      if (next.mode !== settings.mode) setPage(null);
    }
    setSettings(next);
    writeSettings(next);
  };

  const change = (patch: Partial<ReaderSettings>) => {
    const next = { ...settings, ...patch };
    // Measure only once the new font is here, so pages are counted in it.
    if (next.font !== settings.font) void loadFont(fontOf(next).family).then(() => apply(next));
    else apply(next);
  };

  // No notice after switching: the reader's line is simply still there (owner, 2026-11-13).
  const switchMode = (mode: ReadingMode) => {
    if (mode === settings.mode) return;
    apply({ ...settings, mode });
    setControls(false);
  };

  // Light and Dark are the app's theme, so the library and the reader always agree;
  // Sepia and Black are the reader's own.
  const pickTheme = (picked: ReadingTheme) => {
    if (picked === "light" || picked === "dark") {
      onTheme(picked);
      if (settings.theme !== null) change({ theme: null });
    } else change({ theme: picked });
  };

  const openSheet = (which: "display" | "contents" | "bookmarks") => {
    // The display menu drops down from the top bar's "Aa", so the bar stays.
    if (which !== "display") setControls(false);
    setSheet(which);
  };

  /**
   * Opens the book at a place the reader chose (slider, contents, a bookmark,
   * another device). The slider's panel stays open, so the reader can adjust.
   */
  const jumpTo = (target: Anchor, keepControls = false) => {
    const me = device();
    const anchor: Anchor = decorate.current({ ...target, device: me.id, deviceLabel: me.label, mode: settings.mode, updatedAt: new Date().toISOString() });
    current.current = anchor;
    setPlace(anchor);
    setResume(anchor);
    setPage(null);
    setJumps((count) => count + 1);
    setSheet(null);
    if (!keepControls) setControls(false);
    // A jump is the reader's own move: save it straight away.
    userMoved.current = true;
    clearTimeout(saveTimer.current);
    void saveReadingPlace(anchor);
  };

  const jumpToChapter = (number: number) => {
    const chapter = parsed.get(number);
    if (!chapter) return;
    const me = device();
    jumpTo(anchorAtFraction(chapter, 0, { book: bookId, device: me.id, deviceLabel: me.label, mode: settings.mode }));
  };

  /** The ribbon button: removes the bookmarks on this page, or bookmarks it. */
  const toggleBookmark = () => {
    const showing = marks.filter((mark) => marked.includes(mark.id));
    if (showing.length) {
      for (const mark of showing) void removeBookmark(mark);
      setMarked([]);
      return;
    }
    const anchor = current.current ?? start;
    const chapter = anchor ? parsed.get(anchor.chapter) : undefined;
    if (!anchor || !chapter) return;
    const spot = resolveAnchor(anchor, chapter);
    const block = chapter.blocks.find((item) => item.index === spot.paragraph);
    const quote = block && block.kind === "paragraph" ? excerpt(block.text, spot.offset) : "";
    void addBookmark(decorate.current({ ...anchor, paragraph: spot.paragraph, offset: spot.offset }), quote).then((mark) => {
      setMarked((previous) => [...previous, mark.id]);
    });
  };

  const deleteBookmark = (mark: Bookmark) => {
    void removeBookmark(mark);
  };

  /** Opens the book at a share of it, chosen on the position slider. */
  const seek = (progress: number) => {
    if (!book || !numbers.length) return;
    const target = placeAtProgress(book.chapters, progress);
    if (!target) return;
    // A chapter not downloaded yet: the nearest one that is.
    let number = target.chapter;
    let fraction = target.fraction;
    if (!parsed.has(number)) {
      const nearest = numbers.reduce((best, n) => (Math.abs(n - number) < Math.abs(best - number) ? n : best), numbers[0]);
      fraction = nearest < number ? 1 : 0;
      number = nearest;
    }
    const me = device();
    jumpTo(anchorAtFraction(parsed.get(number)!, fraction, { book: bookId, device: me.id, deviceLabel: me.label, mode: settings.mode }), true);
  };

  const pages = settings.mode === "pages";
  const wide = useWideLandscape();
  const columns = pages && wide && settings.spread ? 2 : 1;
  const atEnd = pages && page?.chapter === END;
  const numbersShown = page ? pageNumbers(page) : null;
  const progress = book ? bookProgress(book.chapters, place) : 0;
  const percent = Math.round(progress * 100);
  const chapterTitle = place ? (parsed.get(place.chapter)?.title ?? `Chapter ${place.chapter}`) : "";
  const pageLabel = atEnd ? "End of book" : page && numbersShown ? `Chapter ${page.chapter} · ${numbersShown.shown} of ${numbersShown.total}` : "";
  const words = place ? (book?.chapters.find((chapter) => chapter.number === place.chapter)?.words ?? 0) : 0;
  const minutes = place && !atEnd ? minutesLeft(words, place.fraction) : 0;
  const missing = book && chapters !== null && chapters.length === 0;
  // Page view also shows the page in the chapter (owner, 2026-11-13). "Ch"
  // keeps it beside the footer's buttons on a phone.
  const footLabel = atEnd
    ? "End of book"
    : place && pages && page && numbersShown && page.chapter === place.chapter
      ? `Ch ${place.chapter} · ${numbersShown.shown}/${numbersShown.total} · ${percent}%`
      : place
        ? `Chapter ${place.chapter} · ${percent}%`
        : (book?.title ?? "");
  const readingNote =
    pages && page && numbersShown && place && page.chapter === place.chapter
      ? `${page.across > 1 && numbersShown.shown.includes("–") ? "pages" : "page"} ${numbersShown.shown} of ${numbersShown.total}`
      : place
        ? `${Math.round(place.fraction * 100)}%`
        : "";

  // Another device read further (or back): offer its place, Kindle-style.
  const thisDevice = useMemo(() => device(), []);
  const others = useMemo(
    () => view.others.map((anchor) => (anchor.book === bookId ? (translate(anchor) ?? anchor) : anchor)),
    [view.others, bookId, translate],
  );
  const offer = useMemo(
    () =>
      book
        ? otherDevicePlace({
            book: bookId,
            chapters: book.chapters,
            mine: saved,
            positions: others,
            thisDevice: thisDevice.id,
            dismissed: view.dismissed[bookId],
          })
        : null,
    [book, bookId, saved, others, view.dismissed, thisDevice],
  );
  const showOffer = Boolean(offer && book && canOpen && fontReady && !sheet && parsed.has(offer.anchor.chapter));
  const stayHere = useCallback(() => {
    if (offer) void dismissOtherPlace(bookId, offer.key);
  }, [bookId, offer]);

  // A tap on the footer (but not on its buttons or the open panel) shows or
  // hides the position panel, like a tap in the middle of the page.
  const onFooterClick = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest("[data-footer-action], .fl-position-panel")) return;
    onToggleControls();
  };

  const end =
    book && chapters?.length ? (
      <div className="fl-book-end">
        <div className="fl-chapter-label">END OF {book.title.toUpperCase()}</div>
        {book.chapters.length > chapters.length ? <p className="fl-muted-small">More chapters are downloading.</p> : null}
        {located?.next ? (
          <button type="button" className="fl-primary" onClick={() => onOpen(located.next!.id)}>
            Next in series: {located.next.title}
          </button>
        ) : null}
      </div>
    ) : null;

  let body: React.ReactNode;
  if (book && canOpen && fontReady) {
    // A new edition re-opens the view at the place found in it.
    const key = `${layoutKey(settings)}-${jumps}-${fileRev ?? ""}`;
    body = pages ? (
      <PageView
        key={key}
        ref={viewHandle}
        parsed={parsed}
        numbers={numbers}
        start={start}
        bookId={bookId}
        end={end}
        atEnd={atEnd}
        onPlace={onPlace}
        onPage={onPage}
        onToggleControls={onToggleControls}
        columns={columns}
      />
    ) : (
      <ScrollView key={key} ref={viewHandle} parsed={parsed} numbers={numbers} start={start} bookId={bookId} end={end} onPlace={onPlace} onToggleControls={onToggleControls} />
    );
  } else if (book && canOpen) {
    // Waiting a moment for the reading font.
    body = <div className="fl-reader-scroll" aria-busy="true" />;
  } else {
    body = (
      <div className="fl-reader-scroll">
        <article className="fl-prose">
          <p className="fl-reader-note">
            {!book
              ? "This book is not in your library."
              : retained && missing
                ? "This book was removed from the books folder and isn’t on this device."
              : missing && offline
                ? "This book isn’t on this device yet. Connect to the internet to download it."
                : downloaded === "failed"
                  ? "This book could not be downloaded. Try again shortly."
                  : "Downloading this book…"}
          </p>
        </article>
      </div>
    );
  }

  return (
    <div
      className={pages ? "fl-reader fl-reader-pages" : "fl-reader"}
      data-reading-theme={readingTheme(settings, theme)}
      data-contrast={settings.high ? "high" : undefined}
      data-mode={settings.mode}
      data-place={place ? `${place.chapter}:${place.paragraph}:${place.offset}` : undefined}
      data-page={pages && page ? `${page.chapter}:${page.page + 1}:${page.pages}` : undefined}
      style={readerStyle(settings) as React.CSSProperties}
    >
      {!pages ? <div className="fl-reader-progress" style={{ width: `${percent}%` }} aria-hidden /> : null}
      {marked.length ? (
        <svg className="fl-ribbon" width="22" height="34" viewBox="0 0 22 34" role="img" aria-label="This page is bookmarked">
          <path d="M0 0h22v34l-11-8-11 8z" />
        </svg>
      ) : null}
      {controls ? (
        <div className="fl-reader-top">
          <button type="button" className="fl-icon-button" aria-label="Back to library" onClick={onBack}>
            <ChevronLeft size={22} strokeWidth={1.75} aria-hidden />
          </button>
          <div className="fl-reader-top-text">
            <span className="fl-reader-top-title">{book?.title ?? "Book"}</span>
            <span className="fl-muted-small">{chapterTitle}</span>
          </div>
          <button type="button" className="fl-icon-button" aria-label="Contents and bookmarks" onClick={() => openSheet("contents")}>
            <List size={20} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className="fl-icon-button fl-aa" aria-label="Display settings" onClick={() => openSheet("display")}>
            Aa
          </button>
          <button
            type="button"
            className="fl-icon-button fl-bookmark-button"
            aria-label={marked.length ? "Remove bookmark" : "Bookmark this page"}
            aria-pressed={marked.length > 0}
            disabled={!place || atEnd}
            onClick={toggleBookmark}
          >
            <BookmarkIcon size={20} strokeWidth={1.75} fill={marked.length ? "currentColor" : "none"} aria-hidden />
          </button>
        </div>
      ) : null}

      {body}

      <footer className="fl-reader-bottom" onClick={onFooterClick}>
        {controls && book ? (
          <div className="fl-position-panel">
            <div className="fl-position-row">
              <span>{pages ? pageLabel : chapterTitle}</span>
              <span>{percent}% of book</span>
            </div>
            <PositionSlider value={progress} chapters={book.chapters} onSeek={seek} />
            <div className="fl-position-row">
              <span>{minutes ? `About ${minutes} min left in chapter` : ""}</span>
            </div>
          </div>
        ) : null}
        <div className="fl-reader-bottom-row">
          <button type="button" className="fl-text-button" data-footer-action onClick={onBack}>
            <ChevronLeft size={16} strokeWidth={1.75} aria-hidden /> Library
          </button>
          <button type="button" className="fl-text-button" data-footer-action onClick={() => switchMode(pages ? "scroll" : "pages")}>
            {pages ? <ScrollText size={16} strokeWidth={1.75} aria-hidden /> : <BookOpen size={16} strokeWidth={1.75} aria-hidden />}
            {pages ? "Switch to scroll" : "Switch to pages"}
          </button>
          {pages && wide ? (
            // Wide landscape screens only: one narrow page, or two side by side.
            <div className="fl-spread-toggle" role="group" aria-label="Pages on screen" data-footer-action>
              <button type="button" aria-pressed={!settings.spread} onClick={() => change({ spread: false })}>
                <RectangleVertical size={15} strokeWidth={1.75} aria-hidden /> One page
              </button>
              <button type="button" aria-pressed={settings.spread} onClick={() => change({ spread: true })}>
                <Columns2 size={15} strokeWidth={1.75} aria-hidden /> Two pages
              </button>
            </div>
          ) : null}
          <button type="button" className="fl-reader-bottom-place" aria-label="Reading position" aria-expanded={controls}>
            {footLabel}
          </button>
        </div>
      </footer>

      {sheet === "display" ? (
        <DisplayMenu settings={settings} theme={readingTheme(settings, theme)} onChange={change} onTheme={pickTheme} onClose={closeSheet} />
      ) : null}

      {(sheet === "contents" || sheet === "bookmarks") && book && located ? (
        <NavigateSheet
          book={book}
          seriesTitle={located.series.title}
          percent={percent}
          current={place?.chapter ?? null}
          readingNote={readingNote}
          available={new Set(numbers)}
          bookmarks={marks}
          next={located.next}
          initialTab={sheet}
          onChapter={jumpToChapter}
          onBookmark={(mark) => jumpTo(mark.anchor)}
          onRemoveBookmark={deleteBookmark}
          onNext={() => located.next && onOpen(located.next.id)}
          note={
            book.format === "blocks1"
              ? [
                  book.author,
                  retained ? "Removed from the books folder" : located.listed?.fileMissingSince ? "File removed from the books folder" : null,
                  located.listed?.editionChangedAt ? `New edition, ${new Date(located.listed.editionChangedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || null
              : null
          }
          onRemoveDownload={
            book.format === "blocks1" && view.installed[bookId]
              ? () => {
                  void removeDownload(bookId);
                  onBack();
                }
              : undefined
          }
          onRemoveFromLibrary={
            located.listed
              ? () => {
                  setSheet(null);
                  setRemovingBook(true);
                }
              : undefined
          }
          onClose={closeSheet}
        />
      ) : null}

      {removingBook && located?.listed ? (
        <RemoveBookPrompt books={[located.listed]} onDone={onBack} onCancel={() => setRemovingBook(false)} />
      ) : null}

      {showOffer && offer ? (
        <Prompt
          title={
            offer.direction === "further"
              ? `You read further on your ${offer.anchor.deviceLabel === thisDevice.label ? "other " : ""}${offer.anchor.deviceLabel}`
              : `Your ${offer.anchor.deviceLabel === thisDevice.label ? "other " : ""}${offer.anchor.deviceLabel} is at an earlier place`
          }
          icon={
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="2.5" y="4" width="12" height="16" rx="1.5" />
              <rect x="16" y="8" width="5.5" height="12" rx="1" />
              <path d="M7.5 17h2" />
            </svg>
          }
          primary={`Go to Chapter ${offer.anchor.chapter}`}
          secondary="Stay here"
          onPrimary={() => jumpTo(offer.anchor)}
          onSecondary={stayHere}
        >
          {`${
            offer.anchor.fraction < 0.02
              ? `The start of Chapter ${offer.anchor.chapter}`
              : `Chapter ${offer.anchor.chapter}, ${Math.round(offer.anchor.fraction * 100)}% through`
          }, ${ago(offer.anchor.updatedAt)}.`}
          {saved ? ` This ${thisDevice.label === "This device" ? "device" : thisDevice.label} is at Chapter ${saved.chapter}.` : ""}
        </Prompt>
      ) : null}
    </div>
  );
}
