"use client";

import { ChevronRight, Search } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AudiobookDownload } from "@/lib/audiobook-downloads.ts";
import type { BookDiscovery, BookSuggestion, BookSuggestions } from "@/lib/book-suggestions.ts";
import type { BookDestination } from "@/lib/books/destination.ts";
import { api } from "@/lib/client/library-store.ts";
import { bookReleaseQueries, MAX_BOOK_SEARCH_FIELD, MAX_QUERY, MAX_SELECTION, type BookRelease, type QueueOutcome } from "@/lib/usenet.ts";
import { Sheet } from "./reader/sheet.tsx";
import { discoverUrl, type DiscoverFeed } from "@/lib/discover.ts";
import { BookDestinationPicker } from "./book-destination-picker.tsx";

const outcomesText: Record<QueueOutcome["status"], string> = {
  sent: "Sent to SABnzbd",
  rejected: "SABnzbd did not accept this release. Search again to retry.",
  unknown: "Check SABnzbd to confirm",
  expired: "Search again to send this release",
  assigned: "Already sent to the originally selected library",
  active: "Already in audiobook downloads",
  ready: "Already in your library",
  audio_failed: "Download ended. Check Audiobook downloads, or search again to retry.",
};

async function request<T>(path: string, body: object, signal: AbortSignal, timeout: number): Promise<T> {
  const response = await api(path, {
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
export type SearchBook = Pick<BookSuggestion, "title" | "author"> & { hardcoverId?: number };

function searchBookBody({ title, author, hardcoverId }: SearchBook) {
  return { book: { title: title.slice(0, MAX_BOOK_SEARCH_FIELD), author: author.slice(0, MAX_BOOK_SEARCH_FIELD), hardcoverId } };
}

export function FindBooks({ onClose, returnTo, seed, discover, initialBook, onBrowse, shared, reviewDownload, audiobook, onListen }: {
  onClose: () => void; returnTo: () => HTMLElement | null; seed?: SuggestionSeed; discover: boolean;
  initialBook?: SearchBook;
  onBrowse?: (feed: DiscoverFeed) => void;
  shared: boolean;
  reviewDownload?: boolean;
  audiobook?: boolean;
  onListen?: (id: string) => Promise<boolean>;
}) {
  const field = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [suggesting, setSuggesting] = useState(Boolean(seed));
  const [suggestions, setSuggestions] = useState<BookSuggestions | null>();
  const [discovery, setDiscovery] = useState<BookDiscovery | null>();
  const initialTitle = initialBook?.title;
  const initialAuthor = initialBook?.author;
  const initialHardcoverId = initialBook?.hardcoverId;
  const endpoint = audiobook ? "/api/find-audiobooks" : "/api/find-books";
  const [jobs, setJobs] = useState<AudiobookDownload[]>([]);
  const [statusVersion, updateStatus] = useState(0);
  const [query, setQuery] = useState(() => initialBook ? bookReleaseQueries(initialBook.title, initialBook.author)[0] ?? "" : "");
  const [results, setResults] = useState<BookRelease[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [destination, setDestination] = useState<BookDestination>("private");
  const [receipts, setReceipts] = useState<Record<string, QueueOutcome["status"]>>({});
  const [busy, setBusy] = useState<"search" | "send" | null>(null);
  const [error, setError] = useState("");
  const [retryBook, setRetryBook] = useState<SearchBook>();

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!audiobook) return;
    const controller = new AbortController();
    let inFlight = false;
    const refresh = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const response = await api(endpoint, { signal: controller.signal }, 5000);
        if (response.ok) {
          const body = await response.json() as { jobs: AudiobookDownload[] };
          if (!controller.signal.aborted) setJobs(body.jobs);
        }
      } catch { /* Leave the last status visible while offline. */ }
      finally { inFlight = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [audiobook, endpoint, statusVersion]);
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

  async function search(body: { query: string } | { book: SearchBook }, control?: HTMLElement) {
    if (active.current || ("query" in body && !body.query.trim())) return;
    const controller = new AbortController();
    active.current = controller;
    // Move focus inside the sheet so its focus trap does not reopen the phone keyboard.
    control?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    setBusy("search");
    setError("");
    setRetryBook(undefined);
    setResults(null);
    setSelected([]);
    if (audiobook) setReceipts({});
    try {
      const found = await request<{ results: BookRelease[]; query: string }>(endpoint, body, controller.signal, 35_000);
      if (!controller.signal.aborted) {
        setResults(found.results);
        if ("book" in body) setQuery(found.query);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        if ("book" in body) setRetryBook(body.book);
        setError((failure as Error).message || "Couldn’t search for books. Check your connection and try again.");
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(null);
      }
    }
  }

  const startInitialSearch = useEffectEvent((book: SearchBook) => { void search(searchBookBody(book)); });
  useEffect(() => {
    if (!initialTitle || initialAuthor === undefined) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) startInitialSearch({ title: initialTitle, author: initialAuthor, hardcoverId: initialHardcoverId }); });
    return () => { cancelled = true; };
  }, [initialTitle, initialAuthor, initialHardcoverId]);

  function changeQuery(value: string) {
    if (busy === "search") {
      active.current?.abort();
      active.current = null;
      setBusy(null);
    }
    setQuery(value);
    setRetryBook(undefined);
    setResults(null);
    setSelected([]);
    setError("");
  }

  function openSuggestion(book: BookSuggestion, control: HTMLElement) {
    const body = searchBookBody(book);
    setQuery(bookReleaseQueries(body.book.title, body.book.author)[0] ?? "");
    setSuggesting(false);
    void search(body, control);
  }

  async function send() {
    if (!selected.length || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy("send");
    setError("");
    try {
      const body = audiobook ? { id: selected[0] } : { ids: selected, destination };
      const response = await request<{ outcomes: QueueOutcome[] }>(endpoint, body, controller.signal, 16_000);
      if (!controller.signal.aborted) {
        setReceipts((current) => ({ ...current, ...Object.fromEntries(response.outcomes.map(({ id, status }) => [id, status])) }));
        setSelected([]);
        if (audiobook) updateStatus((version) => version + 1);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message || "Couldn’t confirm the send. Check SABnzbd before sending again.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  const heading = audiobook ? "Find audiobooks" : suggesting ? "More like this" : "Find books";
  return (
    <Sheet label={heading} dim fitVisibleViewport className="fl-find-sheet" backdropClassName="fl-find-backdrop"
      onClose={close} initial={() => suggesting || initialBook || window.matchMedia("(pointer: coarse)").matches ? null : field.current}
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
            void search(retryBook ? searchBookBody(retryBook) : { query }, event.currentTarget);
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
          {results?.length === 0 ? <p className="fl-muted-small" role="status">{audiobook ? "No M4B audiobook releases found." : "No ebook releases found."}</p> : null}
          {results?.length ? (
            <>
              <ul className="fl-find-results" aria-label={audiobook ? "Audiobook releases" : "Ebook releases"}>
                {results.map((release) => {
                  const checked = selected.includes(release.id);
                  const receipt = receipts[release.id];
                  const detail = [release.format, release.size && sizeText(release.size)].filter(Boolean).join(" · ");
                  return (
                    <li key={release.id}>
                      <label className="fl-find-release fl-prompt-check">
                        <input type={audiobook ? "radio" : "checkbox"} name={audiobook ? "audiobook-release" : undefined}
                          aria-label={release.title} checked={checked}
                          disabled={busy !== null || Boolean(receipt) || (!audiobook && !checked && selected.length >= MAX_SELECTION)}
                          onChange={() => setSelected((current) => audiobook ? [release.id]
                            : checked ? current.filter((id) => id !== release.id) : [...current, release.id])} />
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
                {audiobook ? <small className="fl-muted-small">Completed audiobooks are added to your library.</small>
                  : reviewDownload ? <small className="fl-muted-small">Downloads go to your Private library for review.</small> :
                  <BookDestinationPicker value={destination} onChange={setDestination} shared={shared} disabled={busy !== null} />}
                <button type="button" className="fl-primary" disabled={!selected.length || busy !== null} onClick={() => void send()}>
                  {busy === "send" ? "Sending…" : selected.length > 1 ? `Send ${selected.length} to SABnzbd` : "Send to SABnzbd"}
                </button>
                {selected.length >= MAX_SELECTION ? <small className="fl-muted-small">Send up to {MAX_SELECTION} at a time.</small> : null}
              </div>
            </>
          ) : null}
          {audiobook && jobs.length ? <AudiobookJobs jobs={jobs} onListen={onListen} /> : null}
        </>
      )}
    </Sheet>
  );
}

const jobStatus: Record<AudiobookDownload["status"], string> = {
  waiting: "Waiting for SABnzbd", importing: "Adding to FireLight", ready: "Ready to listen",
  held: "Needs attention", unknown: "Waiting for confirmation",
};

function AudiobookJobs({ jobs, onListen }: { jobs: AudiobookDownload[]; onListen?: (id: string) => Promise<boolean> }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  async function listen(id: string) {
    setOpening(true);
    setError(false);
    try {
      if (!await onListen?.(id)) setError(true);
    } finally {
      setOpening(false);
    }
  }
  return (
    <section aria-label="Audiobook downloads">
      <h3 className="fl-sheet-label">Audiobook downloads</h3>
      {error ? <p className="fl-find-error" role="alert">Couldn’t open this audiobook. Try again when the library is online.</p> : null}
      <ul className="fl-find-results" aria-live="polite">
        {jobs.map((job) => <li key={job.id} className="fl-find-release fl-find-job">
          <span className="fl-find-release-text">
            <span>{job.title}</span>
            <small className="fl-muted-small">{job.detail ?? jobStatus[job.status]}</small>
          </span>
          {onListen && job.audiobookId ? <button type="button" className="fl-text-button" aria-label={`Listen to ${job.title}`}
            aria-disabled={opening || undefined} onClick={() => { if (!opening) void listen(job.audiobookId!); }}>Listen</button> : null}
        </li>)}
      </ul>
    </section>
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
