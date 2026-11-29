"use client";

import { ChevronRight, Search } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BookDiscovery, BookSuggestion, BookSuggestions } from "@/lib/book-suggestions.ts";
import type { BookDestination } from "@/lib/books/destination.ts";
import { api } from "@/lib/client/library-store.ts";
import { MAX_QUERY, MAX_SELECTION, type BookRelease, type QueueOutcome } from "@/lib/usenet.ts";
import { Sheet } from "./reader/sheet.tsx";
import { discoverUrl, type DiscoverFeed } from "@/lib/discover.ts";
import { BookDestinationPicker } from "./book-destination-picker.tsx";

const outcomesText: Record<QueueOutcome["status"], string> = {
  sent: "Sent to SABnzbd",
  rejected: "SABnzbd did not accept this release. Search again to retry.",
  unknown: "Check SABnzbd to confirm",
  expired: "Search again to send this release",
  assigned: "Already sent to the originally selected library",
};

async function request<T>(body: object, signal: AbortSignal, timeout: number): Promise<T> {
  const response = await api("/api/find-books", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }, timeout);
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(failure?.error);
  }
  return response.json() as Promise<T>;
}

function sizeText(size: number): string {
  const mb = size / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

export type SuggestionSeed = { id: string; title: string };

function suggestionQuery(book: BookSuggestion): string {
  const author = book.author.slice(0, 45).trim();
  return `${book.title.slice(0, MAX_QUERY - author.length - 1).trim()} ${author}`.trim();
}

export function FindBooks({ onClose, returnTo, seed, discover, initialBook, onBrowse, shared }: {
  onClose: () => void; returnTo: () => HTMLElement | null; seed?: SuggestionSeed; discover: boolean;
  initialBook?: BookSuggestion;
  onBrowse?: (feed: DiscoverFeed) => void;
  shared: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [suggesting, setSuggesting] = useState(Boolean(seed));
  const [suggestions, setSuggestions] = useState<BookSuggestions | null>();
  const [discovery, setDiscovery] = useState<BookDiscovery | null>();
  const initialQuery = initialBook ? suggestionQuery(initialBook) : "";
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<BookRelease[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [destination, setDestination] = useState<BookDestination>("private");
  const [receipts, setReceipts] = useState<Record<string, QueueOutcome["status"]>>({});
  const [busy, setBusy] = useState<"search" | "send" | null>(null);
  const [error, setError] = useState("");

  useEffect(() => () => active.current?.abort(), []);
  const browse = discover && !seed && !initialBook;
  useEffect(() => {
    if (!browse) return;
    const controller = new AbortController();
    api("/api/find-books/discovery", { signal: controller.signal }, 14_000)
      .then(async (response) => {
        if (!response.ok) throw new Error("Couldn’t load book discovery");
        const result = await response.json() as BookDiscovery;
        if (!controller.signal.aborted) setDiscovery(result);
      })
      .catch(() => { if (!controller.signal.aborted) setDiscovery(null); });
    return () => controller.abort();
  }, [browse]);

  const seedId = seed?.id;
  useEffect(() => {
    if (!seedId) return;
    const controller = new AbortController();
    api(`/api/books/${encodeURIComponent(seedId)}/suggestions`, { signal: controller.signal }, 14_000)
      .then(async (response) => {
        if (!response.ok) throw new Error("Couldn’t load suggestions");
        const result = await response.json() as BookSuggestions;
        if (!controller.signal.aborted) setSuggestions(result);
      })
      .catch(() => { if (!controller.signal.aborted) setSuggestions(null); });
    return () => controller.abort();
  }, [seedId]);

  const close = () => {
    if (busy !== "send") onClose();
  };

  async function search(value: string, control?: HTMLElement) {
    const wanted = value.trim();
    if (!wanted || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    // Move focus inside the sheet so its focus trap does not reopen the phone keyboard.
    control?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    setBusy("search");
    setError("");
    setResults(null);
    setSelected([]);
    try {
      const found = await request<{ results: BookRelease[] }>({ query: wanted }, controller.signal, 35_000);
      if (!controller.signal.aborted) setResults(found.results);
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message || "Couldn’t search for books. Check your connection and try again.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(null);
      }
    }
  }

  const startInitialSearch = useEffectEvent((value: string) => { void search(value); });
  useEffect(() => {
    if (!initialQuery) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) startInitialSearch(initialQuery); });
    return () => { cancelled = true; };
  }, [initialQuery]);

  function changeQuery(value: string) {
    if (busy === "search") {
      active.current?.abort();
      active.current = null;
      setBusy(null);
    }
    setQuery(value);
    setResults(null);
    setSelected([]);
    setError("");
  }

  function openSuggestion(book: BookSuggestion, control: HTMLElement) {
    const value = suggestionQuery(book);
    setQuery(value);
    setSuggesting(false);
    void search(value, control);
  }

  async function send() {
    if (!selected.length || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("send");
    setError("");
    try {
      const response = await request<{ outcomes: QueueOutcome[] }>({ ids: selected, destination }, controller.signal, 16_000);
      if (!controller.signal.aborted) {
        setReceipts((current) => ({ ...current, ...Object.fromEntries(response.outcomes.map(({ id, status }) => [id, status])) }));
        setSelected([]);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message || "Couldn’t confirm the send. Check SABnzbd before sending again.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  const heading = suggesting ? "More like this" : "Find books";
  return (
    <Sheet label={heading} dim fitVisibleViewport className="fl-find-sheet" backdropClassName="fl-find-backdrop"
      onClose={close} initial={() => suggesting || initialQuery || window.matchMedia("(pointer: coarse)").matches ? null : field.current}
      returnTo={returnTo}>
      <div className="fl-sheet-head">
        <h2>{heading}</h2>
        <button type="button" className="fl-sheet-done" aria-disabled={busy === "send" || undefined} onClick={close}>Close</button>
      </div>
      {suggesting && seed ? (
        <Suggestions seed={seed} results={suggestions} onOpen={openSuggestion} />
      ) : (
        <>
          <form className="fl-find-form" onSubmit={(event) => {
            event.preventDefault();
            void search(query, event.currentTarget);
          }}>
            <div className="fl-search">
              <Search className="fl-search-icon" size={16} strokeWidth={1.75} aria-hidden />
              <input ref={field} type="search" aria-label="Title or author" placeholder="Title or author" value={query}
                maxLength={MAX_QUERY} enterKeyHint="search" autoComplete="off" readOnly={busy === "send"}
                onChange={(event) => changeQuery(event.target.value)} />
            </div>
            <button type="submit" className="fl-primary" disabled={!query.trim() || busy !== null}>Search</button>
          </form>
          {seed ? <button type="button" className="fl-text-button fl-suggestions-back" disabled={busy !== null} onClick={(event) => {
            event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
            setSuggesting(true);
          }}>Back to suggestions</button> : null}
          {browse && !query.trim() ? <Discovery results={discovery} onOpen={openSuggestion} onBrowse={onBrowse} /> : null}
          {busy === "search" ? <p className="fl-muted-small" role="status">Searching NZBHydra2…</p> : null}
          {error ? <p className="fl-find-error" role="alert">{error}</p> : null}
          {results?.length === 0 ? <p className="fl-muted-small" role="status">No ebook releases found.</p> : null}
          {results?.length ? (
            <>
              <ul className="fl-find-results" aria-label="Ebook releases">
                {results.map((release) => {
                  const checked = selected.includes(release.id);
                  const receipt = receipts[release.id];
                  const detail = [release.format, release.size && sizeText(release.size)].filter(Boolean).join(" · ");
                  return (
                    <li key={release.id}>
                      <label className="fl-find-release fl-prompt-check">
                        <input type="checkbox" aria-label={release.title} checked={checked}
                          disabled={busy !== null || Boolean(receipt) || (!checked && selected.length >= MAX_SELECTION)}
                          onChange={() => setSelected((current) => checked
                            ? current.filter((id) => id !== release.id)
                            : [...current, release.id])} />
                        <span className="fl-find-release-text">
                          <span>{release.title}</span>
                          {detail ? <small className="fl-muted-small">{detail}</small> : null}
                          {receipt ? <small className="fl-muted-small" role="status">{outcomesText[receipt]}</small> : null}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div className="fl-find-actions fl-find-destination">
                <BookDestinationPicker value={destination} onChange={setDestination} shared={shared} disabled={busy !== null} />
                <button type="button" className="fl-primary" disabled={!selected.length || busy !== null} onClick={() => void send()}>
                  {busy === "send" ? "Sending…" : selected.length > 1 ? `Send ${selected.length} to SABnzbd` : "Send to SABnzbd"}
                </button>
                {selected.length >= MAX_SELECTION ? <small className="fl-muted-small">Send up to {MAX_SELECTION} at a time.</small> : null}
              </div>
            </>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

type OpenSuggestion = (book: BookSuggestion, control: HTMLElement) => void;

function Discovery({ results, onOpen, onBrowse }: {
  results: BookDiscovery | null | undefined; onOpen: OpenSuggestion; onBrowse?: (feed: DiscoverFeed) => void;
}) {
  if (results === undefined) return <p className="fl-muted-small" role="status">Loading books to browse…</p>;
  if (!results || (results.trending === null && results.recent === null)) {
    return <p className="fl-muted-small" role="status">Book discovery is unavailable. You can still search.</p>;
  }
  if (!results.trending?.length && !results.recent?.length) {
    return <p className="fl-muted-small" role="status">No books to browse right now.</p>;
  }
  return (
    <div className="fl-find-results">
      <SuggestionGroup title="Trending" books={results.trending} onOpen={onOpen} feed="month" onBrowse={onBrowse} />
      <SuggestionGroup title="New books" books={results.recent} onOpen={onOpen} feed="30" onBrowse={onBrowse} />
    </div>
  );
}

function SuggestionGroup({ title, books, onOpen, feed, onBrowse }: {
  title: string; books: BookSuggestion[] | null; onOpen: OpenSuggestion; feed?: DiscoverFeed; onBrowse?: (feed: DiscoverFeed) => void;
}) {
  if (!books?.length) return null;
  return (
    <section className="fl-suggestion-group" aria-label={title}>
      <div className="fl-discover-section-head">
        <h3 className="fl-sheet-label">{title}</h3>
        {feed && onBrowse ? (
          <a className="fl-text-button" href={discoverUrl({ view: { tab: "feed", feed } })} aria-label={`See all ${title}`}
            onClick={(event) => { event.preventDefault(); onBrowse(feed); }}>See all</a>
        ) : null}
      </div>
      <ul>
        {books.map((book) => <li key={book.id}><SuggestionRow book={book} onOpen={onOpen} /></li>)}
      </ul>
    </section>
  );
}

function Suggestions({ seed, results, onOpen }: {
  seed: SuggestionSeed;
  results: BookSuggestions | null | undefined;
  onOpen: OpenSuggestion;
}) {
  const next = results?.next;
  return (
    <>
      <p className="fl-muted-small">
        {results?.book ? `${results.book.title} · ${results.book.author}` : seed.title}
      </p>
      {results === undefined ? <p className="fl-muted-small" role="status">Looking up books on Hardcover…</p> : null}
      {results === null ? <p className="fl-find-error" role="alert">Couldn’t load suggestions from Hardcover. Try again shortly.</p> : null}
      {results && !results.book ? <p className="fl-muted-small" role="status">Couldn’t match this book on Hardcover.</p> : null}
      {results?.book && !next && !results.similar.length ? (
        <p className="fl-muted-small" role="status">No new suggestions for this book.</p>
      ) : null}
      {next || results?.similar.length ? (
        <div className="fl-find-results">
          {next ? (
            <section className="fl-suggestion-group" aria-label="Next in series">
              <h3 className="fl-sheet-label">Next in series</h3>
              <SuggestionRow book={next} detail={`${next.series} · Book ${next.position}`} upcoming={next.upcoming} onOpen={onOpen} />
            </section>
          ) : null}
          <SuggestionGroup title="Similar books" books={results?.similar ?? null} onOpen={onOpen} />
        </div>
      ) : null}
    </>
  );
}

function SuggestionRow({ book, detail, upcoming, onOpen }: {
  book: BookSuggestion;
  detail?: string;
  upcoming?: boolean;
  onOpen: OpenSuggestion;
}) {
  const label = (
    <span className="fl-find-release-text">
      <span>{book.title}</span>
      <small className="fl-muted-small">{[book.author, detail, upcoming && "Not out yet"].filter(Boolean).join(" · ")}</small>
    </span>
  );
  return upcoming ? <div className="fl-suggestion-row">{label}</div> : (
    <button type="button" className="fl-suggestion-row" onClick={(event) => onOpen(book, event.currentTarget)}>
      {label}<ChevronRight size={16} strokeWidth={1.75} aria-hidden />
    </button>
  );
}
