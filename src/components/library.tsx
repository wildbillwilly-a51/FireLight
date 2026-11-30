"use client";

// Library screen, following docs/mockups/Main.dc.html. Each story (a sample library
// "generation") is one tile; tapping it opens the collection page with that
// story's books (main novel, prologue, sequel). A story with only one book
// shows that book directly.

import { ArrowDownUp, ChevronLeft, ChevronRight, CircleCheck, CloudOff, LibraryBig, LogOut, Moon, MoreVertical, Pencil, RefreshCw, Search, Sun, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { pageAccount } from "@/lib/client/account.ts";
import { SHARED_UPLOADS_ID } from "@/lib/books/destination.ts";
import { AddBooks } from "./add-books.tsx";
import {
  acceptMissingBooks,
  beginSignOut,
  bookComplete,
  cancelSignOut,
  changeBookWithdrawal,
  deletedFiles,
  downloadComplete,
  fetchCover,
  isRemoved,
  removeAllDownloads,
  finishSignOut,
  removeDownload,
  restoreDeletedFile,
  restoreToLibrary,
  retainedBooks,
  seriesComplete,
  syncNow,
  type DeletedFile,
  type Snapshot,
} from "@/lib/client/library-store.ts";
import type { ManifestBook, ManifestSeries } from "@/lib/library/queries.ts";
import { collectionBooks as allCollectionBooks, visibleCollections, type CollectionMember } from "@/lib/library/collections.ts";
import {
  formatSort,
  matchesSearch,
  newest,
  oldest,
  parseSort,
  sortInfo,
  sortShelf,
  SORTS,
  type SortChoice,
  type SortFields,
} from "@/lib/library/shelf-order.ts";
import { finishedOf, progressOf } from "@/lib/reader/anchor.ts";
import { FindBooks, type SuggestionSeed } from "./find-books.tsx";
import type { DiscoverLocation } from "@/lib/discover.ts";
import { OrganizeCollections } from "./organize-collections.tsx";
import { Prompt } from "./prompt.tsx";
import { RemoveBookPrompt } from "./remove-book.tsx";
import { readPref, writePref } from "@/lib/client/preferences.ts";
import { BOOK_LAYOUTS, BookLayoutToggle, type BookLayout } from "./book-layout-toggle.tsx";

export type Filter = "all" | "reading" | "finished";

/** What the library is showing. Kept by the app, so it survives opening a book and coming back. */
export type Browse = { query: string; filter: Filter; onDevice: boolean };
export const NO_BROWSE: Browse = { query: "", filter: "all", onDevice: false };

const CLOTHS = ["var(--cloth-1)", "var(--cloth-2)", "var(--cloth-3)", "var(--cloth-4)"];

export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type BookView = {
  book: ManifestBook;
  series: ManifestSeries;
  cloth: string;
  offlineCover: Blob | undefined;
  progress: number;
  finished: boolean;
  started: boolean;
  chapterLabel: string;
  newCount: number;
  offline: boolean;
  /** A book file: shows its author and size, and downloads on its own. */
  file: boolean;
  /** Book files: "Ada Quill · 1.2 MB", "On this device", "File removed" … */
  detail: string;
  destination: string | null;
  /** The reader removed it from their library (shown only in Edit mode). */
  removed: boolean;
};

/** "640 KB", "1.2 MB": what a book costs to download. */
export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function describe(view: Snapshot, series: ManifestSeries, book: ManifestBook): BookView {
  const place = view.positions.get(book.id) ?? null;
  const finished = finishedOf(book, place);
  const progress = finished ? 1 : progressOf(book, place);
  const file = series.downloadUnit === "book";
  const offline = file ? bookComplete(view, book.id) : seriesComplete(view, series.id);
  const listed = view.manifest?.series.some((item) => item.books.some((entry) => entry.id === book.id)) ?? false;
  const destination = series.source === "upload" && series.sourceId
    ? series.sourceId === SHARED_UPLOADS_ID ? "Shared library" : "Private"
    : null;
  const detail = file
    ? [
        book.author,
        destination,
        !listed ? "Removed from the books folder" : book.fileMissingSince ? "File removed" : null,
        offline ? "On this device" : formatSize(book.bytes),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const seen = view.seen[book.id] ?? book.chapters.length;
  const total = book.chapters.length;
  const installed = view.installed[book.id];
  return {
    book,
    series,
    // Books in a series differ, and each series starts on a different cloth.
    cloth: CLOTHS[(series.order + book.order) % CLOTHS.length],
    offlineCover: installed?.book.coverSha256 === book.coverSha256 ? installed?.cover : undefined,
    progress,
    finished,
    started: Boolean(place),
    chapterLabel: finished ? "Finished" : place ? `Ch ${place.chapter} of ${total}` : "Not started",
    newCount: Math.max(0, total - seen),
    offline,
    file,
    detail,
    destination,
    removed: isRemoved(view, book.id),
  };
}

/** One story with more than one book to show: a stacked tile. */
type CollectionView = {
  series: Pick<ManifestSeries, "id" | "title" | "order">;
  books: BookView[];
  cloths: [string, string, string];
  progress: number;
  status: string;
  newCount: number;
  offline: boolean;
  archived: boolean;
};

function describeCollection(series: CollectionView["series"], books: BookView[]): CollectionView {
  const chapters = books.reduce((sum, item) => sum + item.book.chapters.length, 0);
  const read = books.reduce((sum, item) => sum + item.progress * item.book.chapters.length, 0);
  const finished = books.filter((item) => item.finished).length;
  const status = books.some((item) => item.started && !item.finished)
    ? "Reading"
    : finished === books.length
      ? "Finished"
      : finished > 0
        ? `${finished} of ${books.length} finished`
        : "Not started";
  const first = series.order % CLOTHS.length;
  return {
    series,
    books,
    cloths: [CLOTHS[first], CLOTHS[(first + 1) % CLOTHS.length], CLOTHS[(first + 2) % CLOTHS.length]],
    progress: chapters ? read / chapters : 0,
    status,
    newCount: books.reduce((sum, item) => sum + item.newCount, 0),
    // Book files download one at a time: a collection is on the device only when all of it is.
    offline: books.every((item) => item.offline),
    archived: books.every((item) => item.book.archived),
  };
}

type ShelfItem = { kind: "book"; item: BookView } | { kind: "collection"; item: CollectionView };

function matches(filter: Filter, item: BookView): boolean {
  return filter === "all" || (filter === "finished" ? item.finished : item.started && !item.finished);
}

/** A book passes the status chips and, when asked, is on this device. */
function shown(browse: Browse, item: BookView): boolean {
  return matches(browse.filter, item) && (!browse.onDevice || item.offline);
}

/** Newest place for each book, from this device or another: what "Last read" sorts by. */
function lastReadTimes(view: Snapshot): Map<string, string> {
  const times = new Map<string, string>();
  for (const place of [...view.positions.values(), ...view.others]) {
    const known = times.get(place.book);
    if (!known || place.updatedAt > known) times.set(place.book, place.updatedAt);
  }
  return times;
}

function bookFields(item: BookView, order: number, read: Map<string, string>): SortFields {
  return {
    order,
    title: item.book.title,
    author: item.book.author,
    authorSort: item.book.authorSort ?? null,
    read: read.get(item.book.id) ?? null,
    added: item.book.addedAt ?? null,
    released: item.book.published ?? null,
  };
}

/** A collection sorts by its newest read and newest addition, its first release, and a shared author. */
function collectionFields(item: CollectionView, order: number, read: Map<string, string>): SortFields {
  const authors = new Set(item.books.map((entry) => entry.book.author).filter(Boolean));
  const shared = authors.size === 1 ? item.books.find((entry) => entry.book.author) : undefined;
  return {
    order,
    title: item.series.title,
    author: shared?.book.author ?? null,
    authorSort: shared?.book.authorSort ?? null,
    read: newest(item.books.map((entry) => read.get(entry.book.id) ?? null)),
    added: newest(item.books.map((entry) => entry.book.addedAt ?? null)),
    released: oldest(item.books.map((entry) => entry.book.published ?? null)),
  };
}

/** Library order: stories in the server's order, books in their story's order. */
const ORDER_STEP = 10_000;

export function Library({
  view,
  shellReady,
  theme,
  collectionId,
  groupId,
  browse,
  onBrowse,
  onToggleTheme,
  onOpen,
  onOpenCollection,
  onOpenGroup,
  onDiscover,
  onBookSearchSettings,
  onHardcoverSettings,
  onReaderSettings,
  onBackFromGroup,
  onBack,
}: {
  view: Snapshot;
  shellReady: boolean;
  theme: "light" | "dark";
  /** The story whose books are shown, or null for the whole library. */
  collectionId: string | null;
  groupId: string | null;
  browse: Browse;
  onBrowse: (next: Browse) => void;
  onToggleTheme: () => void;
  onOpen: (bookId: string) => void;
  onOpenCollection: (seriesId: string) => void;
  onOpenGroup: (id: string) => void;
  onDiscover?: (location: DiscoverLocation) => void;
  onBookSearchSettings?: () => void;
  onHardcoverSettings?: () => void;
  onReaderSettings?: () => void;
  onBackFromGroup: (parentId: string | null) => void;
  onBack: () => void;
}) {
  // The library only renders in the browser (after local storage loads), so
  // preferences can be read during the first render.
  const [layout, setLayout] = useState<BookLayout>(() => readPref("firelight.view", BOOK_LAYOUTS, "grid"));
  const [sort, setSort] = useState<SortChoice>(() => {
    try {
      return parseSort(localStorage.getItem("firelight.sort"));
    } catch {
      return parseSort(null);
    }
  });
  const [sortOpen, setSortOpen] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);
  const sortButton = useRef<HTMLButtonElement>(null);
  const sortMenu = useRef<HTMLDivElement>(null);
  const closeSort = () => {
    setSortOpen(false);
    sortButton.current?.focus();
  };
  /** Up and down arrows (and Home, End) move between the menu's items. */
  /**
   * Tab or Shift+Tab past a drop-down and its button closes it. A blur with no new focus is
   * ignored: Safari doesn't focus a tapped button, and taps outside are handled
   * by the pointerdown listeners below.
   */
  const leaves = (event: React.FocusEvent<HTMLDivElement>) =>
    event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget);
  const menuKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
      : event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  };
  const { filter, onDevice } = browse;
  const query = browse.query.trim();
  const [showArchived, setShowArchived] = useState(
    () => readPref("firelight.showArchived", ["yes", "no"] as const, "no") === "yes",
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [findingBooks, setFindingBooks] = useState<{ seed?: SuggestionSeed; opener?: HTMLButtonElement } | null>(null);
  const groupEditButton = useRef<HTMLButtonElement>(null);
  const [organizing, setOrganizing] = useState<string | null>(null);
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const closeMore = () => {
    setMenuOpen(false);
    moreButton.current?.focus();
  };
  /** Edit mode: each book offers Remove (or Bring back); removed books show, faded. */
  const [editing, setEditing] = useState(false);
  /** Books waiting for the reader's yes to "Remove from my library". */
  const [removingBooks, setRemovingBooks] = useState<ManifestBook[] | null>(null);
  const account = pageAccount();
  const [addFrom, setAddFrom] = useState<{ opener: HTMLElement | null; downloads?: boolean } | null>(null);
  const canAdd = account && !["offline", "unreachable", "signed-out", "disabled"].includes(view.phase);
  const admin = account?.role === "admin";
  const suggestBooks = admin && account?.bookSuggestions && !editing &&
    view.phase !== "offline" && view.phase !== "unreachable" && view.phase !== "signed-out"
    ? (seed: SuggestionSeed, opener: HTMLButtonElement) => setFindingBooks({ seed, opener })
    : undefined;
  /** Admins in Edit mode: deleted book files that can still be put back. */
  const [deleted, setDeleted] = useState<{ files: DeletedFile[]; error: string | null } | null>(null);
  const loadDeleted = useCallback(() => {
    deletedFiles()
      .then((files) => setDeleted({ files, error: null }))
      .catch(() => setDeleted({ files: [], error: "Deleted books can be listed when FireLight is reachable." }));
  }, []);
  useEffect(() => {
    if (editing && admin) loadDeleted();
  }, [editing, admin, loadDeleted]);
  const [putting, setPutting] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const restoreBook = async (id: string) => {
    setPutting(id);
    setRestoreError(null);
    try {
      await changeBookWithdrawal(id, false);
    } catch (error) {
      setRestoreError((error as Error).message);
    } finally {
      setPutting(null);
    }
  };
  const putBack = (file: DeletedFile) => {
    setPutting(file.id);
    restoreDeletedFile(file.id)
      .then(loadDeleted)
      .catch((error: unknown) => setDeleted((current) => ({ files: current?.files ?? [], error: (error as Error).message })))
      .finally(() => setPutting(null));
  };
  /** In Edit mode a book's tile removes it, or brings it back. */
  const editBook = (item: BookView) => {
    if (item.removed) void restoreToLibrary([item.book.id]);
    else setRemovingBooks([item.book]);
  };

  /** A removal waiting for the reader's yes: one series, or every download. */
  const [removing, setRemoving] = useState<ManifestSeries | "all" | null>(null);
  const cancelRemoving = useCallback(() => setRemoving(null), []);

  const confirmRemoving = () => {
    if (removing === "all") void removeAllDownloads();
    else if (removing) void removeDownload(removing.id);
    setRemoving(null);
  };

  /** Sign out: changes that could not upload are confirmed first; a failure is shown, never hidden. */
  const [signOut, setSignOut] = useState<{ unsaved: number } | { error: string } | null>(null);
  const finishSigningOut = useCallback(() => {
    setSignOut(null);
    finishSignOut().catch((error: unknown) => setSignOut({ error: (error as Error).message || "Signing out did not finish." }));
  }, []);
  const startSignOut = useCallback(async () => {
    const { unsaved } = await beginSignOut();
    if (unsaved > 0) setSignOut({ unsaved });
    else finishSigningOut();
  }, [finishSigningOut]);
  const staySignedIn = useCallback(() => {
    setSignOut(null);
    cancelSignOut();
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      moreButton.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);

  // Opening the sort menu moves focus to the current choice (keyboards and screen readers start there).
  useEffect(() => {
    if (sortOpen) sortMenu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [sortOpen]);

  useEffect(() => {
    if (!sortOpen) return;
    const close = (event: PointerEvent) => {
      if (!sortRef.current?.contains(event.target as Node)) setSortOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSortOpen(false);
      sortButton.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [sortOpen]);

  /** Every story's visible books, in library order; book files kept on this device after they left the library last. */
  const stories = useMemo(
    () =>
      [...(view.manifest?.series ?? []), ...retainedBooks(view)]
        .map((series) => ({
          series,
          books: series.books
            .filter((book) => (showArchived || !book.archived) && (editing || !isRemoved(view, book.id)))
            .map((book) => describe(view, series, book)),
        }))
        .filter((story) => story.books.length > 0),
    [view, showArchived, editing],
  );

  const read = useMemo(() => lastReadTimes(view), [view]);

  /** The shelf: stories (one book, or a collection), or while searching the matching books themselves. */
  const shelf = useMemo<ShelfItem[]>(() => {
    const browsing: Browse = { query, filter, onDevice };
    if (query) {
      const found = stories.flatMap((story, index) =>
        story.books
          .filter((item) => shown(browsing, item))
          .filter((item) => matchesSearch(query, [item.book.title, item.book.author, item.series.standalone ? null : item.series.title]))
          .map((item) => ({ item, order: index * ORDER_STEP + item.book.order })),
      );
      return sortShelf(found, (entry) => bookFields(entry.item, entry.order, read), sort).map(
        (entry): ShelfItem => ({ kind: "book", item: entry.item }),
      );
    }
    const items = stories
      // "Only on this device": a story shows just its downloaded books (one left is shown as that book).
      .map((story, index) => ({ story, members: onDevice ? story.books.filter((item) => item.offline) : story.books, order: index * ORDER_STEP }))
      .filter(({ members }) => members.some((item) => shown(browsing, item)))
      .map(({ story, members, order }): { entry: ShelfItem; fields: SortFields } => {
        if (members.length === 1) return { entry: { kind: "book", item: members[0] }, fields: bookFields(members[0], order, read) };
        const item = describeCollection(story.series, members);
        return { entry: { kind: "collection", item }, fields: collectionFields(item, order, read) };
      });
    return sortShelf(items, (item) => item.fields, sort).map((item) => item.entry);
  }, [stories, query, filter, onDevice, read, sort]);

  const collection = collectionId ? (stories.find((story) => story.series.id === collectionId) ?? null) : null;
  const hiddenArchived = collection && !showArchived ? collection.series.books.filter((book) => book.archived).length : 0;
  /** The collection page's books: with "only on this device", just the downloaded ones. */
  const collectionBooks = collection ? (onDevice ? collection.books.filter((item) => item.offline) : collection.books) : [];
  const notOnDevice = collection ? collection.books.length - collectionBooks.length : 0;

  const storedCollections = view.manifest?.collections;
  const groups = useMemo(() => {
    if (!groupId || !storedCollections?.length) return null;
    const bookViews = new Map(stories.flatMap(({ books }) => books
      .filter((item) => !item.removed && (!onDevice || item.offline)).map((item) => [item.book.id, item] as const)));
    const listed = visibleCollections(storedCollections, new Set(bookViews.keys()));
    const active = listed.find((item) => item.id === groupId);
    const children = listed.filter((item) => item.parentId === active?.id);
    const roots = listed.filter((item) => !item.parentId);
    const describeMembers = (members: CollectionMember[]) => members.map(({ bookId }) => bookViews.get(bookId)!);
    const cards = (active ? children : roots).map((item, order) => describeCollection(
      { id: item.id, title: item.name, order },
      describeMembers(allCollectionBooks(item, listed.filter((child) => child.parentId === item.id))),
    ));
    const books = active ? allCollectionBooks(active, children) : [];
    const expanded = active && expandedGroup === active.id;
    return {
      active, children, cards, total: books.length,
      books: (expanded ? books : active?.members ?? []).map(({ bookId, position }) => ({
        item: bookViews.get(bookId)!, position: expanded ? null : position,
      })),
    };
  }, [groupId, expandedGroup, stories, storedCollections, onDevice]);
  const namedGroup = groups?.active;
  const parentGroup = storedCollections?.find((item) => item.id === namedGroup?.parentId);
  const namedIndex = groupId === "collections";
  const groupBackLabel = namedIndex ? "Library" : parentGroup?.name ?? "Collections";
  const canEditGroups = admin && view.phase !== "offline" && view.phase !== "unreachable";

  const continueReading = useMemo(() => {
    const latest = [...view.positions.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    for (const place of latest) {
      for (const series of view.manifest?.series ?? []) {
        const book = series.books.find((item) => item.id === place.book);
        if (book && !book.archived && !isRemoved(view, book.id)) return { ...describe(view, series, book), place };
      }
    }
    return null;
  }, [view]);

  const chooseLayout = (next: BookLayout) => {
    setLayout(next);
    writePref("firelight.view", next);
  };

  const chooseSort = (next: SortChoice) => {
    setSort(next);
    writePref("firelight.sort", formatSort(next));
  };

  const toggleArchived = () => {
    setShowArchived((value) => {
      writePref("firelight.showArchived", value ? "no" : "yes");
      return !value;
    });
    setMenuOpen(false);
  };

  const sorting = sortInfo(sort.key);
  const sortLabel = sort.key === "library" ? sorting.label : `${sorting.label}, ${sort.direction === "asc" ? sorting.asc : sorting.desc}`;

  // Light/dark and More: in the top row of a collection page, and beside the
  // status chips on the library page (the search field needs the top row).
  const themeAndMenu = (
    <>
      <button type="button" className="fl-icon-button" aria-label={theme === "dark" ? "Switch to light" : "Switch to dark"} onClick={onToggleTheme}>
        {theme === "dark" ? <Sun size={20} strokeWidth={1.75} aria-hidden /> : <Moon size={20} strokeWidth={1.75} aria-hidden />}
      </button>
      <div className="fl-menu-anchor" ref={menuRef} onBlur={(event) => leaves(event) && setMenuOpen(false)}>
        <button
          ref={moreButton}
          type="button"
          className="fl-icon-button fl-narrow"
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <MoreVertical size={20} strokeWidth={1.75} aria-hidden />
        </button>
        {menuOpen ? (
          <div className="fl-menu" role="menu" onKeyDown={menuKeys}>
            <button type="button" role="menuitemcheckbox" aria-checked={showArchived} onClick={toggleArchived}>
              <span className="fl-check" aria-hidden>{showArchived ? "✓" : ""}</span>
              Show archived books
            </button>
            {canAdd ? <button type="button" role="menuitem" onClick={() => {
              setMenuOpen(false);
              setAddFrom({ opener: moreButton.current });
            }}><Upload size={16} aria-hidden /> Add books</button> : null}
            {!groupId ? <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={editing}
              onClick={() => {
                setMenuOpen(false);
                setEditing((value) => !value);
              }}
            >
              <Pencil size={16} strokeWidth={1.75} aria-hidden /> Edit library
            </button> : null}
            {!namedIndex ? (
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onOpenGroup("collections"); }}>
                <LibraryBig size={16} strokeWidth={1.75} aria-hidden /> Collections
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                void syncNow();
              }}
            >
              <RefreshCw size={16} strokeWidth={1.75} aria-hidden /> Sync now
            </button>
            {admin && account?.findBooks && view.phase !== "offline" ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setFindingBooks({});
                }}
              >
                <Search size={16} strokeWidth={1.75} aria-hidden /> Find books
              </button>
            ) : null}
            {canAdd && account.canImportDownloads ? (
              <button type="button" role="menuitem" onClick={() => {
                setMenuOpen(false);
                setAddFrom({ opener: moreButton.current, downloads: true });
              }}>
                <Upload size={16} strokeWidth={1.75} aria-hidden /> Import downloads
              </button>
            ) : null}
            {onBookSearchSettings ? (
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onBookSearchSettings(); }}>
                <Search size={16} strokeWidth={1.75} aria-hidden /> Book search connections
              </button>
            ) : null}
            {onHardcoverSettings ? (
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onHardcoverSettings(); }}>
                <LibraryBig size={16} strokeWidth={1.75} aria-hidden /> Hardcover connection
              </button>
            ) : null}
            {onReaderSettings ? (
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onReaderSettings(); }}>
                <LibraryBig size={16} strokeWidth={1.75} aria-hidden /> {admin ? "Reader settings" : "Account settings"}
              </button>
            ) : null}
            {view.downloads.length ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setRemoving("all");
                }}
              >
                <Trash2 size={16} strokeWidth={1.75} aria-hidden /> Remove all downloads
              </button>
            ) : null}
            {pageAccount() ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void startSignOut();
                }}
              >
                <LogOut size={16} strokeWidth={1.75} aria-hidden /> Sign out
              </button>
            ) : null}
            <div className="fl-menu-rule" role="separator" />
            <button type="button" role="menuitem" className="fl-menu-done" onClick={closeMore}>Done</button>
          </div>
        ) : null}
      </div>
    </>
  );

  return (
    <div className="fl-app">
      {addFrom ? <AddBooks shared={Boolean(account?.canAddShared)} fromDownloads={addFrom.downloads} onClose={() => setAddFrom(null)}
        returnTo={() => addFrom.opener?.isConnected ? addFrom.opener : moreButton.current} /> : null}
      {findingBooks ? (
        <FindBooks seed={findingBooks.seed} discover={account?.bookSuggestions === true} shared={Boolean(account?.canAddShared)} onClose={() => setFindingBooks(null)}
          onBrowse={onDiscover ? (feed) => { setFindingBooks(null); onDiscover({ view: { tab: "feed", feed } }); } : undefined}
          returnTo={() => findingBooks.opener?.isConnected ? findingBooks.opener : moreButton.current} />
      ) : null}
      <header className="fl-top">
        <div className="fl-top-row">
          {groupId ? (
            <>
              <button type="button" className="fl-text-button fl-back fl-group-back" aria-label={`Back to ${groupBackLabel}`} onClick={() => onBackFromGroup(namedIndex ? null : parentGroup?.id ?? "collections")}>
                <ChevronLeft size={22} strokeWidth={1.75} aria-hidden /> <span>{groupBackLabel}</span>
              </button>
              <span className="fl-grow" />
            </>
          ) : collection ? (
            <>
              <button type="button" className="fl-text-button fl-back" aria-label="Back to library" onClick={onBack}>
                <ChevronLeft size={22} strokeWidth={1.75} aria-hidden /> Library
              </button>
              <span className="fl-grow" />
            </>
          ) : (
            <>
              <h1>Library</h1>
              <SearchField value={browse.query} onChange={(next) => onBrowse({ ...browse, query: next })} />
              <span className="fl-grow" />
              <div className="fl-menu-anchor" ref={sortRef} onBlur={(event) => leaves(event) && setSortOpen(false)}>
                <button
                  ref={sortButton}
                  type="button"
                  className="fl-icon-button fl-sort-button"
                  aria-label={`Sort: ${sortLabel}${onDevice ? ". Showing only books on this device" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={sortOpen}
                  onClick={() => setSortOpen((open) => !open)}
                >
                  <ArrowDownUp size={20} strokeWidth={1.75} aria-hidden />
                  {sort.key !== "library" || onDevice ? <span className="fl-dot" aria-hidden /> : null}
                </button>
                {sortOpen ? (
                  <div className="fl-menu fl-sort-menu" role="menu" aria-label="Sort and show" ref={sortMenu} onKeyDown={menuKeys}>
                    <div className="fl-menu-heading" aria-hidden>
                      Sort by
                    </div>
                    {SORTS.map((info) => (
                      <button
                        key={info.key}
                        type="button"
                        role="menuitemradio"
                        aria-checked={sort.key === info.key}
                        onClick={() => sort.key !== info.key && chooseSort({ key: info.key, direction: info.first })}
                      >
                        <span className="fl-check" aria-hidden>{sort.key === info.key ? "✓" : ""}</span>
                        {info.label}
                      </button>
                    ))}
                    {sort.key !== "library" ? (
                      <>
                        <div className="fl-menu-rule" role="separator" />
                        {([sorting.first, sorting.first === "asc" ? "desc" : "asc"] as const).map((direction) => (
                          <button
                            key={direction}
                            type="button"
                            role="menuitemradio"
                            aria-checked={sort.direction === direction}
                            onClick={() => chooseSort({ key: sort.key, direction })}
                          >
                            <span className="fl-check" aria-hidden>{sort.direction === direction ? "✓" : ""}</span>
                            {direction === "asc" ? sorting.asc : sorting.desc}
                          </button>
                        ))}
                      </>
                    ) : null}
                    <div className="fl-menu-rule" role="separator" />
                    <button type="button" role="menuitemcheckbox" aria-checked={onDevice} onClick={() => onBrowse({ ...browse, onDevice: !onDevice })}>
                      <span className="fl-check" aria-hidden>{onDevice ? "✓" : ""}</span>
                      Only books on this device
                    </button>
                    <div className="fl-menu-rule" role="separator" />
                    <button type="button" role="menuitem" className="fl-menu-done" onClick={closeSort}>
                      Done
                    </button>
                  </div>
                ) : null}
              </div>
            </>
          )}
          <BookLayoutToggle layout={layout} onChange={chooseLayout} />
          {collection || groupId ? themeAndMenu : null}
        </div>
        {groupId ? (
          <div className="fl-filter-row">
            <h1 className="fl-collection-title">{namedGroup?.name ?? "Collections"}</h1>
          </div>
        ) : collection ? (
          // The story's name gets its own line: sample library names are long.
          <div className="fl-filter-row">
            <h1 className="fl-collection-title">{collection.series.title}</h1>
          </div>
        ) : null}
        {groupId ? (
          <div className="fl-filter-row">
            {namedGroup ? <span className="fl-muted-small">{groups?.total} {groups?.total === 1 ? "book" : "books"}</span> : null}
            {onDevice ? (
              <button type="button" className="fl-text-button" onClick={() => onBrowse({ ...browse, onDevice: false })}>Show online books</button>
            ) : null}
            <span className="fl-grow" />
            {canEditGroups && (namedIndex || namedGroup) ? (
              <button ref={groupEditButton} type="button" className="fl-text-button" onClick={() => setOrganizing(namedGroup?.id ?? "list")}>
                {namedGroup ? "Edit collection" : "Manage collections"}
              </button>
            ) : null}
          </div>
        ) : collection ? (
          <div className="fl-filter-row">
            <span className="fl-muted-small">
              {collectionBooks.length} {collectionBooks.length === 1 ? "book" : "books"}
              {notOnDevice > 0 ? " on this device" : ""}
            </span>
            <span className="fl-grow" />
            {editing && collection.books.some((item) => !item.removed) ? (
              <button
                type="button"
                className="fl-text-button"
                onClick={() => setRemovingBooks(collection.books.filter((item) => !item.removed).map((item) => item.book))}
              >
                Remove all from library
              </button>
            ) : null}
            {view.downloads.includes(collection.series.id) || collection.series.books.some((book) => view.installed[book.id]) ? (
              <button type="button" className="fl-text-button fl-series-remove" onClick={() => setRemoving(collection.series)}>
                Remove download
              </button>
            ) : null}
          </div>
        ) : (
          <div className="fl-filter-row fl-library-status-filters">
            {(["all", "reading", "finished"] as const).map((value) => (
              <button key={value} type="button" className="fl-chip" aria-pressed={filter === value} onClick={() => onBrowse({ ...browse, filter: value })}>
                {value === "all" ? "All" : value === "reading" ? "Reading" : "Finished"}
              </button>
            ))}
            <span className="fl-grow" />
            {onDiscover ? <button type="button" className="fl-text-button fl-library-discover"
              onClick={() => onDiscover({ view: { tab: "home" } })}>Discover</button> : null}
            {themeAndMenu}
          </div>
        )}
      </header>

      <main className="fl-scroll" key={groupId ?? "library"}>
        {editing && !groupId ? (
          <div className="fl-results fl-editing" role="status">
            <span className="fl-muted-small">Editing library · tap a book to remove it, or a faded one to bring it back</span>
            <span className="fl-grow" />
            {canEditGroups ? <button ref={groupEditButton} type="button" className="fl-text-button" onClick={() => setOrganizing("review")}>Suggested collections</button> : null}
            <button type="button" className="fl-text-button" onClick={() => setEditing(false)}>
              Done
            </button>
          </div>
        ) : null}
        {view.manifest && canAdd && !groupId && !collectionId && !view.manifest.series.length && !retainedBooks(view).length ? (
          <div className="fl-hardcover-settings">
            <p className="fl-muted-small">Add a book to start reading.</p>
            <button className="fl-primary" type="button" onClick={(event) => setAddFrom({ opener: event.currentTarget })}>Add books</button>
          </div>
        ) : null}
        {!view.ready ? null : !view.manifest || (!view.manifest.series.length && view.manifest.sources?.length === 0 && !retainedBooks(view).length) ? (
          <EmptyState view={view} />
        ) : groupId ? (
          <>
            {namedGroup && Boolean(groups?.children.length) ? (
              <div className="fl-results fl-group-options">
                <button type="button" className="fl-chip" aria-pressed={expandedGroup !== namedGroup.id} onClick={() => setExpandedGroup(null)}>Subcollections</button>
                <button type="button" className="fl-chip" aria-pressed={expandedGroup === namedGroup.id} onClick={() => setExpandedGroup(namedGroup.id)}>All books</button>
              </div>
            ) : null}
            {(namedIndex || namedGroup) && (!namedGroup || expandedGroup !== namedGroup.id) && Boolean(groups?.cards.length) ? (
              <section aria-label={namedGroup ? "Subcollections" : "Your collections"} className={layout === "grid" ? "fl-grid" : "fl-list"}>
                {groups?.cards.map((item) => layout === "grid"
                  ? <GridCollection key={item.series.id} item={item} onOpen={onOpenGroup} />
                  : <ListCollection key={item.series.id} item={item} onOpen={onOpenGroup} />)}
              </section>
            ) : null}
            {Boolean(groups?.books.length) ? (
              <section aria-label="Books in this collection" className={`${layout === "grid" ? "fl-grid" : "fl-list"} fl-group-books`}>
                {groups?.books.map(({ item, position }) => (
                  <BookTile key={item.book.id} layout={layout} item={item} position={position} onOpen={onOpen} onSuggest={suggestBooks} />
                ))}
              </section>
            ) : null}
            {namedIndex && !groups?.cards.length ? <p className="fl-muted-small">No collections to show yet.</p> : null}
            {!namedIndex && !namedGroup ? <p className="fl-muted-small">This collection has no available books.</p> : null}
          </>
        ) : collection ? (
          <>
            {notOnDevice > 0 ? (
              <div className="fl-results">
                <span className="fl-muted-small">
                  {notOnDevice} more {notOnDevice === 1 ? "book isn’t" : "books aren’t"} on this device
                </span>
                <span className="fl-grow" />
                <button type="button" className="fl-text-button" onClick={() => onBrowse({ ...browse, onDevice: false })}>
                  Show all books
                </button>
              </div>
            ) : null}
            {layout === "grid" ? (
              <div className="fl-grid">
                {collectionBooks.map((item) => (
                  <BookTile key={item.book.id} layout="grid" item={item} onOpen={onOpen} onSuggest={suggestBooks} onEdit={editing ? editBook : undefined} />
                ))}
              </div>
            ) : (
              <div className="fl-list">
                {collectionBooks.map((item) => (
                  <BookTile key={item.book.id} layout="list" item={item} onOpen={onOpen} onSuggest={suggestBooks} onEdit={editing ? editBook : undefined} />
                ))}
              </div>
            )}
            {hiddenArchived > 0 ? (
              <p className="fl-muted-small">
                {hiddenArchived} archived {hiddenArchived === 1 ? "book" : "books"} hidden. “Show archived books” in the menu shows{" "}
                {hiddenArchived === 1 ? "it" : "them"}.
              </p>
            ) : null}
          </>
        ) : (
          <>
            {continueReading && filter !== "finished" && !query && !onDevice ? (
              <section className="fl-continue" aria-label="Continue reading">
                <div className="fl-mini-cover" style={{ background: continueReading.cloth }}>
                  <BookArtwork item={continueReading} />
                </div>
                <div className="fl-continue-text">
                  <div className="fl-eyebrow">Continue reading</div>
                  <div className="fl-continue-title">{continueReading.book.title}</div>
                  <div className="fl-muted-small">
                    {/* The story's name tells generations apart; a one-book story would just repeat the title. */}
                    {continueReading.series.title !== continueReading.book.title ? `${continueReading.series.title} · ` : ""}
                    Chapter {continueReading.place.chapter} ·{" "}
                    {Math.round(continueReading.progress * 100)}%
                  </div>
                  <Progress value={continueReading.progress} />
                </div>
                <button type="button" className="fl-primary" onClick={() => onOpen(continueReading.book.id)}>
                  Resume
                </button>
              </section>
            ) : null}

            {query || onDevice ? (
              <div className="fl-results">
                <span className="fl-muted-small">
                  {query
                    ? shelf.length === 0
                      ? `No books match “${query}”${onDevice ? " on this device" : ""}.`
                      : `${shelf.length} ${shelf.length === 1 ? "book matches" : "books match"} “${query}”${onDevice ? " on this device" : ""}`
                    : shelf.length === 0
                      ? "No books on this device yet. Opening a book downloads it."
                      : "Showing books on this device"}
                </span>
                <span className="fl-grow" />
                {onDevice ? (
                  <button type="button" className="fl-text-button" onClick={() => onBrowse({ ...browse, onDevice: false })}>
                    Show all books
                  </button>
                ) : null}
                {query ? (
                  <button type="button" className="fl-text-button" onClick={() => onBrowse({ ...browse, query: "" })}>
                    Clear search
                  </button>
                ) : null}
              </div>
            ) : null}
            {shelf.length === 0 ? (
              query || onDevice ? null : (
                <p className="fl-muted-small">
                  {filter === "all"
                    ? Object.values(view.shelf).some((entry) => entry.removedAt)
                      ? "No books in your library. “Edit library” in the menu brings removed books back."
                      : "No books yet."
                    : "No books here yet."}
                </p>
              )
            ) : (
              <section aria-label="Your books" className={layout === "grid" ? "fl-grid fl-shelf" : "fl-list fl-shelf"}>
                {shelf.map((entry) =>
                  entry.kind === "book" ? (
                    <BookTile key={entry.item.book.id} layout={layout} item={entry.item} onOpen={onOpen}
                      onSuggest={suggestBooks} onEdit={editing ? editBook : undefined} />
                  ) : layout === "grid" ? (
                    <GridCollection key={entry.item.series.id} item={entry.item} onOpen={onOpenCollection} />
                  ) : (
                    <ListCollection key={entry.item.series.id} item={entry.item} onOpen={onOpenCollection} />
                  ),
                )}
              </section>
            )}

            {editing && admin && deleted && (deleted.files.length || deleted.error) ? (
              <section className="fl-uploads fl-deleted-files" aria-label="Deleted book files">
                <div className="fl-uploads-title">Deleted book files</div>
                {deleted.error ? <div className="fl-muted-small">{deleted.error}</div> : null}
                {deleted.files.map((file) => (
                  <div key={file.id} className="fl-deleted-file">
                    <div className="fl-deleted-text">
                      <span>{file.title}</span>
                      <span className="fl-muted-small">
                        {file.author ? `${file.author} · ` : ""}deleted for good on{" "}
                        {new Date(file.purgeAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                      </span>
                    </div>
                    <button type="button" className="fl-text-button" disabled={putting !== null} onClick={() => putBack(file)}>
                      {putting === file.id ? "Putting back…" : "Put back"}
                    </button>
                  </div>
                ))}
              </section>
            ) : null}
            {editing && Boolean(view.manifest.restorable?.length) ? (
              <section className="fl-uploads fl-deleted-files" aria-label="Withdrawn books">
                <div className="fl-uploads-title">Withdrawn books</div>
                {restoreError ? <div className="fl-muted-small" role="alert">{restoreError}</div> : null}
                {view.manifest.restorable?.map((book) => (
                  <div key={book.id} className="fl-deleted-file">
                    <div className="fl-deleted-text">
                      <span>{book.title}</span>
                      {book.author ? <span className="fl-muted-small">{book.author}</span> : null}
                    </div>
                    <button type="button" className="fl-text-button" disabled={putting !== null} onClick={() => void restoreBook(book.id)}>
                      {putting === book.id ? "Restoring…" : "Restore"}
                    </button>
                  </div>
                ))}
              </section>
            ) : null}
            {/* Notes about the books folder are not results: hidden while searching or narrowing. */}
            {(query || onDevice ? [] : (view.manifest.sources ?? []))
              .filter((source) => source.kind === "bookfiles" && source.notices?.length)
              .map((source) => (
                <section key={source.id} className="fl-uploads fl-books-notices" aria-label="Books folder">
                  <div className="fl-uploads-title">Books folder</div>
                  {source.notices!.map((notice) => (
                    <div key={notice} className="fl-muted-small">
                      {notice}
                    </div>
                  ))}
                </section>
              ))}
          </>
        )}
      </main>

      <StatusBar view={view} shellReady={shellReady} />

      {organizing ? (
        <OrganizeCollections
          books={view.manifest?.series.filter((item) => item.source !== "upload" || item.sourceId === SHARED_UPLOADS_ID)
            .flatMap((item) => item.books) ?? []}
          initial={organizing}
          onClose={() => setOrganizing(null)}
          returnTo={() => groupEditButton.current ?? moreButton.current}
        />
      ) : null}

      {signOut && "unsaved" in signOut ? (
        <Prompt
          alert
          title={`${signOut.unsaved === 1 ? "1 change has" : `${signOut.unsaved} changes have`} not been saved to FireLight`}
          primary="Sign out anyway"
          secondary="Stay signed in"
          onPrimary={finishSigningOut}
          onSecondary={staySignedIn}
          returnTo={() => moreButton.current}
        >
          They are on this device only, and signing out removes them. Stay signed in to keep them; they upload when FireLight is reachable.
        </Prompt>
      ) : null}
      {signOut && "error" in signOut ? (
        <Prompt
          alert
          title="Signing out did not finish"
          primary="Try again"
          secondary="Reload"
          onPrimary={finishSigningOut}
          onSecondary={() => location.reload()}
          returnTo={() => moreButton.current}
        >
          {signOut.error}
        </Prompt>
      ) : null}

      {removingBooks ? (
        <RemoveBookPrompt
          books={removingBooks}
          onDone={() => {
            setRemovingBooks(null);
            if (admin) loadDeleted();
          }}
          onCancel={() => setRemovingBooks(null)}
          returnTo={() => moreButton.current}
        />
      ) : null}
      {removing ? (
        <Prompt
          alert
          title={removing === "all" ? "Remove all downloaded books from this device?" : `Remove “${removing.title}” from this device?`}
          primary="Remove"
          secondary="Cancel"
          onPrimary={confirmRemoving}
          onSecondary={cancelRemoving}
          returnTo={() => moreButton.current}
        >
          {removing === "all" ? "The books stay" : "Its books stay"} in your library, with your places and bookmarks. They can’t be read
          offline until you open one again, which downloads {removing === "all" ? "its series" : "them"} again.
        </Prompt>
      ) : null}
    </div>
  );
}

/** The small search box beside "Library": title, author or series. */
function SearchField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <div className="fl-search">
      <Search className="fl-search-icon" size={16} strokeWidth={1.75} aria-hidden />
      <input
        type="search"
        value={value}
        placeholder="Search"
        aria-label="Search library"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Return puts the phone's keyboard away; the results are already showing.
          if (event.key === "Enter") event.currentTarget.blur();
          else if (event.key === "Escape" && value) {
            event.preventDefault();
            onChange("");
          }
        }}
      />
      {value ? (
        <button type="button" className="fl-search-clear" aria-label="Clear search" onClick={() => onChange("")}>
          <X size={16} strokeWidth={1.75} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

function Progress({ value }: { value: number }) {
  return (
    <div className="fl-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <div style={{ width: `${Math.round(value * 100)}%` }} />
    </div>
  );
}

function OfflineMark({ offline, size }: { offline: boolean; size: number }) {
  if (!offline) return null;
  return <CircleCheck size={size} strokeWidth={2} role="img" aria-label="Available offline" />;
}

function stackStyle(item: CollectionView): CSSProperties {
  return { background: item.cloths[0], "--stack-1": item.cloths[1], "--stack-2": item.cloths[2] } as CSSProperties;
}

/** What a book tile says and does: open it, or in Edit mode remove it or bring it back. */
function tileAction(item: BookView, onOpen: (id: string) => void, onEdit?: (item: BookView) => void) {
  if (!onEdit) return { onClick: () => onOpen(item.book.id), label: [item.book.title, item.chapterLabel, item.destination].filter(Boolean).join(", ") };
  return {
    onClick: () => onEdit(item),
    label: item.removed ? `Bring back ${item.book.title}` : `Remove ${item.book.title} from library`,
  };
}

function EditMark({ item, editing }: { item: BookView; editing: boolean }) {
  if (!editing) return null;
  return <span className={item.removed ? "fl-edit-mark fl-edit-back" : "fl-edit-mark"}>{item.removed ? "Bring back" : "Remove"}</span>;
}

function BookArtwork({ item }: { item: BookView }) {
  const { book: { id, coverSha256: hash }, cloth, offlineCover } = item;
  const frame = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<{ hash: string; url: string }>();

  useEffect(() => {
    if (!hash || !frame.current) return;
    let active = true;
    let visible = false;
    let url: string | undefined;
    const load = async () => {
      const jpeg = offlineCover ?? await fetchCover(id, hash);
      if (active && !url && jpeg) {
        url = URL.createObjectURL(jpeg);
        setImage({ hash, url });
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      visible = true;
      void load();
    }, { rootMargin: "160px" });
    observer.observe(frame.current);
    const reconnect = () => { if (visible && !url) void load(); };
    window.addEventListener("online", reconnect);
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener("online", reconnect);
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, hash, offlineCover]);

  if (!hash) return null;
  return (
    <span ref={frame} className="fl-cover-art" aria-hidden="true">
      {image?.hash === hash ? (
        // The reader's authenticated thumbnail is already optimized and may come from IndexedDB.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={image.url} src={image.url} alt="" style={{ background: cloth }} onError={(event) => { event.currentTarget.hidden = true; }} />
      ) : null}
    </span>
  );
}

type BookTileProps = {
  item: BookView;
  position?: number | null;
  onOpen: (id: string) => void;
  onEdit?: (item: BookView) => void;
};

function BookTile({ layout, onSuggest, ...tile }: BookTileProps & {
  layout: BookLayout;
  onSuggest?: (seed: SuggestionSeed, opener: HTMLButtonElement) => void;
}) {
  const { item } = tile;
  const book = layout === "grid" ? <GridBook {...tile} /> : <ListBook {...tile} />;
  if (!onSuggest || !item.file || item.removed || item.book.archived || item.book.fileMissingSince || !item.book.author) return book;
  return (
    <div className={layout === "grid" ? "fl-grid-book-suggestions" : "fl-list-book-suggestions"}>
      {book}
      <button type="button" className="fl-icon-button fl-book-suggest" aria-haspopup="dialog"
        aria-label={`More like ${item.book.title}`} title="More like this"
        onClick={(event) => onSuggest(item.book, event.currentTarget)}>
        <Search size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  );
}

function GridBook({ item, position, onOpen, onEdit }: BookTileProps) {
  const action = tileAction(item, onOpen, onEdit);
  return (
    <button
      type="button"
      className={item.removed ? "fl-grid-book fl-removed" : "fl-grid-book"}
      onClick={action.onClick}
      aria-label={position == null ? action.label : `${action.label}, reading order ${position}`}
    >
      <div className="fl-cover" style={{ background: item.cloth }}>
        <span className="fl-cover-series">{item.file && item.series.standalone ? (item.book.author ?? "") : item.series.title}</span>
        <span className="fl-cover-title">{item.book.title}</span>
        <span className="fl-cover-rule" />
        {item.book.archived ? <span className="fl-cover-number">Archived</span> : null}
        <BookArtwork item={item} />
        {item.newCount > 0 ? <span className="fl-badge fl-badge-cover">{item.newCount} new</span> : null}
        <EditMark item={item} editing={Boolean(onEdit)} />
      </div>
      <Progress value={item.progress} />
      <div className="fl-grid-meta">
        <span>{position == null ? "" : `#${position} · `}{item.destination ? `${item.destination} · ` : ""}
          {item.file && !item.started && !item.offline ? formatSize(item.book.bytes) : item.chapterLabel}</span>
        <OfflineMark offline={item.offline} size={14} />
      </div>
    </button>
  );
}

function ListBook({ item, position, onOpen, onEdit }: BookTileProps) {
  const chapters = item.book.chapters.length;
  const action = tileAction(item, onOpen, onEdit);
  return (
    <button
      type="button"
      className={item.removed ? "fl-list-book fl-removed" : "fl-list-book"}
      onClick={action.onClick}
      aria-label={position == null ? action.label : `${action.label}, reading order ${position}`}
    >
      <div className="fl-list-cover" style={{ background: item.cloth }}>
        <BookArtwork item={item} />
      </div>
      <div className="fl-list-text">
        <div className="fl-list-title">
          <span>{item.book.title}</span>
          {item.newCount > 0 ? <span className="fl-badge">{item.newCount} new</span> : null}
        </div>
        <div className="fl-muted-small">
          {position == null ? "" : `#${position} · `}
          {item.file ? (
            item.detail
          ) : (
            <>
              {chapters} {chapters === 1 ? "chapter" : "chapters"}
              {item.book.archived ? " · archived" : ""}
            </>
          )}
        </div>
        <Progress value={item.progress} />
      </div>
      <div className="fl-list-side">
        {onEdit ? <EditMark item={item} editing /> : <span>{item.chapterLabel}</span>}
        <OfflineMark offline={item.offline} size={16} />
      </div>
    </button>
  );
}

function collectionLabel(item: CollectionView): string {
  return `${item.series.title}, ${item.books.length} ${item.books.length === 1 ? "book" : "books"}, ${item.status}`;
}

function GridCollection({ item, onOpen }: { item: CollectionView; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="fl-grid-book fl-grid-collection" onClick={() => onOpen(item.series.id)} aria-label={collectionLabel(item)}>
      <div className="fl-cover fl-stacked" style={stackStyle(item)}>
        <span className="fl-cover-series">Collection</span>
        <span className="fl-cover-title">{item.series.title}</span>
        <span className="fl-cover-rule" />
        <span className="fl-cover-number">
          {item.books.length} {item.books.length === 1 ? "book" : "books"}{item.archived ? " · archived" : ""}
        </span>
        {item.newCount > 0 ? <span className="fl-badge fl-badge-cover">{item.newCount} new</span> : null}
      </div>
      <Progress value={item.progress} />
      <div className="fl-grid-meta">
        <span>{item.status}</span>
        <OfflineMark offline={item.offline} size={14} />
      </div>
    </button>
  );
}

function ListCollection({ item, onOpen }: { item: CollectionView; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="fl-list-book fl-list-collection" onClick={() => onOpen(item.series.id)} aria-label={collectionLabel(item)}>
      <div className="fl-list-cover fl-stacked" style={stackStyle(item)} />
      <div className="fl-list-text">
        <div className="fl-list-title">
          <span>{item.series.title}</span>
          {item.newCount > 0 ? <span className="fl-badge">{item.newCount} new</span> : null}
        </div>
        <div className="fl-muted-small">
          {item.books.length} {item.books.length === 1 ? "book" : "books"}{item.archived ? " · archived" : ""}
        </div>
        <Progress value={item.progress} />
      </div>
      <div className="fl-list-side">
        <span>{item.status}</span>
        <OfflineMark offline={item.offline} size={16} />
      </div>
      <ChevronRight className="fl-list-chevron" size={18} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

function EmptyState({ view }: { view: Snapshot }) {
  // Signed in, but no source is shared with this reader yet.
  if (view.manifest) return <p className="fl-muted-small">No books are shared with you yet. Ask the person who runs FireLight.</p>;
  if (view.phase === "syncing" || view.phase === "starting") return <p className="fl-muted-small">Loading your library…</p>;
  if (view.phase === "signed-out") {
    return (
      <p className="fl-muted-small">
        {/* A full page load is required so the sign-in proxy's sign-in can run. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/?sign-in=1">Sign in</a> to load your library.
      </p>
    );
  }
  return <p className="fl-muted-small">Connect to the internet once to load your library.</p>;
}

function StatusBar({ view, shellReady }: { view: Snapshot; shellReady: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const downloaded = view.downloads.filter((id) => downloadComplete(view, id)).length;
  const books = view.manifest?.sources?.find((source) => source.kind === "bookfiles");
  const [confirming, setConfirming] = useState(false);
  let text: React.ReactNode;
  let offlineIcon = false;
  switch (view.phase) {
    case "syncing":
      text = view.pending > 0 ? `Downloading ${view.pending} ${view.pending === 1 ? "chapter" : "chapters"}…` : "Syncing…";
      break;
    case "offline":
      offlineIcon = true;
      text = "Offline · showing books saved on this device";
      break;
    case "unreachable":
      offlineIcon = true;
      text = "Can’t reach FireLight · showing saved books";
      break;
    case "signed-out":
      text = (
        <>
          Reading offline ·{" "}
          {/* A full page load is required so the sign-in proxy's sign-in can run. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/?sign-in=1">Sign in to sync</a>
        </>
      );
      break;
    case "error":
      text = view.message ?? "Sync had a problem. It will try again.";
      break;
    default:
      text =
        downloaded > 0 && shellReady
          ? `Downloaded books available offline · synced ${relativeTime(view.lastSyncAt, now)}`
          : `Synced ${relativeTime(view.lastSyncAt, now)}`;
      // A books-folder problem: nothing in the library changed because of it.
      if (books?.problem) {
        text = (
          <>
            {books.problem}
            {books.held > 0 ? (
              <>
                {" "}
                <button
                  type="button"
                  className="fl-text-button fl-status-action"
                  disabled={confirming}
                  onClick={() => {
                    setConfirming(true);
                    void acceptMissingBooks().finally(() => setConfirming(false));
                  }}
                >
                  They were removed on purpose
                </button>
              </>
            ) : null}
          </>
        );
      }
  }
  return (
    <footer className="fl-status" role="status" aria-live="polite">
      {offlineIcon ? <CloudOff size={16} strokeWidth={1.75} aria-hidden /> : <CircleCheck size={16} strokeWidth={1.75} aria-hidden />}
      <span>{text}</span>
    </footer>
  );
}
