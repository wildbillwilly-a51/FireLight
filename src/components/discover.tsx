"use client";

import { syncMyReads } from "@/lib/client/my-reads.ts";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type ReactNode } from "react";
import type { Audiobook } from "@/lib/audiobook.ts";
import type { BrowseFormat } from "@/lib/browse-format.ts";
import { titleKey } from "@/lib/library/shelf-order.ts";
import { audioState, audiobookSnapshot, emptyAudiobookSnapshot, subscribeAudiobook } from "@/lib/client/audiobook.ts";
import type { BookDiscovery, BookSuggestion, DiscoveryBook } from "@/lib/book-suggestions.ts";
import { DISCOVER_GENRES, DISCOVER_PAGE_SIZE, DISCOVER_PREVIEW_LIMIT, NPR_LIST_ID, collectionKind, discoverFormat, discoverQuery, discoverUrl,
  type CatalogBook, type CatalogCard, type CatalogResults, type DiscoverFeed, type DiscoverGenre, type DiscoverKind,
  type DiscoverLocation, type DiscoverView, type PublicCollection } from "@/lib/discover.ts";
import { DEFAULT_EXPLORE, exploreFrom, exploreParams, type ExploreFilters, type ExploreTag } from "@/lib/explore.ts";
import { kvGet, kvSet } from "@/lib/client/idb.ts";
import { api } from "@/lib/client/library-store.ts";
import { readPref, writePref } from "@/lib/client/preferences.ts";
import { BOOK_LAYOUTS, type BookLayout } from "./book-layout-toggle.tsx";
import { BrowseHeaderRow, BrowseSearch, MenuChoice, SortButton } from "./browse-header.tsx";
import { ExploreSidebar, ExploreToolbar } from "./explore-filters.tsx";

const COMPACT_PREVIEW_SIZE = 4;
const SAVED_KEY = "discover.saved.v1";
const LAYOUT_KEY = "firelight.discover.view";
const CATALOG_SORTS = ["default", "popularity", "release", "title"] as const;
type CatalogSort = typeof CATALOG_SORTS[number];
const catalogSortLabels = { default: "Recommended", popularity: "Popularity", release: "Release date", title: "Title" };
const feedNames: Record<DiscoverFeed, string> = { week: "This week", month: "This month", "30": "Last 30 days", "90": "Last 90 days" };
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const searchLabels: Record<DiscoverKind, string> = {
  book: "Titles", audiobook: "Audiobooks", author: "Authors", series: "Series", list: "Lists", prompt: "Reader prompts",
};

type Loaded = { results?: CatalogResults; home?: BookDiscovery; error?: string; page: number };

class DiscoverRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const result = await api(path, init, 15_000);
  if (!result.ok) {
    const body = await result.json().catch(() => null) as { error?: string } | null;
    throw new DiscoverRequestError(body?.error || "Couldn’t load Discover.", result.status);
  }
  return result.json() as Promise<T>;
}

function showsFormat(book: Partial<CatalogCard>, format: BrowseFormat): boolean {
  if (format === "all") return true;
  if (format === "audio") return Boolean(book.audioEdition);
  return book.ebookEdition ?? Boolean(book.ebookDate);
}

function orderCatalog<T extends DiscoveryBook & Partial<CatalogCard>>(books: T[], sort: CatalogSort): T[] {
  if (sort === "default") return books;
  const releaseDate = (book: T) => book.ebookDate ?? String(book.publishedYear ?? "");
  return [...books].sort((a, b) => {
    if (sort === "popularity") return (b.ratingsCount ?? 0) - (a.ratingsCount ?? 0);
    if (sort === "release") return releaseDate(b).localeCompare(releaseDate(a));
    return titleKey(a.title).localeCompare(titleKey(b.title));
  });
}

function endpoint(view: DiscoverView, format: BrowseFormat, page = 1): string | null {
  if (view.tab === "saved") return null;
  const params = view.tab === "explore" ? exploreParams({ ...view.filters, ebooks: format === "ebook" }) : new URLSearchParams();
  if (view.tab === "home") params.set("home", "yes");
  if (format !== "all" && (view.tab === "home" || view.tab === "feed" || view.tab === "genre")) params.set("format", format);
  if (view.tab === "feed") params.set("feed", view.feed);
  if (view.tab === "genre") {
    params.set("genre", view.genre);
    if (view.hideOwned) params.set("hideOwned", "yes");
  }
  if (view.tab === "search") {
    params.set("q", view.query);
    params.set("kind", view.kind);
    params.set("page", String(page));
  }
  if (view.tab === "explore") {
    params.set("explore", "yes");
    params.set("page", String(page));
  }
  if (view.tab === "subject") {
    params.set("kind", view.kind);
    params.set("id", String(view.id));
  }
  if (view.tab === "collections" || view.tab === "collection") {
    params.set(view.tab, view.kind);
    params.set("page", String(page));
    if (view.tab === "collection") params.set("id", String(view.id));
  }
  return "/api/discover?" + params.toString();
}

export function discoverSession() {
  return {
    loaded: {} as Record<string, Loaded>,
    featured: undefined as PublicCollection[] | null | undefined,
    details: {} as Record<number, CatalogBook | "error">,
    saved: undefined as CatalogBook[] | undefined,
    sizes: {} as Record<string, number>,
    positions: new Map<string, number>(),
  };
}

export function Discover({ location, offline, onOpen, onBack, canRequest, onFind, onFindAudio, session, audiobooks, onListen }: {
  location: DiscoverLocation;
  offline: boolean;
  onOpen: (location: DiscoverLocation) => void;
  onBack: (fallback: DiscoverLocation) => void;
  canRequest: boolean;
  onFind?: (book: BookSuggestion, opener: HTMLButtonElement) => void;
  onFindAudio?: (book: BookSuggestion, opener: HTMLButtonElement) => void;
  session: ReturnType<typeof discoverSession>;
  audiobooks: readonly Audiobook[];
  onListen: (id: string) => void;
}) {
  const { view, bookId } = location;
  const audioShelf = useSyncExternalStore(subscribeAudiobook, audiobookSnapshot, emptyAudiobookSnapshot);
  const format = discoverFormat(location);
  const audioBrowsing = format === "audio";
  const url = endpoint(view, format);
  const key = url ?? "saved";
  const screen = discoverUrl(location);
  const [layout, setLayout] = useState<BookLayout>(() => readPref(LAYOUT_KEY, BOOK_LAYOUTS, "grid"));
  const [sort, setSort] = useState<CatalogSort>(() => readPref("firelight.discover.sort", CATALOG_SORTS, "default"));
  const [loaded, setLoaded] = useState(() => session.loaded);
  const [featured, setFeatured] = useState(() => session.featured);
  const [details, setDetails] = useState(() => session.details);
  const [saved, setSaved] = useState(() => session.saved);
  const [savedError, setSavedError] = useState("");
  const [savedUnavailable, setSavedUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sizes, setSizes] = useState(() => session.sizes);
  const [previewSize, setPreviewSize] = useState(COMPACT_PREVIEW_SIZE);
  const [paging, setPaging] = useState<string | null>(null);
  const pages = useRef(new Map<string, AbortController>());
  const savedVersion = useRef(0);
  const savingNow = useRef(false);
  const scroller = useRef<HTMLElement>(null);
  const focusExploreResults = useRef(false);
  const lastBook = useRef(new Map<string, number>());
  const lastCollection = useRef(new Map<string, string>());

  const entry = loaded[key];
  const detail = bookId ? details[bookId] : undefined;
  const savedBook = saved?.find((book) => book.id === bookId || (detail && detail !== "error" && book.id === detail.id));
  const selected = detail && detail !== "error" ? detail : savedBook;

  const viewingSaved = view.tab === "saved";
  const overview = view.tab === "home";
  const count = sizes[key] ?? DISCOVER_PAGE_SIZE;
  const home = entry?.home;
  const showFeatured = !offline && !bookId && (overview || (view.tab === "collections" && view.kind === "list"));
  const collectionResults = view.tab === "collections" || view.tab === "collection" ||
    (view.tab === "search" && collectionKind(view.kind) !== null);
  const recheckCollection = view.tab === "collection";

  // Switching sections unmounts the catalog. Keep loaded results and scroll
  // positions for the signed-in browsing session.
  useEffect(() => {
    Object.assign(session, { loaded, featured, details, saved, sizes });
  }, [session, loaded, featured, details, saved, sizes]);

  useLayoutEffect(() => {
    if (view.tab !== "home" || bookId || offline || !home) return;
    const main = scroller.current;
    const preview = main?.querySelector(".fl-discover-grid, .fl-discover-list");
    if (!main || !preview) return;
    const observer = new ResizeObserver(() => {
      // The shared grid's auto-fill tracks include empty columns.
      const columns = layout === "grid" ? getComputedStyle(preview).gridTemplateColumns.split(" ").length : 1;
      const sizeForGrid = columns > 3 ? columns * 2 : COMPACT_PREVIEW_SIZE;
      const sizeForList = preview.clientWidth >= 600 ? 8 : COMPACT_PREVIEW_SIZE;
      setPreviewSize(Math.min(DISCOVER_PREVIEW_LIMIT, layout === "grid" ? sizeForGrid : sizeForList));
    });
    observer.observe(main);
    return () => observer.disconnect();
  }, [view.tab, bookId, offline, home, layout]);

  useLayoutEffect(() => {
    const main = scroller.current;
    if (!main) return;
    main.scrollTop = session.positions.get(screen) ?? 0;
    const previous = lastBook.current.get(key);
    if (bookId || focusExploreResults.current) main.focus({ preventScroll: true });
    else if (previous) main.querySelector<HTMLButtonElement>(`button[data-catalog-book="${previous}"]`)?.focus({ preventScroll: true });
    else {
      const collection = lastCollection.current.get(key);
      if (collection) main.querySelector<HTMLButtonElement>(`button[data-catalog-collection="${collection}"]`)?.focus({ preventScroll: true });
    }
    focusExploreResults.current = false;
  }, [screen, key, bookId, session]);

  useLayoutEffect(() => {
    if (!showFeatured || !featured?.length || document.activeElement !== document.body) return;
    const collection = lastCollection.current.get(key);
    if (collection) scroller.current?.querySelector<HTMLButtonElement>(`button[data-catalog-collection="${collection}"]`)
      ?.focus({ preventScroll: true });
  }, [featured, key, showFeatured]);

  useEffect(() => {
    const active = pages.current;
    return () => { for (const controller of active.values()) controller.abort(); };
  }, []);

  useEffect(() => {
    if (!showFeatured) return;
    const controller = new AbortController();
    void getJson<PublicCollection[]>("/api/discover?featuredLists=yes", { signal: controller.signal }).then((lists) => {
      if (!controller.signal.aborted) setFeatured(lists);
    }).catch(() => {
      if (!controller.signal.aborted) setFeatured(null);
    });
    return () => {
      controller.abort();
      setFeatured(undefined);
    };
  }, [showFeatured]);

  useEffect(() => {
    if (!recheckCollection) return;
    const active = pages.current;
    // Recheck Hardcover's public visibility when this screen is reopened.
    return () => {
      active.get(key)?.abort();
      setLoaded((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setSizes((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    };
  }, [recheckCollection, key, offline]);

  useEffect(() => {
    if (!url || entry || bookId || offline) return;
    const controller = new AbortController();
    const store = (result: Loaded) => {
      if (!controller.signal.aborted) setLoaded((current) => ({ ...current, [key]: result }));
    };
    const request = overview
      ? getJson<BookDiscovery>(url, { signal: controller.signal }).then((home) => store({ home, page: 1 }))
      : getJson<CatalogResults>(url, { signal: controller.signal }).then((results) => store({ results, page: 1 }));
    void request.catch((error: unknown) => store({ page: 1, error: error instanceof Error ? error.message : "Couldn’t load Discover." }));
    return () => controller.abort();
  }, [url, key, entry, bookId, offline, overview]);

  useEffect(() => {
    if (!bookId || detail || offline) return;
    const controller = new AbortController();
    const store = (book: CatalogBook | "error") => {
      if (!controller.signal.aborted) setDetails((current) => ({ ...current, [bookId]: book }));
    };
    void getJson<CatalogBook>(`/api/discover?book=${bookId}`, { signal: controller.signal })
      .then(store, () => store("error"));
    return () => controller.abort();
  }, [bookId, detail, offline]);

  useEffect(() => {
    let live = true;
    let request: AbortController | undefined;
    const versionAtOpen = savedVersion.current;
    void kvGet<CatalogBook[]>(SAVED_KEY).then((books) => {
      if (live && versionAtOpen === savedVersion.current && (books || offline)) setSaved((current) => current ?? books ?? []);
    }).catch(() => undefined);

    const refresh = () => {
      if (offline || savingNow.current) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const version = savedVersion.current;
      void getJson<CatalogBook[]>("/api/discover/saved", { signal: controller.signal }).then((books) => {
        if (!live || controller.signal.aborted || version !== savedVersion.current) return;
        setSaved(books);
        setSavedUnavailable(false);
        void kvSet(SAVED_KEY, books).catch(() => undefined);
      }).catch(() => {
        if (live && !controller.signal.aborted && version === savedVersion.current) setSavedUnavailable(true);
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      request?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [offline, viewingSaved]);

  async function fetchNext() {
    if (!entry?.results?.more || pages.current.has(key)) return;
    const nextPage = view.tab === "explore" ? entry.results.nextPage : entry.page + 1;
    if (!nextPage) return;
    const path = endpoint(view, format, nextPage);
    if (!path) return;
    const controller = new AbortController();
    pages.current.set(key, controller);
    setPaging(key);
    try {
      const next = await getJson<CatalogResults>(path, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const previous = entry.results;
      const books = new Set(previous.books.map(bookResultId));
      const subjects = new Set(previous.subjects.map((subject) => subject.id));
      const collections = new Set(previous.collections?.map((collection) => collection.id));
      setLoaded((current) => ({ ...current, [key]: {
        page: nextPage,
        results: {
          ...previous, ...next,
          books: [...previous.books, ...next.books.filter((book) => !books.has(bookResultId(book)))],
          subjects: [...previous.subjects, ...next.subjects.filter((subject) => !subjects.has(subject.id))],
          collections: [...(previous.collections ?? []), ...(next.collections?.filter((item) => !collections.has(item.id)) ?? [])],
        },
      } }));
      setSizes((current) => ({ ...current, [key]: (current[key] ?? DISCOVER_PAGE_SIZE) + DISCOVER_PAGE_SIZE }));
    } catch (error) {
      if (!controller.signal.aborted) {
        const unavailable = view.tab === "collection" && error instanceof DiscoverRequestError && error.status === 404;
        const message = unavailable ? error.message : "Couldn’t load more results. Try again.";
        setLoaded((current) => ({ ...current, [key]: { page: entry.page, results: unavailable ? undefined : entry.results, error: message } }));
      }
    } finally {
      pages.current.delete(key);
      setPaging((current) => current === key ? null : current);
    }
  }

  async function changeSaved(book: CatalogBook) {
    if (savingNow.current || offline) return;
    savingNow.current = true;
    savedVersion.current++;
    setSaving(true);
    setSavedError("");
    try {
      const books = await getJson<CatalogBook[]>(`/api/discover/saved?id=${savedBook?.id ?? book.id}`, { method: savedBook ? "DELETE" : "PUT" });
      savedVersion.current++;
      setSaved(books);
      void syncMyReads(api);
      await kvSet(SAVED_KEY, books).catch(() => undefined);
    } catch (error) {
      setSavedError(error instanceof Error ? error.message : "Couldn’t update Saved.");
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  }

  function browse(next: DiscoverView, selection = format) {
    const active: DiscoverView = next.tab === "search" && (next.kind === "book" || next.kind === "audiobook")
      ? { ...next, kind: selection === "audio" ? "audiobook" : "book" }
      : next;
    const target = { view: active, format: selection };
    if (discoverUrl(target) !== screen) onOpen(target);
  }

  function exploreTag(tag: ExploreTag) {
    const filters = exploreFrom(new URLSearchParams([[tag.filter, tag.label]]));
    if (filters) browse({ tab: "explore", filters });
  }

  function applyExploreFilters(filters: ExploreFilters) {
    const next = { tab: "explore", filters } as const;
    if (discoverUrl({ view: next, format }) === screen) return;
    focusExploreResults.current = true;
    browse(next);
  }

  const openBook = (id: number) => {
    setSavedError("");
    lastBook.current.set(key, id);
    onOpen({ view, bookId: id, format });
  };
  const results = entry?.results;
  const items = orderCatalog((viewingSaved ? saved ?? [] : results?.books ?? []).filter((book) => showsFormat(book, format)), sort);
  const subjects = results?.subjects ?? [];
  const collections = results?.collections ?? [];
  const available = items.length + subjects.length + collections.length;
  const collection = results?.collection;
  const showLayout = (view.tab !== "search" || view.kind === "book" || view.kind === "audiobook") && view.tab !== "collections";
  const directoryTitle = view.tab === "collections" ? (view.kind === "list" ? "Popular lists" : "Most answered prompts") : null;
  const searchKey = view.tab === "search" ? (view.kind === "audiobook" ? "book" : view.kind) + ":" + view.query
    : view.tab === "collections" ? "collections:" + view.kind : "catalog";
  const openCollection = ({ id, kind }: PublicCollection) => {
    lastCollection.current.set(key, `${kind}:${id}`);
    browse({ tab: "collection", id, kind });
  };
  const feed = view.tab === "feed" ? view.feed : null;
  const heading = feed ? (feed === "week" || feed === "month" ? "Trending" : "New books")
    : view.tab === "search" ? audioBrowsing ? "Audiobook results" : "Catalog results"
    : view.tab === "subject" ? results?.title ?? (view.kind === "author" ? "Author" : "Series")
    : view.tab === "genre" ? DISCOVER_GENRES[view.genre]
    : view.tab === "explore" ? "Explore"
    : view.tab === "collections" ? "Lists & prompts"
    : view.tab === "collection" ? collection?.title ?? (view.kind === "list" ? "Book list" : "Reader prompt")
    : viewingSaved ? "Saved" : null;
  function retryResults() {
    setLoaded((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }
  const sortLabel = (choice: CatalogSort) => choice === "default" && view.tab === "search" ? "Relevance" : catalogSortLabels[choice];
  const sortControl = <SortButton label={`Sort: ${sortLabel(sort)}`} changed={sort !== "default"}>
    {CATALOG_SORTS.map((choice) => <MenuChoice key={choice} label={sortLabel(choice)} checked={sort === choice}
      onChoose={() => { setSort(choice); writePref("firelight.discover.sort", choice); }} />)}
  </SortButton>;
  const localAudio = format !== "ebook" ? new Set(audiobooks.flatMap((book) => book.hardcoverId ? [book.hardcoverId] : [])) : undefined;

  return (
    <div className="fl-app">
      <header className="fl-top">
        <CatalogHeader key={searchKey} initial={view} searchAvailable={!bookId && !offline}
          format={format} onFormat={(next) => browse(view, next)} onSubmit={browse}
          layout={!bookId && showLayout ? layout : undefined} sort={!bookId && showLayout ? sortControl : undefined}
          onLayout={(next) => { setLayout(next); writePref(LAYOUT_KEY, next); }} />
        <DiscoverNavigation view={view} onBrowse={browse} offline={offline} compact />
      </header>
      <div className="fl-discover-body">
      <DiscoverNavigation view={view} onBrowse={browse} offline={offline} />
      {view.tab === "explore" && !offline && !bookId ? <ExploreSidebar key={`filters:${key}`} filters={view.filters}
        onApply={applyExploreFilters} /> : null}
      <main key={screen} ref={scroller} className="fl-scroll fl-discover" tabIndex={-1}
        onScroll={(event) => session.positions.set(screen, event.currentTarget.scrollTop)}>
        {bookId ? (
          <>
            <button type="button" className="fl-text-button fl-back" onClick={() => onBack({ view, format })}><ChevronLeft size={20} aria-hidden /> Back</button>
            {selected ? (
              <BookDetails book={selected} saved={Boolean(savedBook)} saving={saving} offline={offline} notice={savedError}
                onSave={() => void changeSaved(selected)} canRequest={canRequest && !audioBrowsing}
                onFind={audioBrowsing ? undefined : onFind}
                onFindAudio={selected.audioEdition ? onFindAudio : undefined}
                recordings={audiobooks.filter((audio) => audio.hardcoverId === selected.id)}
                canListen={(audio) => !offline || Boolean(audioState(audioShelf, audio).download)} onListen={onListen}
                onTag={exploreTag}
                onSeries={(id) => browse({ tab: "subject", kind: "series", id })} />
            ) : !offline && detail === "error" ? (
              <div>
                <p role="status">Couldn’t load this book.</p>
                <button type="button" className="fl-text-button" onClick={() => setDetails((current) => {
                  const next = { ...current };
                  delete next[bookId];
                  return next;
                })}>Try again</button>
              </div>
            ) : (
              <p role="status">{offline ? "Connect to view this book." : "Loading book details…"}</p>
            )}
          </>
        ) : offline && !viewingSaved ? (
          <p role="status">Connect to browse the catalog. Your saved books are available under Saved.</p>
        ) : overview ? (
          <>
            <GenreLinks onBrowse={browse} />
            <FeaturedLists lists={featured} onSelect={openCollection}
              onBrowse={() => browse({ tab: "collections", kind: "list" })} />
            {!entry ? <p role="status">Loading books…</p> : null}
            {entry?.error || (entry?.home?.trending === null && entry.home.recent === null) ? (
              <p role="status">Couldn’t load selections. You can still search the catalog.</p>
            ) : null}
            <BrowseSection title="Trending" books={home?.trending ? orderCatalog(home.trending, sort).slice(0, previewSize) : home?.trending} layout={layout}
              onBook={openBook} onBrowse={() => browse({ tab: "feed", feed: "month" })} showAudio={format !== "ebook"} localAudio={localAudio} />
            <BrowseSection title="New books" books={home?.recent ? orderCatalog(home.recent, sort).slice(0, previewSize) : home?.recent} layout={layout}
              onBook={openBook} onBrowse={() => browse({ tab: "feed", feed: "30" })} showAudio={format !== "ebook"} localAudio={localAudio} />
            {saved?.some((book) => showsFormat(book, format)) ? <BrowseSection title="Saved"
              books={orderCatalog(saved.filter((book) => showsFormat(book, format)), sort).slice(0, 4)} layout={layout}
              onBook={openBook} onBrowse={() => browse({ tab: "saved" })} showOwned={false} showAudio={format !== "ebook"} localAudio={localAudio} /> : null}
          </>
        ) : (
          <>
            {view.tab === "collection" ? <button type="button" className="fl-text-button fl-back"
              onClick={() => onBack({ view: { tab: "collections", kind: view.kind }, format })}><ChevronLeft size={20} aria-hidden /> Back</button> : null}
            <div className="fl-discover-section-head">
              <h2>{heading}</h2>
            </div>
            {view.tab === "collections" ? <>
              <div className="fl-filter-row" role="group" aria-label="Collection type">
                {(["list", "prompt"] as const).map((kind) => <button key={kind} type="button" className="fl-chip"
                  aria-pressed={view.kind === kind} onClick={() => browse({ tab: "collections", kind })}>{searchLabels[kind]}</button>)}
              </div>
              {view.kind === "list" && (featured === undefined || featured?.length) ?
                <FeaturedLists lists={featured} onSelect={openCollection} /> : null}
              <h3>{directoryTitle}</h3>
            </> : null}
            {feed ? (
              <div className="fl-filter-row">
                {(feed === "week" || feed === "month" ? ["week", "month"] as const : ["30", "90"] as const).map((choice) => (
                  <button key={choice} type="button" className="fl-chip" aria-pressed={feed === choice}
                    onClick={() => browse({ tab: "feed", feed: choice })}>{feedNames[choice]}</button>
                ))}
              </div>
            ) : null}
            {view.tab === "genre" ? <div className="fl-filter-row">
              <button type="button" className="fl-chip" aria-pressed={Boolean(view.hideOwned)}
                onClick={() => browse({ ...view, hideOwned: !view.hideOwned })}>Hide books I own</button>
              <button type="button" className="fl-chip" onClick={() => {
                const params = new URLSearchParams([["genres", DISCOVER_GENRES[view.genre]]]);
                if (view.hideOwned) params.set("hideOwned", "yes");
                const filters = exploreFrom(params);
                if (filters) browse({ tab: "explore", filters });
              }}>More filters</button>
            </div> : null}
            {view.tab === "explore" ? <ExploreToolbar filters={view.filters} onApply={applyExploreFilters} /> : null}
            {collection ? <div className="fl-discover-collection-detail">
              <p className="fl-muted-small">{collectionMetadata(collection)}</p>
              {collection.description ? <p>{collection.description}</p> : null}
              {collection.sourceUrl ? <p className="fl-discover-source fl-muted-small">
                <a href={collection.sourceUrl} target="_blank" rel="noreferrer">
                  {collection.kind === "list" && collection.id === NPR_LIST_ID ? "Original NPR list" : "View on Hardcover"}
                </a>
              </p> : null}
            </div> : null}
            {results?.stale ? <div role="status">
              <p>Showing the last available results while Hardcover is unreachable.</p>
              <button type="button" className="fl-text-button" onClick={retryResults}>Refresh results</button>
            </div> : null}
            {entry?.error ? (
              <div role="status"><p>{entry.error}</p>
                {!results ? <button type="button" className="fl-text-button" onClick={retryResults}>Try again</button> : null}
              </div>
            ) : null}
            {viewingSaved ? (!saved ? <p role="status">{savedUnavailable ? "Couldn’t load Saved. Reopen Discover to retry." : "Loading saved books…"}</p>
              : !items.length ? <p>{saved.length ? "No saved titles in this format." : offline ? "No saved books on this device." : "No saved books yet."}</p> : null)
              : !entry ? <p role="status">{collectionResults ? "Loading…" : "Loading books…"}</p>
              : results && !available ? <p>{view.tab === "explore" && results.more
                ? "No matches on this page. Load more or change filters."
                : results.more ? "No matches on this page." : collectionResults && view.tab !== "collection"
                  ? "No public collections found." : "No books found."}</p> : null}
            {items.length ? <BookResults books={items.slice(0, count)} onBook={openBook} layout={layout}
              showDate={!audioBrowsing && (feed === "30" || feed === "90")} showMetadata={view.tab === "explore"}
              showOwned={!viewingSaved && !audioBrowsing} showArtwork={!offline} showAudio={format !== "ebook"} localAudio={localAudio} /> : null}
            {collections.length ? <CollectionRows collections={collections.slice(0, count)} onSelect={openCollection} /> : null}
            {view.tab === "search" && (view.kind === "author" || view.kind === "series") && subjects.length ? (
              <ul className="fl-discover-matches">
                {subjects.slice(0, count).map((item) => <li key={item.id}>
                  <button type="button" className="fl-suggestion-row" onClick={() => browse({ tab: "subject", kind: view.kind as "author" | "series", id: item.id })}>
                    {item.name}<ChevronRight size={16} aria-hidden />
                  </button>
                </li>)}
              </ul>
            ) : null}
            {count < available || results?.more ? (
              <button type="button" className="fl-primary fl-discover-more" disabled={paging === key} onClick={() => {
                if (count < available) setSizes((current) => ({ ...current, [key]: count + DISCOVER_PAGE_SIZE }));
                else void fetchNext();
              }}>{paging === key ? "Loading…" : "Load more"}</button>
            ) : null}
          </>
        )}
      </main>
      </div>
    </div>
  );
}

const NAV_ITEMS: { label: string; location: DiscoverView }[] = [
  { label: "Overview", location: { tab: "home" } },
  { label: "Trending", location: { tab: "feed", feed: "month" } },
  { label: "Explore", location: { tab: "explore", filters: DEFAULT_EXPLORE } },
  { label: "New books", location: { tab: "feed", feed: "30" } },
  { label: "Lists & prompts", location: { tab: "collections", kind: "list" } },
  { label: "Saved", location: { tab: "saved" } },
];

function DiscoverNavigation({ view, onBrowse, offline, compact }: {
  view: DiscoverView; onBrowse: (view: DiscoverView) => void; offline: boolean; compact?: boolean;
}) {
  const section = view.tab === "genre" ? "Overview"
    : view.tab === "feed" ? (view.feed === "week" || view.feed === "month" ? "Trending" : "New books")
    : view.tab === "collection" || (view.tab === "search" && collectionKind(view.kind)) ? "Lists & prompts"
    : NAV_ITEMS.find(({ location }) => location.tab === view.tab)?.label;
  return <nav aria-label={compact ? "Discover sections" : "Discover navigation"} className={compact ? "fl-filter-row fl-discover-nav-row" : "fl-discover-sidebar"}>
    {NAV_ITEMS.filter(({ label, location }) => (compact ? label !== "New books" && label !== "Lists & prompts" : true) &&
      (!offline || location.tab === "saved")).map(({ label, location }) =>
      <button type="button" key={label} className={compact ? "fl-chip" : "fl-text-button"} aria-current={section === label ? "page" : undefined}
        aria-pressed={compact ? section === label : undefined}
        onClick={() => onBrowse(location)}>{label}</button>)}
  </nav>;
}

function GenreLinks({ onBrowse }: { onBrowse: (view: DiscoverView) => void }) {
  return <section aria-label="Browse by genre" className="fl-discover-section">
    <div className="fl-discover-section-head">
      <h2>Browse by genre</h2>
      <button type="button" className="fl-text-button" onClick={() => onBrowse({ tab: "explore", filters: DEFAULT_EXPLORE })}>Explore filters</button>
    </div>
    <div className="fl-discover-genres">
      {(Object.entries(DISCOVER_GENRES) as [DiscoverGenre, string][]).map(([genre, label]) =>
        <button key={genre} type="button" className="fl-chip" onClick={() => onBrowse({ tab: "genre", genre })}>{label}</button>)}
    </div>
  </section>;
}

function CatalogHeader({ initial, searchAvailable, format, onFormat, onSubmit, layout, sort, onLayout }: {
  initial: DiscoverView; searchAvailable: boolean; format: BrowseFormat; onFormat: (format: BrowseFormat) => void;
  onSubmit: (view: DiscoverView) => void; layout?: BookLayout; sort?: ReactNode; onLayout: (layout: BookLayout) => void;
}) {
  const [query, setQuery] = useState(initial.tab === "search" ? initial.query : "");
  const [kind, setKind] = useState<DiscoverKind>(initial.tab === "collections" || (initial.tab === "search" && initial.kind !== "audiobook")
    ? initial.kind : "book");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const formId = useId();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = discoverQuery(query);
    if (!text) return;
    event.currentTarget.querySelector("input")?.blur();
    onSubmit({ tab: "search", kind, query: text });
  }
  return (
    <>
      <BrowseHeaderRow title="Discover" format={{ value: format, onChange: onFormat }} sort={sort} layout={layout} onLayout={onLayout}
        gridLabel="Cover view" search={searchAvailable ? (
          <form id={formId} className="fl-browse-search-form" onSubmit={submit}>
            <BrowseSearch label="Search catalog" value={query} onChange={setQuery} submit onFocus={() => setOptionsOpen(true)} />
            <button type="submit" hidden />
          </form>
        ) : undefined} />
      {searchAvailable && (optionsOpen || kind !== "book") ? (
        <div className="fl-filter-row fl-discover-search-options">
          <label htmlFor={formId + "-kind"} className="fl-muted-small">Search by</label>
          <div className="fl-discover-search-kind">
            <select id={formId + "-kind"} value={kind} onChange={(event) => setKind(event.target.value as DiscoverKind)}>
              {Object.entries(searchLabels).filter(([value]) => value !== "audiobook")
                .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <ChevronDown size={16} aria-hidden />
          </div>
          <button type="submit" form={formId} className="fl-primary" disabled={!query.trim()}>Search</button>
        </div>
      ) : null}
    </>
  );
}

function collectionMetadata(collection: PublicCollection) {
  const { books, likes, answers, creator } = collection;
  return [
    creator ? `@${creator}` : null,
    `${books.toLocaleString()} ${books === 1 ? "book" : "books"}`,
    likes !== undefined ? `${likes.toLocaleString()} ${likes === 1 ? "like" : "likes"}` : null,
    answers !== undefined ? `${answers.toLocaleString()} ${answers === 1 ? "answer" : "answers"}` : null,
  ].filter(Boolean).join(" · ");
}

function CollectionRows({ collections, onSelect, preview }: {
  collections: PublicCollection[]; onSelect: (collection: PublicCollection) => void; preview?: boolean;
}) {
  return <ul className={preview ? "fl-discover-matches fl-discover-featured-preview" : "fl-discover-matches"}>
    {collections.map((collection) => (
      <li key={collection.id}>
        <button type="button" className="fl-suggestion-row" data-catalog-collection={`${collection.kind}:${collection.id}`}
          onClick={() => onSelect(collection)}>
          <span className="fl-list-text fl-discover-collection-name">
            <span>{collection.title}</span>
            {preview ? null : <small className="fl-muted-small">{collectionMetadata(collection)}</small>}
          </span>
          <ChevronRight size={16} aria-hidden />
        </button>
      </li>
    ))}
  </ul>;
}

function FeaturedLists({ lists, onSelect, onBrowse }: {
  lists: PublicCollection[] | null | undefined; onSelect: (list: PublicCollection) => void; onBrowse?: () => void;
}) {
  return <section aria-label="Featured lists" aria-busy={lists === undefined} className="fl-discover-section">
    <div className="fl-discover-section-head">
      {onBrowse ? <h2>Featured lists</h2> : <h3>Featured lists</h3>}
      {onBrowse ? <button type="button" className="fl-text-button" aria-label="See all lists and reader prompts"
        onClick={onBrowse}>See all</button> : null}
    </div>
    {lists?.length ? <CollectionRows collections={lists} onSelect={onSelect} preview={Boolean(onBrowse)} />
      : lists === undefined ? <div className="fl-discover-featured-space" aria-hidden />
      : lists === null ? <p className="fl-muted-small" role="status">Featured lists are temporarily unavailable.</p> : null}
  </section>;
}

function BrowseSection({ title, books, onBook, onBrowse, showOwned, layout, showAudio, localAudio }: {
  title: string; books: DiscoveryBook[] | null | undefined; onBook: (id: number) => void; onBrowse: () => void;
  layout: BookLayout;
  showAudio?: boolean;
  localAudio?: ReadonlySet<number>;
  showOwned?: boolean;
}) {
  return (
    <section aria-label={title} className="fl-discover-section">
      <div className="fl-discover-section-head">
        <h2>{title}</h2>

        <button type="button" className="fl-text-button" aria-label={`See all ${title}`} onClick={onBrowse}>See all</button>
      </div>
      {books?.length ? <BookResults books={books} onBook={onBook} layout={layout} showOwned={showOwned} showAudio={showAudio} localAudio={localAudio} /> : null}
    </section>
  );
}

function InLibraryBadge() {
  return <span className="fl-discover-owned-badge" aria-hidden><Check size={13} strokeWidth={2.5} /></span>;
}

function CatalogArtwork({ src, owned }: { src: string; owned: boolean }) {
  const [ratio, setRatio] = useState<number>();
  return (
    <span className="fl-cover-art" data-loaded={ratio ? "" : undefined}
      style={{ "--catalog-art-ratio": ratio } as CSSProperties}>
      {/* The catalog supplies an HTTPS image from Hardcover's asset host. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
        style={{ opacity: ratio ? 1 : 0 }}
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
          if (naturalWidth && naturalHeight) setRatio(naturalWidth / naturalHeight);
        }}
        onError={() => setRatio(undefined)} />
      {ratio && owned ? <InLibraryBadge /> : null}
    </span>
  );
}

function CatalogCover({ book, small, owned = false, showArtwork = true }: {
  book: DiscoveryBook; small?: boolean; owned?: boolean; showArtwork?: boolean;
}) {
  const cloth = `var(--cloth-${book.id % 4 + 1})`;
  return (
    <span aria-hidden className={small ? "fl-list-cover" : "fl-cover fl-discover-art-cover"}
      style={{ backgroundColor: `var(--catalog-cover-background, ${cloth})` }}>
      {small ? null : <>
        <span className="fl-cover-series">{book.author}</span>
        <span className="fl-cover-title">{book.title}</span>
        <span className="fl-cover-rule" />
      </>}
      {owned ? <InLibraryBadge /> : null}
      {showArtwork && book.coverUrl ? <CatalogArtwork key={book.coverUrl} src={book.coverUrl} owned={owned} /> : null}
    </span>
  );
}

function bookResultId(book: Partial<CatalogCard> & { id: number }) {
  return book.listEntryId ?? book.id;
}

function BookResults({ books, onBook, layout, showDate = false, showMetadata = false, showOwned = true, showArtwork, showAudio, localAudio }: {
  books: (DiscoveryBook & Partial<CatalogCard>)[]; onBook: (id: number) => void;
  layout: BookLayout;
  showDate?: boolean; showMetadata?: boolean; showOwned?: boolean; showArtwork?: boolean;
  showAudio?: boolean; localAudio?: ReadonlySet<number>;
}) {
  const list = layout === "list";
  return (
    <ul className={list ? "fl-list fl-discover-list" : "fl-discover-grid"}>
      {books.map((book) => <li key={bookResultId(book)}>
        <button type="button" className={list ? "fl-list-book fl-discover-row" : "fl-discover-tile"}
          data-catalog-book={book.id} onClick={() => onBook(book.id)}>
          <CatalogCover book={book} small={list} owned={!list && showOwned && book.owned} showArtwork={showArtwork} />
          <span className={list ? "fl-list-text" : "fl-discover-tile-text"}>
            <span className={list ? "fl-list-title" : "fl-discover-title"}>{book.title}</span>
            <small className="fl-muted-small">{book.author}</small>
            {book.listPosition !== undefined ? <small className="fl-muted-small">#{book.listPosition} in list</small> : null}
            {book.recommendations !== undefined ? <small className="fl-muted-small">
              {book.recommendations.toLocaleString()} {book.recommendations === 1 ? "recommendation" : "recommendations"}
            </small> : null}
            {showDate && book.ebookDate ? <small className="fl-muted-small">{dates.format(new Date(book.ebookDate + "T00:00:00Z"))}</small> : null}
            {showMetadata ? <ExploreBookMetadata book={book} /> : null}
            {showAudio && book.audioEdition ? <small className="fl-muted-small">{localAudio?.has(book.id) ? "In audio library" : "Audiobook edition"}</small> : null}
            {showOwned && book.owned ? <small className={list ? "fl-muted-small" : "sr-only"}>In library</small> : null}
          </span>
          {list ? <ChevronRight className="fl-list-chevron" size={16} aria-hidden /> : null}
        </button>
      </li>)}
    </ul>
  );
}

function ExploreBookMetadata({ book }: { book: Partial<CatalogCard> }) {
  const parts = [
    book.publishedYear,
    book.catalogPages ? `${book.catalogPages} pages` : null,
    book.rating && book.ratingsCount ? `${book.rating.toFixed(1)} stars (${book.ratingsCount.toLocaleString()})` : null,
  ].filter(Boolean);
  return parts.length ? <small className="fl-muted-small">{parts.join(" · ")}</small> : null;
}

function BookDetails({ book, saved, saving, offline, notice, onSave, canRequest, onFind, onFindAudio, onSeries, onTag, recordings, canListen, onListen }: {
  book: CatalogBook; saved: boolean; saving: boolean; offline: boolean; notice: string;
  canRequest: boolean;
  onSave: () => void; onFind?: (book: BookSuggestion, opener: HTMLButtonElement) => void; onSeries: (id: number) => void;
  onTag: (tag: ExploreTag) => void;
  onFindAudio?: (book: BookSuggestion, opener: HTMLButtonElement) => void;
  recordings: readonly Audiobook[];
  canListen: (book: Audiobook) => boolean;
  onListen: (id: string) => void;
}) {
  const [requestState, setRequestState] = useState<"idle" | "sending" | "sent">("idle");
  const [requestError, setRequestError] = useState("");

  async function requestBook() {
    setRequestState("sending");
    setRequestError("");
    try {
      await getJson("/api/book-requests", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", catalogBookId: book.id }),
      });
      setRequestState("sent");
    } catch (failure) {
      setRequestError(failure instanceof Error ? failure.message : "Couldn’t request this book.");
      setRequestState("idle");
    }
  }

  return (
    <article className="fl-discover-detail">
      <div className="fl-discover-book-head">
        <CatalogCover book={book} owned={book.owned} showArtwork={!offline} />
        <div>
          <h2>{book.title}</h2>
          <p>{book.authors.join(", ")}</p>
          <dl>
            {book.originalDate ? <><dt>First published</dt><dd>{dates.format(new Date(book.originalDate + "T00:00:00Z"))}</dd></> : null}
            {book.ebookDate ? <><dt>English ebook release</dt><dd>{dates.format(new Date(book.ebookDate + "T00:00:00Z"))}</dd></> : null}
          </dl>
          {book.owned ? <p className="fl-muted-small">In library</p> : null}
          {book.audioEdition ? <p className="fl-muted-small">{book.audioEdition.duration
            ? `Audiobook edition · ${Math.round(book.audioEdition.duration / 60)} min` : "Audiobook edition"}</p> : null}
        </div>
      </div>
      <div className="fl-discover-actions">
        {recordings.map((recording) => <button type="button" className="fl-primary" key={recording.id}
          disabled={!canListen(recording)} onClick={() => onListen(recording.id)}>
          {recordings.length === 1 ? "Listen in FireLight" : `Listen · ${recording.narrator ?? recording.title}`}
        </button>)}
        {onFind ? <button type="button" className="fl-primary" disabled={offline}
          onClick={(event) => onFind(book, event.currentTarget)}>Find releases</button> : null}
        {onFindAudio ? <button type="button" className="fl-primary" disabled={offline}
          onClick={(event) => onFindAudio(book, event.currentTarget)}>Find audiobook releases</button> : null}
        {canRequest && !book.owned ? <button type="button" className="fl-primary"
          disabled={offline || requestState !== "idle"} onClick={() => void requestBook()}>
          {requestState === "sent" ? "Book requested" : requestState === "sending" ? "Sending request…" : "Request book"}
        </button> : null}
        <button type="button" className="fl-chip" disabled={offline || saving} aria-pressed={saved}
          onClick={onSave}>{saving ? "Saving…" : saved ? "Remove from Saved" : "Save for later"}</button>
      </div>
      {notice ? <p role="alert">{notice}</p> : null}
      {requestError ? <p role="alert">{requestError}</p> : null}
      {requestState === "sent" ? <p role="status">Request sent to your administrator.</p> : null}
      {!offline && book.tags?.length ? <section aria-label="Explore by tag">
        <h3 className="fl-sheet-label">Explore by tag</h3>
        <div className="fl-explore-chips">
          {book.tags.map((tag) => <button type="button" className="fl-chip" key={tag.filter + tag.label}
            onClick={() => onTag(tag)}>{tag.label}</button>)}
        </div>
      </section> : null}
      {book.series.length ? (
        <section aria-label="Series">
          <h3 className="fl-sheet-label">Series</h3>
          <ul className="fl-discover-matches">
            {book.series.map((series) => <li key={series.id}>
              <button type="button" className="fl-suggestion-row" disabled={offline} onClick={() => onSeries(series.id)}>
                {series.name}{series.position === null ? "" : ` · Book ${series.position}`}<ChevronRight size={16} aria-hidden />
              </button>
            </li>)}
          </ul>
        </section>
      ) : null}
      {book.description ? <p className="fl-discover-description">{book.description}</p> : null}
    </article>
  );
}
