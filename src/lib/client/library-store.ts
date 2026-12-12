// The device-side library: what is downloaded, where the reader is, and the
// sync loop with FireLight's server (docs/architecture.md "Offline and sync").

import type { ShelfEntry } from "../library/positions.ts";
import type { Audiobook } from "../audiobook.ts";
import { pendingAudiobook, removeAudioDownload, syncAudiobooks } from "./audiobook.ts";
import { pendingMyReads, syncMyReads } from "./my-reads.ts";
import type { ManagedReader } from "../accounts/reader-profile.ts";
import type { ManifestBook, ManifestSeries } from "../library/queries.ts";
import type { CollectionAction, CollectionCatalog, NamedCollection } from "../library/collections.ts";
import type { Anchor } from "../reader/anchor.ts";
import type { Bookmark } from "../reader/marks.ts";
import {
  cancelSignOut as cancelRecordedSignOut,
  completeSignOut,
  pageAccount,
  pageSignal,
  readerChanged,
  startSignOut,
  stopped,
  updateManagedPolicy,
} from "./account.ts";
import { device } from "./device.ts";
import {
  adoptBookmarks,
  adoptPositions,
  adoptShelf,
  allBookmarks,
  allPositions,
  chapterHashes,
  clearAllChapters,
  clearBookChapters,
  DatabaseClosed,
  deleteChapters,
  installBook,
  installCovers,
  kvGet,
  kvSet,
  outbox,
  putChapters,
  removeFromOutbox,
  saveBookmark,
  savePlace,
  saveShelf,
  uninstallBooks,
  type InstalledBook,
  type Shelf,
  type StoredChapter,
} from "./idb.ts";

export type ManifestSource = {
  id: string;
  kind: string;
  label: string;
  lastSyncAt: string | null;
  problem: string | null;
  held: number;
  /** Book files: files that are not in the library, and why. */
  notices?: string[];
};

export function manifestAudiobooks(manifest: Manifest | null | undefined): Audiobook[] {
  return manifest?.managed ? [] : manifest?.audiobooks ?? (manifest?.audiobook ? [manifest.audiobook] : []);
}

export type Manifest = {
  generatedAt: string;
  managed?: ManagedReader | null;
  source: { kind: string; lastSyncAt: string | null; problem: string | null };
  /** Each enabled source's status (phase 5; absent from an older cached manifest). */
  sources?: ManifestSource[];
  series: ManifestSeries[];
  audiobook?: Audiobook | null;
  audiobooks?: Audiobook[];
  audiobooksHeld?: string[];
  withdrawn?: string[];
  restorable?: Array<{ id: string; title: string; author: string | null }>;
  collections?: NamedCollection[];
};

export type SyncPhase = "starting" | "idle" | "syncing" | "offline" | "unreachable" | "signed-out" | "disabled" | "error";

export type Snapshot = {
  ready: boolean;
  manifest: Manifest | null;
  positions: Map<string, Anchor>;
  /** Series ids (sample library) and book ids (book files) the reader downloaded. */
  downloads: string[];
  /** Book files installed on this device, by book id. */
  installed: Record<string, InstalledBook>;
  /** Chapter hashes held on this device, by book. */
  local: Map<string, Map<number, string>>;
  /** Chapter count the reader has seen per book, for "new" badges. */
  seen: Record<string, number>;
  phase: SyncPhase;
  /** A complete sync in this page, independent of the device's saved sync time. */
  syncedThisVisit: boolean;
  lastSyncAt: string | null;
  message: string | null;
  /** Chapters still to download in the current sync. */
  pending: number;
  /** Every bookmark on this device, deletes included (use bookmarksOf). */
  bookmarks: Bookmark[];
  /** Every device's latest place per book, as the server last reported them. */
  others: Anchor[];
  /** Per book, the other-device place the reader chose to "Stay here" over. */
  dismissed: Record<string, string>;
  /** Books the reader removed from their library (removedAt set) or brought back. */
  shelf: Shelf;
};

type Remote = { positions: Anchor[]; bookmarks: Bookmark[]; shelf: ShelfEntry[] };

/** True when the reader removed this book from their library. */
export function isRemoved(view: Pick<Snapshot, "shelf">, bookId: string): boolean {
  return Boolean(view.shelf[bookId]?.removedAt);
}

class SessionExpired extends Error {}
export class Unreachable extends Error {}
class AccountDisabled extends Error {}
/** This page stopped (the reader changed or signed out): its work is dropped silently. */
class Stopped extends Error {}

const listeners = new Set<(snapshot: Snapshot) => void>();
// The device can lose its network connection while this session is blocked.
let authBlocked = false;
let snapshot: Snapshot = {
  ready: false,
  manifest: null,
  positions: new Map(),
  downloads: [],
  installed: {},
  local: new Map(),
  seen: {},
  phase: "starting",
  syncedThisVisit: false,
  lastSyncAt: null,
  message: null,
  pending: 0,
  bookmarks: [],
  others: [],
  dismissed: {},
  shelf: {},
};

function update(change: Partial<Snapshot>) {
  // A stopped page shows what it last had; nothing new arrives for another reader.
  if (stopped()) return;
  snapshot = { ...snapshot, ...change };
  for (const listener of listeners) listener(snapshot);
}

export function subscribe(listener: (snapshot: Snapshot) => void): () => void {
  listeners.add(listener);
  listener(snapshot);
  return () => listeners.delete(listener);
}

export function current(): Snapshot {
  return snapshot;
}

function signInRequired(): never {
  authBlocked = true;
  update({ phase: "signed-out", message: null, pending: 0 });
  throw new SessionExpired();
}

let initializing: Promise<void> | null = null;

/** Loads everything stored on this device. Safe to call more than once. */
export function init(expired = false): Promise<void> {
  initializing ??= (async () => {
    authBlocked ||= expired;
    const [manifest, positions, downloads, seen, local, lastSyncAt, bookmarks, dismissed, installed, shelf] = await Promise.all([
      kvGet<Manifest>("manifest"),
      allPositions(),
      kvGet<string[]>("downloads"),
      kvGet<Record<string, number>>("seen"),
      chapterHashes(),
      kvGet<string>("lastSyncAt"),
      allBookmarks(),
      kvGet<Record<string, string>>("dismissed"),
      kvGet<Record<string, InstalledBook>>("installed"),
      kvGet<Shelf>("shelf"),
    ]);
    update({
      ready: true,
      manifest: manifest ?? null,
      positions: new Map(positions.map((anchor) => [anchor.book, anchor])),
      downloads: downloads ?? [],
      seen: seen ?? {},
      local,
      lastSyncAt: lastSyncAt ?? null,
      bookmarks,
      dismissed: dismissed ?? {},
      installed: installed ?? {},
      shelf: shelf ?? {},
      phase: !navigator.onLine ? "offline" : authBlocked ? "signed-out" : "idle",
    });
  })();
  return initializing;
}

/**
 * Every request names this page's reader (X-FireLight-Account). The server
 * refuses one made for another reader than the one signed in now, and this
 * page then stops and reloads for the new reader: nothing of the old
 * reader's reaches the new one's data, or the other way round.
 */
export async function api(path: string, init?: RequestInit, timeoutMs = 20_000): Promise<Response> {
  const account = pageAccount();
  if (!account || stopped()) throw new Stopped();
  const { signal, done } = pageSignal(timeoutMs);
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), "X-FireLight-Account": account.id },
      credentials: "same-origin",
      redirect: "manual",
      cache: "no-store",
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });
  } catch {
    throw stopped() ? new Stopped() : new Unreachable();
  } finally {
    done();
  }
  if (stopped()) throw new Stopped();
  // the sign-in proxy answers an expired session with a redirect to its sign-in page.
  if (response.type === "opaqueredirect" || response.status === 401) signInRequired();
  if (response.status === 409 || response.status === 428 || response.status === 403) {
    const body = (await response.clone().json().catch(() => null)) as { code?: string } | null;
    if (body?.code === "account_changed" || body?.code === "account_required") {
      readerChanged();
      throw new Stopped();
    }
    if (body?.code === "account_disabled") throw new AccountDisabled();
    // The proxy refused this sign-in outright (not allowed to use FireLight).
    if (response.status === 403 && !body?.code) signInRequired();
  }
  if (response.status === 502 || response.status === 503 || response.status === 504) throw new Unreachable();
  return response;
}

export async function collectionRequest(action?: CollectionAction): Promise<CollectionCatalog> {
  let response: Response;
  try {
    response = await api("/api/collections", action && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
  } catch {
    throw new Error("Connect to FireLight to organize collections.");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "Collections could not be updated. Try again.");
  }
  const catalog = (await response.json()) as CollectionCatalog;
  if (action) void syncNow();
  return catalog;
}

// The library and a download may need the same image at the same time.
const coverRequests = new Map<string, Promise<Blob | undefined>>();

export function fetchCover(bookId: string, hash: string): Promise<Blob | undefined> {
  const path = `/api/books/${bookId}/cover?v=${hash}`;
  let pending = coverRequests.get(path);
  if (!pending) {
    pending = api(path, undefined, 4_000).then(async (response) => {
      if (response.ok && response.headers.get("content-type") === "image/jpeg") return response.blob();
    }).catch(() => undefined).finally(() => coverRequests.delete(path));
    coverRequests.set(path, pending);
  }
  return pending;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// The server takes at most 200 operations and 256 KB per upload; stay well inside both.
const BATCH_OPERATIONS = 100;
const BATCH_BYTES = 192 * 1024;

/** Splits queued changes into uploads that fit; one oversized change still goes alone (the server refuses it for good). */
export function batches<T>(items: T[], maxCount = BATCH_OPERATIONS, maxBytes = BATCH_BYTES): T[][] {
  const encoder = new TextEncoder();
  const result: T[][] = [];
  let batch: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = encoder.encode(JSON.stringify(item)).byteLength + 1;
    if (batch.length && (batch.length >= maxCount || bytes + size > maxBytes)) {
      result.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length) result.push(batch);
  return result;
}

/** Uploads every queued change, in batches. Changes the server did not answer stay queued. */
async function pushOutbox(): Promise<Remote | null> {
  const queued = await outbox();
  if (!queued.length) return null;
  let remote: Remote | null = null;
  for (const batch of batches(queued)) {
    const response = await api("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operations: batch }),
    });
    if (!response.ok) throw new Error("Your reading place could not be saved to FireLight yet.");
    const body = (await response.json()) as { results: Array<{ operationId: string; reason?: string }> } & Partial<Remote>;
    // An older server (a rollback) does not know a newer kind of change: it stays queued for a later one.
    const answered = new Set(body.results.filter((result) => result.reason !== "unknown_kind").map((result) => result.operationId).filter(Boolean));
    // Every answered operation is done: applied, already applied, or refused for good.
    await removeFromOutbox(batch.map((op) => op.operationId).filter((id) => answered.has(id)));
    remote = { positions: body.positions ?? [], bookmarks: body.bookmarks ?? [], shelf: body.shelf ?? [] };
    if (!answered.size) throw new Error("Your reading place could not be saved to FireLight yet.");
  }
  return remote;
}

/** Takes in what the server reported: bookmarks and removals merge, other devices' places are remembered. */
async function adoptRemote(remote: Remote): Promise<void> {
  await adoptBookmarks(remote.bookmarks);
  const shelf = await adoptShelf(remote.shelf);
  update({ bookmarks: await allBookmarks(), others: remote.positions, shelf });
  // A book removed on another device leaves this one too.
  await dropRemoved();
}

class StaleBook extends Error {}

/**
 * The book file open in the reader. A new edition of it is not installed
 * while it is being read (the text would change under the reader); it is
 * installed on the next sync after the book is closed, and the place is then
 * found again in it.
 */
let openBook: string | null = null;

export function setOpenBook(bookId: string | null): void {
  openBook = bookId;
}

const unitOf = (series: ManifestSeries) => series.downloadUnit ?? "series";

/** True when the book file's installed copy is this revision and every chapter is on the device. */
function installedCurrent(installed: InstalledBook | undefined, book: ManifestBook, local: Map<string, Map<number, string>>): boolean {
  if (!installed || installed.book.revision !== book.revision) return false;
  const have = local.get(book.id);
  return installed.book.chapters.every((chapter) => have?.get(chapter.number) === chapter.sha256);
}

async function downloadSeries(manifest: Manifest, downloads: string[]): Promise<void> {
  const local = await chapterHashes();
  // sample library: whole series, chapter batches as they come.
  const wanted = manifest.series.filter((series) => unitOf(series) === "series" && downloads.includes(series.id));
  const jobs: Array<{ seriesId: string; bookId: string; numbers: number[]; expected: Map<number, string> }> = [];
  const stale: Array<[string, number]> = [];
  for (const series of wanted) {
    for (const book of series.books) {
      // A book the reader removed is not downloaded (dropRemoved clears what is here).
      if (isRemoved(snapshot, book.id)) continue;
      const have = local.get(book.id) ?? new Map<number, string>();
      const listed = new Set(book.chapters.map((chapter) => chapter.number));
      const expected = new Map(book.chapters.map((chapter) => [chapter.number, chapter.sha256]));
      const missing = book.chapters.filter((chapter) => have.get(chapter.number) !== chapter.sha256).map((c) => c.number);
      for (let index = 0; index < missing.length; index += 25) {
        jobs.push({ seriesId: series.id, bookId: book.id, numbers: missing.slice(index, index + 25), expected });
      }
      for (const number of have.keys()) if (!listed.has(number)) stale.push([book.id, number]);
    }
  }
  // Book files: each wanted book installed whole, for one revision.
  const books: Array<{ series: ManifestSeries; book: ManifestBook }> = [];
  const booksNeedingCover: Array<{ book: ManifestBook; hash: string }> = [];
  for (const series of manifest.series) {
    if (unitOf(series) !== "book") continue;
    for (const book of series.books) {
      if (!downloads.includes(book.id) || isRemoved(snapshot, book.id)) continue;
      const installed = snapshot.installed[book.id];
      if (installedCurrent(installed, book, local)) {
        if (book.coverSha256 && (!installed?.cover || installed.book.coverSha256 !== book.coverSha256)) {
          booksNeedingCover.push({ book, hash: book.coverSha256 });
        }
        continue;
      }
      // An open book is installed now only if this device has no copy of it yet.
      if (book.id === openBook && snapshot.installed[book.id]) continue;
      books.push({ series, book });
    }
  }
  let pending = jobs.reduce((sum, job) => sum + job.numbers.length, 0) + books.reduce((sum, item) => sum + item.book.chapters.length, 0);
  update({ pending });
  for (const job of jobs) {
    // The reader removed this download while the sync was running.
    if (!snapshot.downloads.includes(job.seriesId)) {
      pending -= job.numbers.length;
      continue;
    }
    const response = await api(`/api/books/${job.bookId}/chapters?numbers=${job.numbers.join(",")}`);
    if (!response.ok) throw new Error("Some chapters could not be downloaded.");
    const body = (await response.json()) as { chapters: Array<Omit<StoredChapter, "bookId">> };
    const verified: StoredChapter[] = [];
    for (const chapter of body.chapters) {
      // The text must match its hash, and the hash must be the one the manifest lists.
      if (job.expected.get(chapter.number) === chapter.sha256 && (await sha256(chapter.text)) === chapter.sha256) {
        verified.push({ ...chapter, bookId: job.bookId });
      }
    }
    if (snapshot.downloads.includes(job.seriesId)) await putChapters(verified);
    pending -= job.numbers.length;
    update({ pending, local: await chapterHashes() });
  }
  await deleteChapters(stale);
  for (const { series, book } of books) {
    try {
      await installWhole(series, book, (done) => {
        pending -= done;
        update({ pending });
      });
    } catch (error) {
      // The book changed on the server meanwhile: the old copy stays; the next sync retries.
      if (!(error instanceof StaleBook)) throw error;
    }
  }
  for (let index = 0; index < booksNeedingCover.length; index += 4) {
    const fetched = await Promise.all(booksNeedingCover.slice(index, index + 4).map(async ({ book, hash }) => ({
      book, cover: await fetchCover(book.id, hash),
    })));
    const covers = fetched.filter((entry): entry is { book: ManifestBook; cover: Blob } => Boolean(entry.cover));
    if (covers.length) await installCovers(covers).catch(() => undefined);
  }
  update({ pending: 0, local: await chapterHashes() });
}

/**
 * Downloads every chapter of a book file for its manifest revision (the
 * server answers 409 if the book changes meanwhile), checks each against the
 * manifest, and only then replaces the copy on the device in one transaction.
 */
async function installWhole(series: ManifestSeries, book: ManifestBook, progress: (done: number) => void): Promise<void> {
  const expected = new Map(book.chapters.map((chapter) => [chapter.number, chapter.sha256]));
  const numbers = book.chapters.map((chapter) => chapter.number);
  const received: StoredChapter[] = [];
  for (let index = 0; index < numbers.length; index += 25) {
    if (!snapshot.downloads.includes(book.id)) return;
    const batch = numbers.slice(index, index + 25);
    const response = await api(`/api/books/${book.id}/chapters?numbers=${batch.join(",")}&revision=${encodeURIComponent(book.revision ?? "")}`);
    if (response.status === 409) throw new StaleBook();
    if (!response.ok) throw new Error("Some chapters could not be downloaded.");
    const body = (await response.json()) as { chapters: Array<Omit<StoredChapter, "bookId">> };
    for (const chapter of body.chapters) {
      if (expected.get(chapter.number) === chapter.sha256 && (await sha256(chapter.text)) === chapter.sha256) {
        received.push({ ...chapter, bookId: book.id, format: book.format, rev: book.revision ?? undefined });
      }
    }
    progress(batch.length);
  }
  if (received.length !== numbers.length) throw new Error("Some chapters could not be downloaded.");
  const cover = book.coverSha256 && snapshot.downloads.includes(book.id) ? await fetchCover(book.id, book.coverSha256) : undefined;
  if (!snapshot.downloads.includes(book.id) || (book.id === openBook && snapshot.installed[book.id])) return;
  const entry = {
    book,
    series: { id: series.id, title: series.title, standalone: Boolean(series.standalone), source: series.source ?? "bookfiles",
      sourceId: series.sourceId },
    installedAt: new Date().toISOString(),
  };
  // A quota failure for optional artwork must not prevent reading offline.
  const installed = cover
    ? await installBook(book.id, received, { ...entry, cover }).catch(async (error: unknown) => {
      if (!(error instanceof DOMException) || error.name !== "QuotaExceededError" || !snapshot.downloads.includes(book.id)) throw error;
      return installBook(book.id, received, entry);
    })
    : await installBook(book.id, received, entry);
  update({ installed, local: await chapterHashes() });
}

async function readRemote(): Promise<Remote> {
  const response = await api("/api/sync");
  if (!response.ok) throw new Error("Reading places could not be refreshed.");
  const body = (await response.json()) as Partial<Remote>;
  return { positions: body.positions ?? [], bookmarks: body.bookmarks ?? [], shelf: body.shelf ?? [] };
}

async function fullSync(): Promise<void> {
  // A shared sign-in may have recovered in another window. Check before
  // sending queued progress again, and keep it on the device until confirmed.
  let checked: Remote | null = null;
  if (authBlocked) {
    checked = await readRemote();
    authBlocked = false;
    update({ phase: "syncing", message: null });
  }
  const remote = (await pushOutbox()) ?? checked ?? (await readRemote());
  await adoptRemote(remote);

  const response = await api("/api/library?refresh=1&formats=prose,blocks1");
  if (!response.ok) throw new Error("The library could not be refreshed.");
  const manifest = (await response.json()) as Manifest;
  if (manifest.managed !== undefined) updateManagedPolicy(manifest.managed);
  const previous = await kvGet<Manifest>("manifest");
  const legacyHeld = manifest.audiobook === undefined;
  // Older servers and temporarily unavailable media omit the field. An explicit
  // null is the server's decision to remove access, so only that clears the pilot.
  if (!manifest.managed) {
    if (manifest.audiobook === undefined) manifest.audiobook = previous?.audiobook;
    const cached = previous ? manifestAudiobooks(previous) : [];
    if (manifest.audiobooks) {
      const held = new Set(manifest.audiobooksHeld);
      const currentIds = new Set(manifest.audiobooks.map(({ id }) => id));
      manifest.audiobooks.push(...cached.filter(({ id, holdKey }) => !currentIds.has(id) &&
        ((holdKey && held.has(holdKey)) || (legacyHeld && previous?.audiobook?.id === id))));
    } else if (manifest.audiobooksHeld) {
      // An unavailable catalog directory is distinct from an empty, valid directory.
      manifest.audiobooks = cached.filter(({ id }) => id !== previous?.audiobook?.id || manifest.audiobook !== null);
      if (manifest.audiobook) {
        const legacy = manifest.audiobook;
        manifest.audiobooks = [legacy, ...manifest.audiobooks.filter(({ id }) => id !== legacy.id)];
      }
    }
  }
  await kvSet("manifest", manifest);
  await removeWithdrawn(previous ?? null, manifest);

  // First sight of a book: its current chapters count as seen (no badge).
  const seen = { ...((await kvGet<Record<string, number>>("seen")) ?? {}) };
  for (const series of manifest.series) {
    for (const book of series.books) if (seen[book.id] === undefined) seen[book.id] = book.chapters.length;
  }
  await kvSet("seen", seen);
  // Places first, so a book that becomes visible already knows where to open.
  await adoptPositions(remote.positions);
  const positions = await allPositions();
  update({ manifest, seen, positions: new Map(positions.map((anchor) => [anchor.book, anchor])) });

  const downloads = (await kvGet<string[]>("downloads")) ?? [];
  await downloadSeries(manifest, downloads);
  // Another tab may have installed books (or a new edition): the record is shared.
  update({ installed: (await kvGet<Record<string, InstalledBook>>("installed")) ?? {}, local: await chapterHashes() });
}

/**
 * A source this reader may no longer see (an admin removed the grant): its
 * downloaded books leave this device on the next sync. Ordinary removals
 * (a book file deleted from the folder) keep their downloaded copy, as
 * before for unrestricted readers. Managed readers only keep copies of editions
 * in the current manifest. Copies on a disconnected device cannot be recalled.
 */
async function removeWithdrawn(previous: Manifest | null, manifest: Manifest): Promise<void> {
  if (!manifest.sources) return;
  const visible = new Set([...manifest.sources.map((source) => source.kind), ...manifest.series.map((series) => series.source)]);
  const visibleIds = new Set(manifest.sources.map((source) => source.id));
  const installed = (await kvGet<Record<string, InstalledBook>>("installed")) ?? {};
  const before = (await kvGet<string[]>("downloads")) ?? [];
  const allowed = manifest.managed
    ? new Map(manifest.series.flatMap(({ books }) => books.map((book) => [book.id, book.revision] as const)))
    : null;
  // Book files: their installed copy records its source.
  const marked = new Set(manifest.withdrawn ?? []);
  const withdrawn = new Set(before.filter(id => marked.has(id)));
  for (const entry of Object.values(installed)) {
    const sourceGone = entry.series.sourceId ? !visibleIds.has(entry.series.sourceId) : !visible.has(entry.series.source);
    if (sourceGone || marked.has(entry.book.id)) withdrawn.add(entry.book.id);
  }
  if (allowed) {
    for (const id of (await chapterHashes()).keys()) if (!allowed.has(id)) withdrawn.add(id);
    for (const { book } of Object.values(installed)) if (allowed.get(book.id) !== book.revision) withdrawn.add(book.id);
  }
  if (withdrawn.size) update({ installed: await uninstallBooks([...withdrawn]), local: await chapterHashes() });
  // Whole-series downloads (sample library): the previous library says which source each came from.
  const goneSeries = (previous?.series ?? []).filter((series) => series.source && !visible.has(series.source) && unitOf(series) === "series");
  const dropped = new Set(goneSeries.map((series) => series.id));
  for (const id of withdrawn) if (!allowed?.has(id)) dropped.add(id);
  const downloads = before.filter((id) => !dropped.has(id) && (!allowed || allowed.has(id)));
  if (goneSeries.length) {
    const local = await chapterHashes();
    const prose: Array<[string, number]> = [];
    for (const book of goneSeries.flatMap((series) => series.books)) {
      for (const number of local.get(book.id)?.keys() ?? []) prose.push([book.id, number]);
    }
    await deleteChapters(prose);
  }
  if (downloads.length !== before.length || goneSeries.length) {
    await kvSet("downloads", downloads);
    update({ downloads, local: await chapterHashes() });
  }
}

let running: Promise<void> | null = null;
let again = false;
let flushing: Promise<void> | null = null;
let flushAgain = false;

/** Runs a full sync now (or right after the one in progress). */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    await init();
    do {
      again = false;
      if (!navigator.onLine) {
        update({ phase: "offline", message: null });
        return;
      }
      if (!authBlocked) update({ phase: "syncing", message: null });
      try {
        const work = () => fullSync();
        // One tab at a time keeps uploads and downloads in order.
        if (navigator.locks) await navigator.locks.request("firelight-sync", work);
        else {
          await flushing;
          await work();
        }
        const now = new Date().toISOString();
        await kvSet("lastSyncAt", now);
        update({ phase: "idle", syncedThisVisit: true, lastSyncAt: now, message: null });
      } catch (error) {
        if (error instanceof Stopped || error instanceof DatabaseClosed || error instanceof SessionExpired || stopped()) return;
        if (error instanceof AccountDisabled) update({ phase: "disabled", message: null, pending: 0 });
        else if (error instanceof Unreachable) update({ phase: navigator.onLine ? "unreachable" : "offline", message: null, pending: 0 });
        else update({ phase: "error", message: (error as Error).message, pending: 0 });
        return;
      }
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

let pushTimer: ReturnType<typeof setTimeout> | undefined;

/** Saves the reader's place on this device and uploads it shortly after. */
export async function saveReadingPlace(anchor: Anchor): Promise<void> {
  if (stopped()) return;
  try {
    await savePlace(anchor);
  } catch (error) {
    if (error instanceof DatabaseClosed) return;
    throw error;
  }
  const positions = new Map(snapshot.positions);
  positions.set(anchor.book, anchor);
  update({ positions });
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void flushPlaces(), 4000);
}

/** Uploads queued places now (used when the app is being hidden). */
export async function flushPlaces(): Promise<void> {
  clearTimeout(pushTimer);
  if (!navigator.onLine || stopped() || authBlocked) return;
  if (running) {
    again = true;
    return;
  }
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  const flush = async () => {
    do {
      flushAgain = false;
      if (!navigator.onLine || stopped() || authBlocked) return;
      const remote = await pushOutbox();
      if (remote) await adoptRemote(remote);
    } while (flushAgain);
  };
  // A save that arrives during the first upload gets another pass. Wait for
  // another tab's lock so a save just before hiding can still reach the server.
  const pending = navigator.locks ? navigator.locks.request("firelight-sync", flush) : flush();
  flushing = Promise.resolve(pending).catch(() => {
    // Stays queued; the next sync retries.
  }).finally(() => {
    flushing = null;
    // A save can arrive as the lock is released, after the last outbox read.
    if (flushAgain) {
      flushAgain = false;
      void flushPlaces();
    }
  });
  await flushing;
}

/** Bookmarks a place on this device; it uploads shortly after. */
export async function addBookmark(anchor: Anchor, quote: string): Promise<Bookmark> {
  const me = device();
  const now = new Date().toISOString();
  const bookmark: Bookmark = {
    id: `bm_${crypto.randomUUID().replaceAll("-", "")}`,
    book: anchor.book,
    anchor,
    quote,
    label: null,
    device: me.id,
    deviceLabel: me.label,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  await storeBookmark(bookmark);
  return bookmark;
}

/** Deletes a bookmark everywhere (a tombstone that syncs). */
export async function removeBookmark(bookmark: Bookmark): Promise<void> {
  const now = new Date().toISOString();
  await storeBookmark({ ...bookmark, updatedAt: now, deletedAt: now });
}

async function storeBookmark(bookmark: Bookmark): Promise<void> {
  if (stopped()) return;
  await saveBookmark(bookmark);
  update({ bookmarks: [...snapshot.bookmarks.filter((mark) => mark.id !== bookmark.id), bookmark] });
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void flushPlaces(), 1500);
}

/** "Stay here": hide another device's place until that device moves again. */
export async function dismissOtherPlace(bookId: string, key: string): Promise<void> {
  const dismissed = { ...snapshot.dismissed, [bookId]: key };
  update({ dismissed });
  await kvSet("dismissed", dismissed);
}

/** Removes a series' (sample library) or a book file's chapters from this device. Places and bookmarks stay. */
export async function removeDownload(id: string): Promise<void> {
  await init();
  const series = snapshot.manifest?.series.find((item) => item.id === id);
  // A collection of book files: remove each of its books.
  const bookIds = series && unitOf(series) === "book" ? series.books.map((book) => book.id) : id.startsWith("b_") ? [id] : [];
  const downloads = snapshot.downloads.filter((item) => item !== id && !bookIds.includes(item));
  await kvSet("downloads", downloads);
  update({ downloads });
  if (bookIds.length) {
    const installed = await uninstallBooks(bookIds);
    update({ installed, local: await chapterHashes() });
    return;
  }
  await clearBookChapters(series?.books.map((book) => book.id) ?? []);
  update({ local: await chapterHashes() });
}

/**
 * "Remove from my library": the books leave the reader's library on every
 * device (the change syncs) and their downloads leave this device. Places
 * and bookmarks stay, so a book brought back opens where the reader was.
 */
export async function removeFromLibrary(bookIds: string[]): Promise<void> {
  await changeShelf(bookIds, new Date().toISOString());
  await dropRemoved();
}

/** Brings removed books back into the reader's library. */
export async function restoreToLibrary(bookIds: string[]): Promise<void> {
  await changeShelf(bookIds, null);
}

async function changeShelf(bookIds: string[], removedAt: string | null): Promise<void> {
  await init();
  if (stopped() || !bookIds.length) return;
  const me = device();
  const updatedAt = new Date().toISOString();
  const shelf = await saveShelf(bookIds.map((book) => ({ book, removedAt, device: me.id, updatedAt })));
  update({ shelf });
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void flushPlaces(), 1000);
}

/**
 * Removed books' downloads leave this device: a book file's installed copy;
 * for a sample library story, the removed books' chapters, or the whole download
 * once every book in it is removed.
 */
async function dropRemoved(): Promise<void> {
  const removed = (id: string) => isRemoved(snapshot, id);
  const files = Object.keys(snapshot.installed).filter(removed);
  const series = snapshot.manifest?.series ?? [];
  const wholeSeries = series
    .filter((item) => unitOf(item) === "series" && snapshot.downloads.includes(item.id) && item.books.every((book) => removed(book.id)))
    .map((item) => item.id);
  const fileDownloads = snapshot.downloads.filter((id) => id.startsWith("b_") && removed(id));
  const drop = new Set([...wholeSeries, ...fileDownloads, ...files]);
  if (drop.size) {
    const downloads = snapshot.downloads.filter((id) => !drop.has(id));
    await kvSet("downloads", downloads);
    update({ downloads });
  }
  if (files.length) update({ installed: await uninstallBooks(files) });
  const prose = series.filter((item) => unitOf(item) === "series").flatMap((item) => item.books.map((book) => book.id)).filter(removed);
  const held = prose.filter((id) => snapshot.local.get(id)?.size);
  if (held.length) await clearBookChapters(held);
  if (files.length || held.length) update({ local: await chapterHashes() });
}

/**
 * Admins: deletes a book's file from the books folder (it can be put back
 * for 30 days). The book leaves everyone's library; its download leaves
 * this device.
 */
export async function deleteBookFile(bookId: string): Promise<void> {
  const response = await api(`/api/books/${bookId}/delete-file`, { method: "POST" });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "The book's file could not be deleted.");
  }
  await removeDownload(bookId);
  await syncNow();
}

export async function changeBookWithdrawal(bookId: string, withdraw: boolean): Promise<void> {
  const response = await api(`/api/books/${bookId}/withdraw`, { method: withdraw ? "POST" : "DELETE" });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "The book’s availability could not be changed.");
  }
  if (withdraw) await removeDownload(bookId);
  await syncNow();
}

export type DeletedFile = { id: string; bookId: string; title: string; author: string | null; deletedAt: string; purgeAt: string };

/** Admins: deleted book files that can still be put back. */
export async function deletedFiles(): Promise<DeletedFile[]> {
  const response = await api("/api/books/deleted");
  if (!response.ok) throw new Error("Deleted books could not be listed.");
  return ((await response.json()) as { deleted: DeletedFile[] }).deleted;
}

/** Admins: puts a deleted book file back; the book returns to the library. */
export async function restoreDeletedFile(id: string): Promise<void> {
  const response = await api(`/api/books/deleted/${id}/restore`, { method: "POST" });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "The book could not be put back.");
  }
  await syncNow();
}

/** Removes every downloaded book from this device. Places and bookmarks stay. */
export async function removeAllDownloads(): Promise<void> {
  await init();
  await kvSet("downloads", []);
  await kvSet("installed", {});
  update({ downloads: [], installed: {} });
  await clearAllChapters();
  update({ local: await chapterHashes() });
  const account = pageAccount();
  if (account) {
    for (const audio of manifestAudiobooks(snapshot.manifest)) await removeAudioDownload(audio, account.id);
  }
}

/** Downloads a book and keeps it updated: its whole series for sample library, the one book for a book file. */
export async function downloadBook(bookId: string): Promise<void> {
  await init();
  const series = snapshot.manifest?.series.find((item) => item.books.some((book) => book.id === bookId));
  if (!series) return;
  const id = unitOf(series) === "book" ? bookId : series.id;
  if (!snapshot.downloads.includes(id)) {
    const downloads = [...snapshot.downloads, id];
    await kvSet("downloads", downloads);
    update({ downloads });
    // Ask the browser not to clear downloaded books under storage pressure.
    void navigator.storage?.persist?.();
  }
  await syncNow();
}

export async function markSeen(bookId: string, chapters: number): Promise<void> {
  if (snapshot.seen[bookId] === chapters) return;
  const seen = { ...snapshot.seen, [bookId]: chapters };
  update({ seen });
  await kvSet("seen", seen);
}

/** True when every chapter of every book in the series is on this device. */
export function seriesComplete(view: Pick<Snapshot, "manifest" | "downloads" | "local" | "shelf">, seriesId: string): boolean {
  const series = view.manifest?.series.find((item) => item.id === seriesId);
  if (!series || !view.downloads.includes(seriesId)) return false;
  // Books the reader removed are not downloaded.
  return series.books.every((book) =>
    isRemoved(view, book.id) || book.chapters.every((chapter) => view.local.get(book.id)?.get(chapter.number) === chapter.sha256),
  );
}

/** True when a book file is installed and every chapter of its installed copy is on this device. */
export function bookComplete(view: Snapshot, bookId: string): boolean {
  const installed = view.installed[bookId];
  if (!installed) return false;
  const have = view.local.get(bookId);
  return installed.book.chapters.every((chapter) => have?.get(chapter.number) === chapter.sha256);
}

/** A download (series or book id) that is fully on this device. */
export function downloadComplete(view: Snapshot, id: string): boolean {
  return id.startsWith("b_") ? bookComplete(view, id) : seriesComplete(view, id);
}

export type LocatedBook = {
  series: ManifestSeries;
  /** The book to read: for a book file, its installed copy (the same object on every call). */
  book: ManifestBook;
  /** The library's current entry, if it is still listed (file-missing notes come from here). */
  listed: ManifestBook | null;
  next: ManifestBook | null;
  retained: boolean;
};

/**
 * Finds a book for reading. A book file reads its installed copy (its chapter
 * list matches the text on the device); one that has left the library is
 * still found from that copy.
 */
export function locateBook(view: Snapshot, bookId: string): LocatedBook | null {
  for (const series of view.manifest?.series ?? []) {
    const index = series.books.findIndex((book) => book.id === bookId);
    if (index < 0) continue;
    const cached = unitOf(series) === "book" ? view.installed[bookId] : undefined;
    const installed = view.manifest?.managed && cached?.book.revision !== series.books[index].revision ? undefined : cached;
    // Never a new object per call: the reader's effects depend on the book's identity.
    return {
      series,
      book: installed ? installed.book : series.books[index],
      listed: series.books[index],
      next: series.books.slice(index + 1).find((book) => !book.archived) ?? null,
      retained: false,
    };
  }
  if (view.manifest?.managed) return null;
  const installed = view.installed[bookId];
  if (!installed) return null;
  return { series: retainedSeries(installed), book: installed.book, listed: null, next: null, retained: true };
}

/** Book files on this device that are no longer in the library (hidden after the missing-file grace). */
export function retainedBooks(view: Snapshot): ManifestSeries[] {
  if (view.manifest?.managed) return [];
  const listed = new Set((view.manifest?.series ?? []).flatMap((series) => series.books.map((book) => book.id)));
  return Object.values(view.installed)
    .filter((installed) => !listed.has(installed.book.id) && !isRemoved(view, installed.book.id))
    .map(retainedSeries);
}

function retainedSeries(installed: InstalledBook): ManifestSeries {
  return {
    id: installed.series.id,
    title: installed.series.title,
    order: 0,
    source: installed.series.source,
    sourceId: installed.series.sourceId,
    standalone: true,
    downloadUnit: "book",
    books: [installed.book],
  };
}

/** The owner confirmed that book files gone from the folder were removed on purpose. */
export async function acceptMissingBooks(): Promise<void> {
  const response = await api("/api/sources/bookfiles/accept-missing", { method: "POST" });
  if (!response.ok) throw new Error("That could not be confirmed. Try again.");
  await syncNow();
}

// ---- Sign out ----------------------------------------------------------------

export type SignOutStart = { unsaved: number };

/**
 * Sign out, step 1: other tabs for this reader stop writing and close their
 * data; this tab finishes any sync and uploads every queued change. Answers
 * how many changes could not be uploaded (the reader is asked before they
 * are lost).
 */
export async function beginSignOut(): Promise<SignOutStart> {
  const account = pageAccount();
  if (!account) return { unsaved: 0 };
  await startSignOut(account);
  clearTimeout(pushTimer);
  if (running) await running.catch(() => undefined);
  const work = async () => {
    try {
      const remote = await pushOutbox();
      if (remote) await adoptRemote(remote);
    } catch {
      // Whatever did not upload is counted below.
    }
  };
  if (navigator.locks) await navigator.locks.request("firelight-sync", work);
  else await work();
  await syncMyReads(api);
  await syncAudiobooks(manifestAudiobooks(snapshot.manifest), api, false);
  const [readerChanges, readingChanges, audioChanges] = await Promise.all([
    outbox().catch(() => []), pendingMyReads(), pendingAudiobook(),
  ]);
  return { unsaved: readerChanges.length + readingChanges + audioChanges };
}

/** The reader chose to stay signed in: other tabs reload and carry on. */
export function cancelSignOut(): void {
  const account = pageAccount();
  if (account) cancelRecordedSignOut(account);
}

/**
 * Sign out, last step: this page stops, this reader's data is deleted from
 * the device (resolving only once it is really gone), and the device
 * remembers it is signed out. Then the browser goes to the sign-in portal's
 * logout page, if one is set. The device's id and display settings stay.
 */
export async function finishSignOut(): Promise<void> {
  const account = pageAccount();
  if (!account) return;
  await completeSignOut(account);
  location.assign(account.signOutUrl ?? "/");
}
