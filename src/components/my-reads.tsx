"use client";

import { BookOpen, CalendarDays, Headphones, Plus } from "lucide-react";
import { useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { normalizeAuthor, normalizeTitle } from "@/lib/books/identity.ts";
import type { Audiobook } from "@/lib/audiobook.ts";
import { audioState, audiobookSnapshot, emptyAudiobookSnapshot, subscribeAudiobook } from "@/lib/client/audiobook.ts";
import { api, manifestAudiobooks, type Snapshot } from "@/lib/client/library-store.ts";
import { currentMyReads, emptyMyReads, queueMyReads, resetMyReadsProblem, subscribeMyReads } from "@/lib/client/my-reads.ts";
import { currentReading, finishedReadings, myReadsId, readingFields, resolveMyRead, today, type MyRead, type MyReadsChange, type Reading, type ReadingFields } from "@/lib/my-reads.ts";
import { finishedOf, progressOf } from "@/lib/reader/anchor.ts";
import { authorKey, matchesSearch, titleKey } from "@/lib/library/shelf-order.ts";
import { readPref, writePref } from "@/lib/client/preferences.ts";
import { BOOK_LAYOUTS, type BookLayout } from "./book-layout-toggle.tsx";
import { BrowseHeaderRow, BrowseSearch, MenuChoice, SortButton } from "./browse-header.tsx";
import type { ManifestBook } from "@/lib/library/queries.ts";
import { ReadingYear, ReadSuggestions, useTitleMatches } from "./my-reads-planning.tsx";
import { Prompt } from "./prompt.tsx";
import { Sheet } from "./reader/sheet.tsx";

export type ReadsFilter = "all" | "reading" | "read" | "want";
const READS_SORTS = ["Recent activity", "Date finished", "Rating", "Title", "Author"] as const;
type ReadsSort = typeof READS_SORTS[number];
type Panel =
  | { kind: "add" | "year" | "suggestions" }
  | { kind: "detail" | "link"; entryId: string }
  | { kind: "edit"; entryId: string; readingId: string };

function describeDate(date: string | null): string {
  return date ? new Date(date + "T00:00:00").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
}

function displayTitle(entry: MyRead, book?: ManifestBook, audio?: Audiobook): string {
  return entry.title || book?.title || audio?.title || (entry.audiobookId ? "Audiobook unavailable" : "Ebook unavailable");
}

function displayAuthor(entry: MyRead, book?: ManifestBook, audio?: Audiobook): string {
  return entry.author || book?.author || audio?.author || "";
}

function key(title: string, author: string): string {
  return normalizeTitle(title) + "|" + normalizeAuthor(author);
}

export function MyReads({ view, filter, onFilter, onOpen, onListen, onCatalog }: {
  view: Snapshot;
  filter: ReadsFilter;
  onFilter: (value: ReadsFilter) => void;
  onOpen: (bookId: string) => void;
  onListen: (id: string, restart?: boolean) => void;
  onCatalog?: (id: number) => void;
}) {
  const data = useSyncExternalStore(subscribeMyReads, currentMyReads, emptyMyReads);
  const audioShelf = useSyncExternalStore(subscribeAudiobook, audiobookSnapshot, emptyAudiobookSnapshot);
  const currentYear = Number(today().slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [layout, setLayout] = useState<BookLayout>(() => readPref("firelight.myReads.view", BOOK_LAYOUTS, "list"));
  const [sort, setSort] = useState<ReadsSort>(() => readPref("firelight.myReads.sort", READS_SORTS, "Recent activity"));
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const rereading = useRef(false);
  const closeTo = () => opener.current?.isConnected ? opener.current : addButton.current;
  const books = useMemo(() => {
    // Only the current manifest may supply a private source title or permission to open.
    const visible = new Map<string, { book: ManifestBook; story: boolean }>();
    for (const series of view.manifest?.series ?? []) {
      for (const book of series.books) {
        visible.set(book.id, { book, story: series.downloadUnit !== "book" });
      }
    }
    return visible;
  }, [view.manifest]);
  const online = view.phase !== "offline" && view.phase !== "unreachable" && view.phase !== "signed-out";
  const audioBooks = manifestAudiobooks(view.manifest);
  const audioById = new Map(audioBooks.map((book) => [book.id, book]));
  const audioByEbook = new Map(audioBooks.flatMap((book) => book.bookId ? [[book.bookId, book] as const] : []));
  const audioOf = (entry: MyRead) => (entry.audiobookId ? audioById.get(entry.audiobookId) : undefined) ??
    (entry.bookId ? audioByEbook.get(entry.bookId) : undefined);
  const canListen = (book: Audiobook) => online || Boolean(audioState(audioShelf, book).download);
  const active = data.entries.filter((entry) => !entry.removed &&
    (entry.title || (entry.bookId && books.has(entry.bookId)) || audioOf(entry)));
  const shown = active.flatMap((entry) => {
    const audio = audioOf(entry);
    const book = entry.bookId ? books.get(entry.bookId)?.book : undefined;
    const title = displayTitle(entry, book, audio);
    const author = displayAuthor(entry, book, audio);
    const reading = currentReading(entry);
    const status = !reading ? "want" : reading.read ? "read" : "reading";
    return (filter === "all" || status === filter) && matchesSearch(query, [title, author])
      ? [{ entry, audio, title, author, reading }] : [];
  }).sort((a, b) => {
    const activity = b.entry.changedAt.localeCompare(a.entry.changedAt);
    if (sort === "Date finished") return (b.reading?.finishedOn ?? "").localeCompare(a.reading?.finishedOn ?? "") || activity;
    if (sort === "Rating") return (b.reading?.stars ?? 0) - (a.reading?.stars ?? 0) || activity;
    if (sort === "Title") return titleKey(a.title).localeCompare(titleKey(b.title)) || activity;
    if (sort === "Author") return (authorKey(a.author, null) ?? "\uFFFF").localeCompare(authorKey(b.author, null) ?? "\uFFFF") || activity;
    return activity;
  });
  const selected = panel && "entryId" in panel ? resolveMyRead(data.entries, panel.entryId) : undefined;
  const selectedBook = selected?.bookId ? books.get(selected.bookId)?.book : undefined;
  const selectedAudio = selected ? audioOf(selected) : undefined;
  const selectedPlace = selectedAudio ? audioState(audioShelf, selectedAudio).place : null;
  const latestReading = selected ? currentReading(selected) : undefined;
  const canListenAgain = selectedAudio && canListen(selectedAudio) && latestReading?.read && latestReading.format === "audio"
    && (!selectedPlace || selectedPlace.seconds >= selectedAudio.duration * 0.98);
  const years = [...new Set([currentYear, ...Object.keys(data.goals).map(Number), ...data.entries.flatMap((entry) =>
    entry.readings.flatMap((reading) => !entry.removed && reading.read && reading.finishedOn && reading.finishedOn <= today()
      ? [Number(reading.finishedOn.slice(0, 4))] : []))])].sort((a, b) => b - a);
  const readingYear = panel?.kind === "year" ? data.entries.flatMap((entry) => {
    const title = displayTitle(entry, entry.bookId ? books.get(entry.bookId)?.book : undefined, audioOf(entry));
    return finishedReadings(entry, year).flatMap((reading) => reading.finishedOn ? [
      { id: reading.id, title, date: reading.finishedOn, stars: reading.stars },
    ] : []);
  }).sort((a, b) => b.date.localeCompare(a.date)) : [];
  const selectedReading = panel?.kind === "edit" ? selected?.readings.find((reading) => reading.id === panel.readingId) : undefined;
  const availableInLibrary = (book: ManifestBook) => !book.fileMissingSince && !view.shelf[book.id]?.removedAt && book.chapters.length > 0;
  const libraryMatches = (term: string) => [...books.values()].flatMap(({ book }) =>
    availableInLibrary(book) && normalizeTitle(book.title).includes(normalizeTitle(term)) ? [book] : []).slice(0, 5);
  const candidates = selected ? [...books.values()].map(({ book }) => book).filter(availableInLibrary) : [];
  const matches = new Set(candidates.filter((book) => selected && (
    key(book.title, book.author ?? "") === key(selected.title, selected.author)
    || !selected.author && normalizeTitle(book.title) === normalizeTitle(selected.title)
  )).map((book) => book.id));
  const openPanel = (next: Panel, element: HTMLElement) => {
    resetMyReadsProblem();
    setError(null);
    opener.current = element;
    setPanel(next);
  };
  const change = async (action: MyReadsChange): Promise<boolean> => {
    setError(null);
    try {
      await queueMyReads({ ...action, id: myReadsId(), at: new Date().toISOString() }, api);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "This reading could not be saved.");
      return false;
    }
  };
  const markRead = async (entry: MyRead, reading: Reading) => {
    await change({ kind: "edit", entryId: entry.id, readingId: reading.id, fields: { read: true, finishedOn: today() } });
  };
  const reread = async (entry: MyRead, audiobook?: Audiobook) => {
    const latest = resolveMyRead(currentMyReads().entries, entry.id);
    if (rereading.current || !latest || !currentReading(latest)?.read) return;
    rereading.current = true;
    try {
      const started = await change({ kind: "reading", entryId: entry.id, reading: {
        id: myReadsId(), ...readingFields(today()), ...(audiobook ? { format: "audio" } : {}),
      } });
      if (started && audiobook) { close(); onListen(audiobook.id, true); }
    } finally {
      rereading.current = false;
    }
  };
  const close = () => { setPanel(null); setError(null); };
  return (
    <div className="fl-app fl-my-reads">
      <header className="fl-top">
        <BrowseHeaderRow title="My Reads" search={<BrowseSearch label="Search My Reads" value={query} onChange={setQuery} />}
          layout={layout} onLayout={(next) => { setLayout(next); writePref("firelight.myReads.view", next); }}
          sort={<SortButton label={`Sort: ${sort}`} changed={sort !== "Recent activity"}>
            {READS_SORTS.map((choice) => <MenuChoice key={choice} label={choice} checked={sort === choice}
              onChoose={() => { setSort(choice); writePref("firelight.myReads.sort", choice); }} />)}
          </SortButton>} />
        <div className="fl-filter-row fl-my-reads-filters" role="group" aria-label="Reading status">
          <button type="button" className="fl-chip" aria-pressed={filter === "all"} onClick={() => onFilter("all")}>All</button>
          <button type="button" className="fl-chip" aria-pressed={filter === "reading"} onClick={() => onFilter("reading")}>In progress</button>
          <button type="button" className="fl-chip" aria-pressed={filter === "read"} onClick={() => onFilter("read")}>Finished</button>
          <button type="button" className="fl-chip" aria-pressed={filter === "want"} onClick={() => onFilter("want")}>Want to Read</button>
          <div className="fl-my-reads-tools">
            <button type="button" className="fl-text-button" onClick={(event) => openPanel({ kind: "year" }, event.currentTarget)}>
              <CalendarDays size={16} aria-hidden /> Reading year
            </button>
            <button ref={addButton} type="button" className="fl-primary" onClick={(event) => openPanel({ kind: "add" }, event.currentTarget)}>
              <Plus size={16} aria-hidden /> Add book
            </button>
          </div>
        </div>
      </header>
      <main className="fl-scroll fl-my-reads-list" aria-busy={!data.ready}>
        {filter === "want" && onCatalog && online ? <button type="button" className="fl-text-button"
          onClick={(event) => openPanel({ kind: "suggestions" }, event.currentTarget)}>Ideas for your next read</button> : null}
        {!data.ready ? <p className="fl-muted-small">Loading My Reads…</p>
          : !shown.length ? <p className="fl-muted-small">{filter === "want" && !query ? "Save a book from Discover or add one here to read later." : active.length ? "No books in this view." : "Start reading or listening to a library book, or add one from elsewhere."}</p> : null}
        <div className={layout === "grid" ? "fl-grid fl-shelf" : undefined}>
        {shown.map(({ entry, audio, title, author, reading }) => {
          const linked = entry.bookId ? books.get(entry.bookId) : undefined;
          const book = linked?.book;
          const place = book ? view.positions.get(book.id) ?? view.others.find((anchor) => anchor.book === book.id) ?? null : null;
          const listenPlace = audio ? audioState(audioShelf, audio).place : null;
          const listenPercent = audio && listenPlace ? Math.min(100, Math.floor(listenPlace.seconds / audio.duration * 100)) : null;
          const listening = reading?.format === "audio" || (audio && !book);
          const canOpen = book && availableInLibrary(book) && (online || Boolean(view.installed[book.id]) || view.local.has(book.id));
          const atEnd = reading && !reading.read && (listening
            ? listenPercent !== null && listenPercent >= 98
            : book && !linked.story && finishedOf(book, place));
          const mark = !reading ? "Want to Read" : reading.read
            ? [reading.finishedOn ? "Finished " + describeDate(reading.finishedOn) : listening ? "Listened" : "Read", reading.stars ? `${reading.stars}/5 stars` : ""].filter(Boolean).join(" · ")
            : listening ? listenPercent === null ? "Listening" : `${listenPercent}% listened`
              : book && place ? `${Math.round(progressOf(book, place) * 100)}%`
              : reading?.startedOn ? "Started " + describeDate(reading.startedOn) : "Reading";
          const description = book && audio ? "Ebook and audiobook" : audio ? "FireLight audiobook" : book ? "FireLight ebook"
            : entry.bookId ? "Ebook unavailable" : entry.catalogId ? "Hardcover" : "Added by you";
          if (layout === "grid") return (
            <button key={entry.id} type="button" className="fl-grid-book"
              onClick={(event) => openPanel({ kind: "detail", entryId: entry.id }, event.currentTarget)}>
              <span className="fl-cover" style={{ background: listening ? "var(--cloth-1)" : "var(--cloth-2)" }}>
                <span className="fl-cover-series">{author || (listening ? "Audiobook" : "Book")}</span>
                <span className="fl-cover-title">{title}</span>
                <span className="fl-cover-rule" />
              </span>
              <span className="fl-grid-meta">{description} · {mark}</span>
            </button>
          );
          return (
            <div className="fl-my-read-row" key={entry.id}>
              <span className="fl-list-cover" style={{ background: book ? "var(--cloth-2)" : "var(--cloth-3)" }} aria-hidden>{listening ? <Headphones size={20} strokeWidth={1.5} /> : <BookOpen size={20} strokeWidth={1.5} />}</span>
              <button type="button" className="fl-my-read-title" onClick={(event) => openPanel({ kind: "detail", entryId: entry.id }, event.currentTarget)}>
                <strong>{title}</strong>
                {author ? <span className="fl-muted-small">{author}</span> : null}
                <span className="fl-muted-small">{description} · {mark}</span>
              </button>
              <div className="fl-my-read-actions">
                {canOpen ? <button type="button" className="fl-text-button" aria-label={`${reading ? "Resume" : "Open"} ${title}`} onClick={() => onOpen(book.id)}>{reading ? "Resume" : "Open"}</button> : null}
                {audio && canListen(audio) ? <button type="button" className="fl-text-button" aria-label={`Listen to ${title}`}
                  onClick={() => onListen(audio.id)}>{listenPlace?.seconds ? "Resume audio" : "Listen"}</button> : null}
                {atEnd ? <button type="button" className="fl-text-button" aria-label={`Mark ${title} ${listening ? "listened" : "read"}`}
                  onClick={() => void markRead(entry, reading)}>{listening ? "Mark listened" : "Mark read"}</button> : null}
              </div>
            </div>
          );
        })}
        </div>
        {data.pending ? <p className="fl-muted-small" role="status">Changes saved on this device. Waiting to sync.</p> : null}
        {data.problem ? <p className="fl-my-reads-error" role="alert">{data.problem}</p> : null}
        {error && !panel ? <p className="fl-my-reads-error" role="alert">{error}</p> : null}
      </main>
      {panel?.kind === "add" ? (
        <ReadForm key="add" title="Add book" adding wanted={filter === "want"} canLookup={Boolean(onCatalog) && online}
          libraryMatches={libraryMatches} onClose={close} returnTo={closeTo} error={error}
          existing={(title, author) => active.find((entry) => {
            const book = entry.bookId ? books.get(entry.bookId)?.book : undefined;
            const audio = audioOf(entry);
            return key(displayTitle(entry, book, audio), displayAuthor(entry, book, audio)) === key(title, author)
              || !author && normalizeTitle(displayTitle(entry, book, audio)) === normalizeTitle(title);
          })}
          onExisting={(entry) => setPanel({ kind: "detail", entryId: entry.id })}
          onSave={async (title, author, fields, _changes, wanted, choice) => {
            const existing = choice && active.find((entry) =>
              ("catalogId" in choice && entry.catalogId === choice.catalogId) || ("bookId" in choice && entry.bookId === choice.bookId));
            if (existing && (wanted || existing.readings.length)) {
              setPanel({ kind: "detail", entryId: existing.id });
              return;
            }
            const details = { entryId: myReadsId(), title, author, ...choice };
            const action: MyReadsChange = wanted ? { kind: "plan", ...details }
              : { kind: "add", ...details, reading: { id: myReadsId(), ...fields } };
            if (await change(action)) {
              onFilter(wanted ? "want" : fields.read ? "read" : "reading");
              close();
            }
          }} />
      ) : null}
      {panel?.kind === "year" ? (
        <ReadingYear key={year} year={year} years={years} goals={data.goals} error={error} onYear={setYear} onClose={close}
          returnTo={closeTo} onGoal={(target) => change({ kind: "goal", year, target })}
          finished={readingYear.map((reading) => ({ ...reading, date: describeDate(reading.date) }))} />
      ) : null}
      {panel?.kind === "suggestions" && onCatalog ? (
        <ReadSuggestions onClose={close} returnTo={closeTo} onOpen={(id) => { close(); onCatalog(id); }} />
      ) : null}
      {panel?.kind === "detail" && selected ? (
        <Sheet label={displayTitle(selected, selectedBook, selectedAudio)} onClose={close} returnTo={closeTo} className="fl-my-reads-sheet">
          <div className="fl-my-reads-heading">
            <h2>{displayTitle(selected, selectedBook, selectedAudio)}</h2>
            <button type="button" className="fl-text-button" onClick={close}>Close</button>
          </div>
          {displayAuthor(selected, selectedBook, selectedAudio) ? <p className="fl-muted-small">{displayAuthor(selected, selectedBook, selectedAudio)}</p> : null}
          <div className="fl-my-reads-controls">
            {selectedBook && availableInLibrary(selectedBook) && (online || view.local.has(selectedBook.id)) ? (
              <button type="button" className="fl-primary" onClick={() => { close(); onOpen(selectedBook.id); }}>Open in FireLight</button>
            ) : null}
            {selectedAudio && canListen(selectedAudio) ? <button type="button" className="fl-primary"
              onClick={() => { close(); onListen(selectedAudio.id); }}>Listen in FireLight</button> : null}
            {!selected.readings.length ? <button type="button" className="fl-text-button" onClick={() =>
              void change({ kind: "start", entryId: selected.id, reading: { id: myReadsId(), ...readingFields(today()) } })
                .then((saved) => { if (saved) onFilter("reading"); })}>Start reading</button> : null}
            {selected.catalogId && onCatalog && online ? <button type="button" className="fl-text-button"
              onClick={() => { close(); onCatalog(selected.catalogId!); }}>View in Discover</button> : null}
            {canListenAgain ? <button type="button" className="fl-text-button"
              onClick={() => void reread(selected, selectedAudio)}>Listen again from start</button> : null}
            {!selected.bookId && candidates.length ? <button type="button" className="fl-text-button"
              onClick={() => setPanel({ kind: "link", entryId: selected.id })}>{matches.size ? "Match in Library" : "Link ebook"}</button> : null}
            {(selectedBook || !selectedAudio) && currentReading(selected)?.read ? <button type="button" className="fl-text-button" onClick={() => void reread(selected)}>Read again</button> : null}
            <button type="button" className="fl-text-button" onClick={() => setRemoving(true)}>Remove from My Reads</button>
          </div>
          {[...selected.readings].reverse().map((reading) => (
            <section key={reading.id} className="fl-my-reads-history">
              <strong>{reading.read ? reading.finishedOn ? "Finished " + describeDate(reading.finishedOn) : reading.format === "audio" ? "Listened" : "Read" : reading.startedOn ? "Started " + describeDate(reading.startedOn) : reading.format === "audio" ? "Listening" : "Reading"}</strong>
              {reading.stars ? <span aria-label={`${reading.stars} stars out of 5`}>{"★".repeat(reading.stars)}</span> : null}
              {reading.review ? <p>{reading.review}</p> : null}
              <div className="fl-my-reads-controls">
                {!reading.read ? <button type="button" className="fl-text-button" onClick={() => void markRead(selected, reading)}>{reading.format === "audio" ? "Mark listened" : "Mark read"}</button> : null}
                <button type="button" className="fl-text-button" onClick={() => setPanel({ kind: "edit", entryId: selected.id, readingId: reading.id })}>Edit reading</button>
              </div>
            </section>
          ))}
          {error ? <p className="fl-my-reads-error" role="alert">{error}</p> : null}
        </Sheet>
      ) : null}
      {panel?.kind === "edit" && selected && selectedReading ? (
        <ReadForm key={selectedReading.id} title="Edit reading" initial={selectedReading} error={error} returnTo={closeTo}
          onClose={() => setPanel({ kind: "detail", entryId: selected.id })}
          onSave={async (_, __, ___, changes) => {
            if (!Object.keys(changes).length || await change({ kind: "edit", entryId: selected.id, readingId: selectedReading.id, fields: changes })) {
              setPanel({ kind: "detail", entryId: selected.id });
            }
          }} />
      ) : null}
      {panel?.kind === "link" && selected ? (
        <LinkForm title={selected.title} candidates={candidates} matches={matches} entries={data.entries} error={error} returnTo={closeTo}
          onClose={() => setPanel({ kind: "detail", entryId: selected.id })}
          onLink={async (bookId, combineWith) => {
            if (await change({ kind: "link", entryId: selected.id, bookId, combineWith })) setPanel({ kind: "detail", entryId: selected.id });
          }} />
      ) : null}
      {removing && selected ? (
        <Prompt alert title="Remove from My Reads?" primary="Remove" secondary="Cancel" onSecondary={() => setRemoving(false)} onPrimary={() => {
          void change({ kind: "remove", entryId: selected.id }).then((saved) => {
            setRemoving(false);
            if (saved) close();
          });
        }}>
          This removes the entry from My Reads. Your ebook and saved place stay in FireLight.
        </Prompt>
      ) : null}
    </div>
  );
}

type ReadChoice = { catalogId: number } | { bookId: string };

function ReadForm({ title, adding, wanted, canLookup, libraryMatches, initial, error, onClose, returnTo, existing, onExisting, onSave }: {
  title: string;
  adding?: boolean;
  wanted?: boolean;
  canLookup?: boolean;
  libraryMatches?: (query: string) => ManifestBook[];
  initial?: ReadingFields;
  error: string | null;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
  existing?: (title: string, author: string) => MyRead | undefined;
  onExisting?: (entry: MyRead) => void;
  onSave: (title: string, author: string, fields: ReadingFields, changes: Partial<ReadingFields>, wanted: boolean, choice?: ReadChoice) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [author, setAuthor] = useState("");
  const [plan, setPlan] = useState(Boolean(wanted));
  const query = name.trim();
  const lookup = useTitleMatches(query, Boolean(adding && canLookup));
  const local = adding && query.length >= 2 ? libraryMatches?.(query) ?? [] : [];
  const [fields, setFields] = useState<ReadingFields>(() => initial
    ? { startedOn: initial.startedOn, read: initial.read, finishedOn: initial.finishedOn, stars: initial.stars, review: initial.review }
    : readingFields(today()));
  const baseline = useRef(fields);
  const initialPlan = useRef(plan);
  const [cancel, setCancel] = useState(false);
  const [duplicate, setDuplicate] = useState<MyRead | null>(null);
  const [saving, setSaving] = useState(false);
  const firstInput = useRef<HTMLInputElement>(null);
  const close = () => {
    if (saving) return;
    if (name || author || fields !== baseline.current || plan !== initialPlan.current) setCancel(true);
    else onClose();
  };
  const save = async (choice?: { title: string; author: string; identity: ReadChoice }) => {
    if (saving) return;
    setDuplicate(null);
    setSaving(true);
    try {
      const changed = Object.fromEntries(Object.entries(fields).filter(([field, value]) => baseline.current[field as keyof ReadingFields] !== value));
      await onSave(choice?.title ?? name.trim(), choice?.author ?? author.trim(), fields, changed, plan, choice?.identity);
    }
    finally { setSaving(false); }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const match = adding ? existing?.(name.trim(), author.trim()) : undefined;
    if (match) setDuplicate(match);
    else void save();
  };
  return (
    <>
      <Sheet label={title} onClose={close} returnTo={returnTo} initial={() => firstInput.current}
        className="fl-my-reads-sheet fl-my-reads-form" fitVisibleViewport>
        <div className="fl-my-reads-heading"><h2>{title}</h2><button type="button" className="fl-text-button" onClick={close}>Close</button></div>
        <form onSubmit={submit}>
          {adding ? <label>Title<input required maxLength={240} ref={firstInput} value={name}
            onChange={(event) => setName(event.target.value)} /></label> : null}
          <label>Status<select value={plan ? "want" : fields.read ? "read" : "reading"} onChange={(event) => {
            const read = event.target.value === "read";
            setPlan(event.target.value === "want");
            setFields((old) => ({ ...old, read, startedOn: adding && read ? null : old.startedOn, finishedOn: read ? old.finishedOn : null }));
          }}><option value="reading">Reading</option><option value="read">{adding ? "Already read" : "Read"}</option>
            {adding ? <option value="want">Want to Read</option> : null}</select></label>
          {adding && query.length >= 2 ? <div className="fl-read-lookup">
            {canLookup ? <p className="fl-muted-small" role="status">{!lookup ? "Searching Hardcover…"
              : lookup.unavailable ? "Hardcover is unavailable. You can still add the book manually."
              : !lookup.books.length ? "No Hardcover matches. You can still add the book manually." : "Hardcover matches"}</p> : null}
            {lookup?.books.length ? <ul className="fl-read-matches" aria-label="Hardcover matches">
              {lookup.books.map((book) => <li key={book.id}>
                <button className="fl-my-read-title" type="button" disabled={saving}
                  onClick={() => void save({ title: book.title.slice(0, 240), author: book.author.slice(0, 160), identity: { catalogId: book.id } })}>
                  <strong>{book.title}</strong><span className="fl-muted-small">{book.author}</span>
                </button>
              </li>)}
            </ul> : null}
            {local.length ? <><p className="fl-muted-small">In your Library</p><ul className="fl-read-matches" aria-label="Library matches">
              {local.map((book) => <li key={book.id}>
                <button className="fl-my-read-title" type="button" disabled={saving}
                  onClick={() => void save({ title: "", author: "", identity: { bookId: book.id } })}>
                  <strong>{book.title}</strong><span className="fl-muted-small">{book.author}</span>
                </button>
              </li>)}
            </ul></> : null}
          </div> : null}
          {adding ? <label>Author <span>Optional</span><input maxLength={160} value={author}
            onChange={(event) => setAuthor(event.target.value)} /></label> : null}
          {!plan ? <>
            {!adding || !fields.read ? <label>Start date <span>Optional</span><input type="date" value={fields.startedOn ?? ""}
              onChange={(e) => setFields((old) => ({ ...old, startedOn: e.target.value || null }))} /></label> : null}
            {fields.read ? <label>Finish date <span>Optional</span><input type="date" value={fields.finishedOn ?? ""}
              onChange={(e) => setFields((old) => ({ ...old, finishedOn: e.target.value || null }))} /></label> : null}
            <label>Your rating<select value={fields.stars ?? ""} onChange={(e) => setFields((old) => ({ ...old, stars: e.target.value ? Number(e.target.value) : null }))}>
              <option value="">Unrated</option>{[1, 2, 3, 4, 5].map((stars) => <option key={stars} value={stars}>{stars} {stars === 1 ? "star" : "stars"}</option>)}
            </select></label>
            <label>Review <span>Optional</span><textarea maxLength={4000} rows={3} value={fields.review}
              onChange={(e) => setFields((old) => ({ ...old, review: e.target.value }))} /></label>
          </> : null}
          {error ? <p className="fl-my-reads-error" role="alert">{error}</p> : null}
          <button type="submit" className="fl-primary" disabled={saving || Boolean(adding && !name.trim())}>{saving ? "Saving…" : "Save"}</button>
        </form>
      </Sheet>
      {cancel ? (
        <Prompt alert title="Discard these changes?" primary="Discard" secondary="Keep editing"
          onPrimary={onClose} onSecondary={() => setCancel(false)} />
      ) : duplicate ? (
        <Prompt title="This book may already be in My Reads" primary="Open entry" secondary="Keep editing"
          onPrimary={() => onExisting?.(duplicate)} onSecondary={() => setDuplicate(null)}
          extra={<button type="button" className="fl-text-button" onClick={() => void save()}>Add as a separate book</button>} />
      ) : null}
    </>
  );
}

function LinkForm({ title, candidates, matches, entries, error, onClose, returnTo, onLink }: {
  title: string;
  candidates: ManifestBook[];
  matches: Set<string>;
  entries: MyRead[];
  error: string | null;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
  onLink: (bookId: string, combineWith: string | null) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState("");
  const [saving, setSaving] = useState(false);
  const term = normalizeTitle(query);
  const results = candidates.filter((book) => !term || normalizeTitle(book.title + " " + (book.author ?? "")).includes(term))
    .sort((a, b) => Number(matches.has(b.id)) - Number(matches.has(a.id)) || a.title.localeCompare(b.title));
  const selected = candidates.find((book) => book.id === pick);
  const linked = entries.find((entry) => entry.bookId === pick);
  return (
    <Sheet label="Link ebook" onClose={() => { if (!saving) onClose(); }} returnTo={returnTo} className="fl-my-reads-sheet fl-my-reads-form" fitVisibleViewport>
      <div className="fl-my-reads-heading"><h2>Link ebook</h2><button type="button" className="fl-text-button" disabled={saving} onClick={onClose}>Close</button></div>
      <p className="fl-muted-small">{title}</p>
      <label>Find in Library<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPick(""); }} /></label>
      <label>Library book<select value={pick} onChange={(event) => setPick(event.target.value)}>
        <option value="">Choose a book</option>
        {results.map((book) => <option key={book.id} value={book.id}>{book.title}{book.author ? " · " + book.author : ""}</option>)}
      </select></label>
      {linked ? <p>This ebook is already in My Reads. Combining keeps the readings from both entries.</p> : null}
      {error ? <p className="fl-my-reads-error" role="alert">{error}</p> : null}
      <button type="button" className="fl-primary" disabled={!selected || saving} onClick={() => {
        if (!selected || saving) return;
        setSaving(true);
        void onLink(selected.id, linked?.id ?? null).finally(() => setSaving(false));
      }}>{linked ? "Combine entries" : "Link ebook"}</button>
    </Sheet>
  );
}
