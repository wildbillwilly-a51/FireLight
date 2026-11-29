"use client";

import { Check, ChevronDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import type { BookDiscovery, BookSuggestion, DiscoveryBook } from "@/lib/book-suggestions.ts";
import { DISCOVER_GENRES, DISCOVER_PAGE_SIZE, DISCOVER_PREVIEW_LIMIT, NPR_LIST_ID, collectionKind, discoverQuery, discoverUrl,
  type CatalogBook, type CatalogCard, type CatalogResults, type DiscoverFeed, type DiscoverGenre, type DiscoverKind,
  type DiscoverLocation, type DiscoverView, type PublicCollection } from "@/lib/discover.ts";
import { DEFAULT_EXPLORE, exploreFrom, exploreParams, type ExploreFilters, type ExploreTag } from "@/lib/explore.ts";
import { kvGet, kvSet } from "@/lib/client/idb.ts";
import { api } from "@/lib/client/library-store.ts";
import { readPref, writePref } from "@/lib/client/preferences.ts";
import { BOOK_LAYOUTS, BookLayoutToggle, type BookLayout } from "./book-layout-toggle.tsx";
import { ExploreSidebar, ExploreToolbar } from "./explore-filters.tsx";

const COMPACT_PREVIEW_SIZE = 4;
const SAVED_KEY = "discover.saved.v1";
const LAYOUT_KEY = "firelight.discover.view";
const DISCOVER_HOME = "/api/discover?home=yes";
const feedNames: Record<DiscoverFeed, string> = { week: "This week", month: "This month", "30": "Last 30 days", "90": "Last 90 days" };
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const searchLabels: Record<DiscoverKind, string> = {
  book: "Books", author: "Authors", series: "Series", list: "Lists", prompt: "Reader prompts",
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

function endpoint(view: DiscoverView, page = 1): string | null {
  if (view.tab === "home") return DISCOVER_HOME;
  if (view.tab === "saved") return null;
  const params = view.tab === "explore" ? exploreParams(view.filters) : new URLSearchParams();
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

export function Discover({ location, offline, onOpen, onBack, onLibrary, onFind }: {
  location: DiscoverLocation;
  offline: boolean;
  onOpen: (location: DiscoverLocation) => void;
  onBack: (fallback: DiscoverLocation) => void;
  onLibrary: () => void;
  onFind?: (book: BookSuggestion, opener: HTMLButtonElement) => void;
}) {
  const { view, bookId } = location;
  const key = discoverUrl({ view });
  const screen = discoverUrl(location);
  const [layout, setLayout] = useState<BookLayout>(() => readPref(LAYOUT_KEY, BOOK_LAYOUTS, "grid"));
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [featured, setFeatured] = useState<PublicCollection[] | null>();
  const [details, setDetails] = useState<Record<number, CatalogBook | "error">>({});
  const [saved, setSaved] = useState<CatalogBook[]>();
  const [savedError, setSavedError] = useState("");
  const [savedUnavailable, setSavedUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [previewSize, setPreviewSize] = useState(COMPACT_PREVIEW_SIZE);
  const [paging, setPaging] = useState<string | null>(null);
  const pages = useRef(new Map<string, AbortController>());
  const savedVersion = useRef(0);
  const savingNow = useRef(false);
  const scroller = useRef<HTMLElement>(null);
  const focusExploreResults = useRef(false);
  const positions = useRef(new Map<string, number>());
  const lastBook = useRef(new Map<string, number>());
  const lastCollection = useRef(new Map<string, string>());

  const entry = loaded[key];
  const detail = bookId ? details[bookId] : undefined;
  const savedBook = saved?.find((book) => book.id === bookId || (detail && detail !== "error" && book.id === detail.id));
  const selected = detail && detail !== "error" ? detail : savedBook;
  const url = endpoint(view);
  const viewingSaved = view.tab === "saved";
  const count = sizes[key] ?? DISCOVER_PAGE_SIZE;
  const home = entry?.home;
  const showFeatured = !offline && !bookId && (view.tab === "home" || (view.tab === "collections" && view.kind === "list"));
  const collectionResults = view.tab === "collections" || view.tab === "collection" ||
    (view.tab === "search" && collectionKind(view.kind) !== null);
  const recheckCollection = view.tab === "collection";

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
    main.scrollTop = positions.current.get(screen) ?? 0;
    const previous = lastBook.current.get(screen);
    if (bookId || focusExploreResults.current) main.focus({ preventScroll: true });
    else if (previous) main.querySelector<HTMLButtonElement>(`button[data-catalog-book="${previous}"]`)?.focus({ preventScroll: true });
    else {
      const collection = lastCollection.current.get(screen);
      if (collection) main.querySelector<HTMLButtonElement>(`button[data-catalog-collection="${collection}"]`)?.focus({ preventScroll: true });
    }
    focusExploreResults.current = false;
  }, [screen, bookId]);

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
    const request = url === DISCOVER_HOME
      ? getJson<BookDiscovery>(url, { signal: controller.signal }).then((home) => store({ home, page: 1 }))
      : getJson<CatalogResults>(url, { signal: controller.signal }).then((results) => store({ results, page: 1 }));
    void request.catch((error: unknown) => store({ page: 1, error: error instanceof Error ? error.message : "Couldn’t load Discover." }));
    return () => controller.abort();
  }, [url, key, entry, bookId, offline]);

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
    const path = endpoint(view, nextPage);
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
      await kvSet(SAVED_KEY, books).catch(() => undefined);
    } catch (error) {
      setSavedError(error instanceof Error ? error.message : "Couldn’t update Saved.");
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  }

  function browse(next: DiscoverView) {
    if (discoverUrl({ view: next }) === screen) return;
    onOpen({ view: next });
  }

  function exploreTag(tag: ExploreTag) {
    const filters = exploreFrom(new URLSearchParams([[tag.filter, tag.label]]));
    if (filters) browse({ tab: "explore", filters });
  }

  function applyExploreFilters(filters: ExploreFilters) {
    const next = { tab: "explore", filters } as const;
    if (discoverUrl({ view: next }) === screen) return;
    focusExploreResults.current = true;
    browse(next);
  }

  const openBook = (id: number) => {
    setSavedError("");
    lastBook.current.set(key, id);
    onOpen({ view, bookId: id });
  };
  const results = entry?.results;
  const items = viewingSaved ? saved ?? [] : results?.books ?? [];
  const subjects = results?.subjects ?? [];
  const collections = results?.collections ?? [];
  const available = items.length + subjects.length + collections.length;
  const collection = results?.collection;
  const showLayout = (view.tab !== "search" || view.kind === "book") && view.tab !== "collections";
  const directoryTitle = view.tab === "collections" ? (view.kind === "list" ? "Popular lists" : "Most answered prompts") : null;
  const searchKey = view.tab === "search" || view.tab === "collections" ? key : "catalog";
  const openCollection = ({ id, kind }: PublicCollection) => {
    lastCollection.current.set(key, `${kind}:${id}`);
    browse({ tab: "collection", id, kind });
  };
  const feed = view.tab === "feed" ? view.feed : null;
  const heading = feed ? (feed === "week" || feed === "month" ? "Trending" : "New books")
    : view.tab === "search" ? "Catalog results"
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
  const layoutToggle = <BookLayoutToggle layout={layout} gridLabel="Cover view" onChange={(next) => {
    setLayout(next);
    writePref(LAYOUT_KEY, next);
  }} />;

  return (
    <div className="fl-app">
      <header className="fl-top">
        <div className="fl-top-row">
          <button type="button" className="fl-text-button fl-back" onClick={onLibrary}><ChevronLeft size={20} aria-hidden /> Library</button>
          <h1>Discover</h1>
          <span className="fl-grow" />
          {view.tab !== "home" || bookId ? <button type="button" className="fl-text-button fl-discover-nav fl-discover-compact" onClick={() => browse({ tab: "home" })}>Browse</button> : null}
          {!viewingSaved || bookId ? <button type="button" className="fl-text-button fl-discover-nav fl-discover-compact" onClick={() => browse({ tab: "saved" })}>Saved</button> : null}
        </div>
        {!bookId && !offline && view.tab !== "explore" ? <CatalogSearch key={searchKey} initial={view} onSubmit={browse} /> : null}
      </header>
      <div className="fl-discover-body">
      <DiscoverNavigation view={view} onBrowse={browse} offline={offline} />
      {view.tab === "explore" && !offline && !bookId ? <ExploreSidebar key={`filters:${key}`} filters={view.filters}
        onApply={applyExploreFilters} /> : null}
      <main key={screen} ref={scroller} className="fl-scroll fl-discover" tabIndex={-1}
        onScroll={(event) => positions.current.set(screen, event.currentTarget.scrollTop)}>
        {bookId ? (
          <>
            <button type="button" className="fl-text-button fl-back" onClick={() => onBack({ view })}><ChevronLeft size={20} aria-hidden /> Back</button>
            {selected ? (
              <BookDetails book={selected} saved={Boolean(savedBook)} saving={saving} offline={offline} notice={savedError}
                onSave={() => void changeSaved(selected)} onFind={onFind}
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
        ) : view.tab === "home" ? (
          <>
            <GenreLinks onBrowse={browse} />
            <FeaturedLists lists={featured} onSelect={openCollection}
              onBrowse={() => browse({ tab: "collections", kind: "list" })} />
            {!entry ? <p role="status">Loading books…</p> : null}
            {entry?.error || (entry?.home?.trending === null && entry.home.recent === null) ? (
              <p role="status">Couldn’t load selections. You can still search the catalog.</p>
            ) : null}
            <BrowseSection title="Trending" books={home?.trending?.slice(0, previewSize)} layout={layout} action={layoutToggle}
              onBook={openBook} onBrowse={() => browse({ tab: "feed", feed: "month" })} />
            <BrowseSection title="New books" books={home?.recent?.slice(0, previewSize)} layout={layout}
              onBook={openBook} onBrowse={() => browse({ tab: "feed", feed: "30" })} />
            {saved?.length ? <BrowseSection title="Saved" books={saved.slice(0, 4)} layout={layout}
              onBook={openBook} onBrowse={() => browse({ tab: "saved" })} showOwned={false} /> : null}
          </>
        ) : (
          <>
            {view.tab === "collection" ? <button type="button" className="fl-text-button fl-back"
              onClick={() => onBack({ view: { tab: "collections", kind: view.kind } })}><ChevronLeft size={20} aria-hidden /> Back</button> : null}
            <div className="fl-discover-section-head">
              <h2>{heading}</h2>
              {showLayout ? layoutToggle : null}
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
              : !saved.length ? <p>{offline ? "No saved books on this device." : "No saved books yet."}</p> : null)
              : !entry ? <p role="status">{collectionResults ? "Loading…" : "Loading books…"}</p>
              : results && !available ? <p>{view.tab === "explore" && results.more
                ? "No matches on this page. Load more or change filters."
                : results.more ? "No matches on this page." : collectionResults && view.tab !== "collection"
                  ? "No public collections found." : "No books found."}</p> : null}
            {items.length ? <BookResults books={items.slice(0, count)} onBook={openBook} layout={layout}
              showDate={feed === "30" || feed === "90"} showMetadata={view.tab === "explore"}
              showOwned={!viewingSaved} showArtwork={!offline} /> : null}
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
  { label: "Browse", location: { tab: "home" } },
  { label: "Explore", location: { tab: "explore", filters: DEFAULT_EXPLORE } },
  { label: "Trending", location: { tab: "feed", feed: "month" } },
  { label: "New books", location: { tab: "feed", feed: "30" } },
  { label: "Lists & prompts", location: { tab: "collections", kind: "list" } },
  { label: "Saved", location: { tab: "saved" } },
];

function DiscoverNavigation({ view, onBrowse, offline }: { view: DiscoverView; onBrowse: (view: DiscoverView) => void; offline: boolean }) {
  const section = view.tab === "genre" ? "Browse"
    : view.tab === "feed" ? (view.feed === "week" || view.feed === "month" ? "Trending" : "New books")
    : view.tab === "collection" || (view.tab === "search" && collectionKind(view.kind)) ? "Lists & prompts"
    : NAV_ITEMS.find(({ location }) => location.tab === view.tab)?.label;
  return <nav aria-label="Discover navigation" className="fl-discover-sidebar">
    {NAV_ITEMS.filter(({ location }) => !offline || location.tab === "saved").map(({ label, location }) =>
      <button type="button" key={label} className="fl-text-button" aria-current={section === label ? "page" : undefined}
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

function CatalogSearch({ initial, onSubmit }: { initial: DiscoverView; onSubmit: (view: DiscoverView) => void }) {
  const [query, setQuery] = useState(initial.tab === "search" ? initial.query : "");
  const [kind, setKind] = useState<DiscoverKind>(initial.tab === "search" || initial.tab === "collections" ? initial.kind : "book");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = discoverQuery(query);
    if (!text) return;
    event.currentTarget.querySelector("input")?.blur();
    onSubmit({ tab: "search", kind, query: text });
  }
  return (
    <form className="fl-discover-search" data-kind={kind} onSubmit={submit}>
      <div className="fl-search">
        <Search className="fl-search-icon" size={16} strokeWidth={1.75} aria-hidden />
        <input type="search" aria-label="Search catalog" placeholder="Search catalog" value={query} maxLength={120}
          enterKeyHint="search" onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="fl-discover-search-kind">
        <select aria-label="Search by" value={kind} onChange={(event) => setKind(event.target.value as DiscoverKind)}>
          {Object.entries(searchLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <ChevronDown size={16} aria-hidden />
      </div>
      <button type="submit" className="fl-primary" disabled={!query.trim()}>Search</button>
    </form>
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

function BrowseSection({ title, books, onBook, onBrowse, showOwned, layout, action }: {
  title: string; books: DiscoveryBook[] | null | undefined; onBook: (id: number) => void; onBrowse: () => void;
  layout: BookLayout;
  action?: ReactNode;
  showOwned?: boolean;
}) {
  return (
    <section aria-label={title} className="fl-discover-section">
      <div className="fl-discover-section-head">
        <h2>{title}</h2>
        <span className="fl-grow" />
        {action}
        <button type="button" className="fl-text-button" aria-label={`See all ${title}`} onClick={onBrowse}>See all</button>
      </div>
      {books?.length ? <BookResults books={books} onBook={onBook} layout={layout} showOwned={showOwned} /> : null}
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

function BookResults({ books, onBook, layout, showDate = false, showMetadata = false, showOwned = true, showArtwork }: {
  books: (DiscoveryBook & Partial<CatalogCard>)[]; onBook: (id: number) => void;
  layout: BookLayout;
  showDate?: boolean; showMetadata?: boolean; showOwned?: boolean; showArtwork?: boolean;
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

function BookDetails({ book, saved, saving, offline, notice, onSave, onFind, onSeries, onTag }: {
  book: CatalogBook; saved: boolean; saving: boolean; offline: boolean; notice: string;
  onSave: () => void; onFind?: (book: BookSuggestion, opener: HTMLButtonElement) => void; onSeries: (id: number) => void;
  onTag: (tag: ExploreTag) => void;
}) {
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
        </div>
      </div>
      <div className="fl-discover-actions">
        {onFind ? <button type="button" className="fl-primary" disabled={offline}
          onClick={(event) => onFind(book, event.currentTarget)}>Find releases</button> : null}
        <button type="button" className="fl-chip" disabled={offline || saving} aria-pressed={saved}
          onClick={onSave}>{saving ? "Saving…" : saved ? "Remove from Saved" : "Save for later"}</button>
      </div>
      {notice ? <p role="alert">{notice}</p> : null}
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
