// IndexedDB storage for offline reading: library manifest, chapter text,
// reading places, bookmarks and the outbox of changes waiting to upload.

import type { ShelfEntry } from "../library/positions.ts";
import type { ContentFormat, ManifestBook } from "../library/queries.ts";
import type { Anchor } from "../reader/anchor.ts";
import { mergeBookmarks, type Bookmark } from "../reader/marks.ts";
import { EMPTY_MY_READS, type MyReadsOperation, type MyReadsSnapshot } from "../my-reads.ts";

export type StoredChapter = {
  bookId: string;
  number: number;
  title: string;
  sha256: string;
  versionId: string;
  text: string;
  /** "blocks1" for book files; absent (sample library prose) otherwise. */
  format?: ContentFormat;
  /** Book files: the book's revision these chapters belong to. */
  rev?: string;
};

/**
 * A book file installed on this device: the manifest entry its chapters were
 * downloaded for (revision, chapter list and hashes), so the text and the
 * chapter list always belong together, and the book stays readable here even
 * after it leaves the library.
 */
export type InstalledBook = {
  book: ManifestBook;
  series: { id: string; title: string; standalone: boolean; source: string; sourceId?: string };
  installedAt: string;
  cover?: Blob;
};

export type OutboxOperation =
  | { operationId: string; kind: "position"; anchor: Anchor }
  | { operationId: string; kind: "bookmark"; bookmark: Bookmark }
  | { operationId: string; kind: "shelf"; shelf: ShelfEntry };

/** The reader's removed (and brought back) books, by book id; kept in "kv" under "shelf". */
export type Shelf = Record<string, ShelfEntry>;

// 2: bookmarks (phase 3).
const VERSION = 2;

/**
 * Each reader's data is its own database (docs/multi-user-plan.md, phase A):
 * "firelight" for the reader who owned FireLight before it had readers,
 * "firelight-<reader id>" for everyone else. A page opens one reader's
 * database for its whole life; once closed for good (the reader changed or
 * signed out), nothing more is read or written on this page.
 */
let databaseName: string | null = null;
let closedForGood = false;
let connection: IDBDatabase | null = null;

export function openReaderDatabase(name: string): void {
  if (databaseName !== null && databaseName !== name) throw new Error("This page already holds another reader's data.");
  databaseName = name;
}

export class DatabaseClosed extends Error {
  constructor() {
    super("FireLight's data on this device is closed for this page.");
  }
}

/** Stops all reading and writing on this page and closes the connection, so the database can be deleted. */
export function closeDatabaseForGood(): void {
  closedForGood = true;
  connection?.close();
  connection = null;
  opening = undefined;
}

/**
 * Deletes a reader's database. Resolves only once it is gone; rejects if
 * another tab keeps it open. A rejected deletion is not cancelled: the
 * browser finishes it when that tab closes, and `onLateSuccess` runs then.
 */
export function deleteDatabase(name: string, blockedAfterMs = 4000, onLateSuccess?: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gaveUp = false;
    request.onsuccess = () => {
      clearTimeout(timer);
      if (gaveUp) onLateSuccess?.();
      else resolve();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error ?? new Error("The data on this device could not be removed."));
    };
    // Another tab still has it open: it may close in a moment (it was asked to); otherwise give up.
    request.onblocked = () => {
      timer ??= setTimeout(() => {
        gaveUp = true;
        reject(new Error("Another FireLight tab is still open. Close it; signing out then finishes."));
      }, blockedAfterMs);
    };
  });
}

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  if (closedForGood) return Promise.reject(new DatabaseClosed());
  const name = databaseName;
  if (!name) return Promise.reject(new Error("No reader is signed in on this page."));
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("chapters")) {
        const chapters = db.createObjectStore("chapters", { keyPath: ["bookId", "number"] });
        chapters.createIndex("book", "bookId");
      }
      if (!db.objectStoreNames.contains("positions")) db.createObjectStore("positions", { keyPath: "book" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "operationId" });
      if (!db.objectStoreNames.contains("bookmarks")) db.createObjectStore("bookmarks", { keyPath: "id" });
    };
    request.onsuccess = () => {
      const db = request.result;
      if (closedForGood) {
        db.close();
        reject(new DatabaseClosed());
        return;
      }
      // Another tab upgraded the schema or is deleting it (sign-out): close so it can proceed.
      db.onversionchange = () => {
        db.close();
        if (connection === db) connection = null;
        opening = undefined;
      };
      connection = db;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Close other FireLight tabs and try again."));
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

type StoreName = "kv" | "chapters" | "positions" | "outbox" | "bookmarks";

const operationId = () => `op_${crypto.randomUUID().replaceAll("-", "")}`;

async function run<T>(
  stores: StoreName[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await open();
  if (closedForGood) throw new DatabaseClosed();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = mode === "readwrite" ? db.transaction(stores, mode, { durability: "strict" }) : db.transaction(stores, mode);
    let result: T | undefined;
    const request = work(tx);
    if (request) request.onsuccess = () => (result = request.result);
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("The local save did not finish."));
    tx.onerror = () => reject(tx.error ?? new Error("The local save did not finish."));
  });
}

export function kvGet<T>(key: string): Promise<T | undefined> {
  return run<T>(["kv"], "readonly", (tx) => tx.objectStore("kv").get(key) as IDBRequest<T>);
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await run(["kv"], "readwrite", (tx) => void tx.objectStore("kv").put(value, key));
}

/** Apply a small account-local change in one transaction across tabs. */
export async function updateKv<T>(key: string, initial: T, update: (previous: T) => T): Promise<T> {
  let result = initial;
  await run(["kv"], "readwrite", (tx) => {
    const store = tx.objectStore("kv");
    const read = store.get(key);
    read.onsuccess = () => {
      const previous = (read.result as T | undefined) ?? initial;
      result = update(previous);
      if (result !== previous) store.put(result, key);
    };
  });
  return result;
}

export type LocalMyReads = { confirmed: MyReadsSnapshot; pending: MyReadsOperation[] };
const EMPTY_LOCAL_READS: LocalMyReads = { confirmed: EMPTY_MY_READS, pending: [] };
const MY_READS_KEY = "my-reads-v1";

export async function readMyReadsCache(): Promise<LocalMyReads> {
  return await kvGet<LocalMyReads>(MY_READS_KEY) ?? EMPTY_LOCAL_READS;
}

/** Update the snapshot and queue atomically even with more than one open tab. */
export async function writeMyReadsCache(update: (cache: LocalMyReads) => LocalMyReads): Promise<LocalMyReads> {
  let result = EMPTY_LOCAL_READS;
  await run(["kv"], "readwrite", (tx) => {
    const store = tx.objectStore("kv");
    const read = store.get(MY_READS_KEY);
    read.onsuccess = () => {
      const current = (read.result as LocalMyReads | undefined) ?? EMPTY_LOCAL_READS;
      result = update(current);
      if (result !== current) store.put(result, MY_READS_KEY);
    };
  });
  return result;
}

export async function chaptersOf(bookId: string): Promise<StoredChapter[]> {
  const rows = await run<StoredChapter[]>(["chapters"], "readonly", (tx) =>
    tx.objectStore("chapters").index("book").getAll(IDBKeyRange.only(bookId)) as IDBRequest<StoredChapter[]>,
  );
  return (rows ?? []).sort((a, b) => a.number - b.number);
}

/** Chapter hashes held locally, by book, without loading the text. */
export async function chapterHashes(): Promise<Map<string, Map<number, string>>> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const result = new Map<string, Map<number, string>>();
    const tx = db.transaction(["chapters"], "readonly");
    const request = tx.objectStore("chapters").openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const row = cursor.value as StoredChapter;
      const book = result.get(row.bookId) ?? new Map<number, string>();
      book.set(row.number, row.sha256);
      result.set(row.bookId, book);
      cursor.continue();
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function putChapters(chapters: StoredChapter[]): Promise<void> {
  if (!chapters.length) return;
  await run(["chapters"], "readwrite", (tx) => {
    const store = tx.objectStore("chapters");
    for (const chapter of chapters) store.put(chapter);
  });
}

export async function deleteChapters(keys: Array<[string, number]>): Promise<void> {
  if (!keys.length) return;
  await run(["chapters"], "readwrite", (tx) => {
    const store = tx.objectStore("chapters");
    for (const key of keys) store.delete(key);
  });
}

export async function allPositions(): Promise<Anchor[]> {
  return (await run<Anchor[]>(["positions"], "readonly", (tx) => tx.objectStore("positions").getAll() as IDBRequest<Anchor[]>)) ?? [];
}

export function getPosition(bookId: string): Promise<Anchor | undefined> {
  return run<Anchor>(["positions"], "readonly", (tx) => tx.objectStore("positions").get(bookId) as IDBRequest<Anchor>);
}

/**
 * Saves this device's place and queues it for upload in one transaction.
 * Older queued places for the same book are dropped: only the newest matters.
 */
export async function savePlace(anchor: Anchor): Promise<void> {
  const id = operationId();
  await run(["positions", "outbox"], "readwrite", (tx) => {
    tx.objectStore("positions").put(anchor);
    const outbox = tx.objectStore("outbox");
    const request = outbox.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const queued = cursor.value as OutboxOperation;
        if (queued.kind === "position" && queued.anchor.book === anchor.book && queued.anchor.device === anchor.device) cursor.delete();
        cursor.continue();
      } else {
        outbox.put({ operationId: id, kind: "position", anchor } satisfies OutboxOperation);
      }
    };
  });
}

/** Adopts another device's place only where this device has none or an older one. */
export async function adoptPositions(remote: Anchor[]): Promise<void> {
  if (!remote.length) return;
  await run(["positions"], "readwrite", (tx) => {
    const store = tx.objectStore("positions");
    const newest = new Map<string, Anchor>();
    for (const anchor of remote) {
      const current = newest.get(anchor.book);
      if (!current || current.updatedAt < anchor.updatedAt) newest.set(anchor.book, anchor);
    }
    for (const anchor of newest.values()) {
      const request = store.get(anchor.book);
      request.onsuccess = () => {
        const local = request.result as Anchor | undefined;
        if (!local) store.put(anchor);
      };
    }
  });
}

export async function outbox(): Promise<OutboxOperation[]> {
  return (await run<OutboxOperation[]>(["outbox"], "readonly", (tx) => tx.objectStore("outbox").getAll() as IDBRequest<OutboxOperation[]>)) ?? [];
}

export async function removeFromOutbox(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await run(["outbox"], "readwrite", (tx) => {
    const store = tx.objectStore("outbox");
    for (const id of ids) store.delete(id);
  });
}

/** Every bookmark on this device, deletes included (tombstones). */
export async function allBookmarks(): Promise<Bookmark[]> {
  return (await run<Bookmark[]>(["bookmarks"], "readonly", (tx) => tx.objectStore("bookmarks").getAll() as IDBRequest<Bookmark[]>)) ?? [];
}

/**
 * Saves a bookmark change (an add, or a delete as a tombstone) and queues it
 * for upload in one transaction. An older queued change to it is dropped.
 */
export async function saveBookmark(bookmark: Bookmark): Promise<void> {
  const id = operationId();
  await run(["bookmarks", "outbox"], "readwrite", (tx) => {
    tx.objectStore("bookmarks").put(bookmark);
    const outbox = tx.objectStore("outbox");
    const request = outbox.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const queued = cursor.value as OutboxOperation;
        if (queued.kind === "bookmark" && queued.bookmark.id === bookmark.id) cursor.delete();
        cursor.continue();
      } else {
        outbox.put({ operationId: id, kind: "bookmark", bookmark } satisfies OutboxOperation);
      }
    };
  });
}

/** Records removals or bring-backs on this device and queues them to upload, in one transaction. */
export async function saveShelf(entries: ShelfEntry[]): Promise<Shelf> {
  let shelf: Shelf = {};
  await run(["kv", "outbox"], "readwrite", (tx) => {
    const kv = tx.objectStore("kv");
    const read = kv.get("shelf");
    read.onsuccess = () => {
      shelf = { ...((read.result as Shelf | undefined) ?? {}) };
      for (const entry of entries) shelf[entry.book] = entry;
      kv.put(shelf, "shelf");
      const books = new Set(entries.map((entry) => entry.book));
      const outbox = tx.objectStore("outbox");
      const request = outbox.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          const queued = cursor.value as OutboxOperation;
          if (queued.kind === "shelf" && books.has(queued.shelf.book)) cursor.delete();
          cursor.continue();
        } else {
          for (const entry of entries) outbox.put({ operationId: operationId(), kind: "shelf", shelf: entry } satisfies OutboxOperation);
        }
      };
    };
  });
  return shelf;
}

/** Takes in the server's removals: for each book, the newest change wins. */
export async function adoptShelf(remote: ShelfEntry[]): Promise<Shelf> {
  let shelf: Shelf = {};
  await run(["kv"], "readwrite", (tx) => {
    const kv = tx.objectStore("kv");
    const read = kv.get("shelf");
    read.onsuccess = () => {
      shelf = { ...((read.result as Shelf | undefined) ?? {}) };
      let changed = false;
      for (const entry of remote) {
        const known = shelf[entry.book];
        if (!known || known.updatedAt < entry.updatedAt) {
          shelf[entry.book] = entry;
          changed = true;
        }
      }
      if (changed) kv.put(shelf, "shelf");
    };
  });
  return shelf;
}

/** Takes in bookmarks from the server: for each one, the newest change wins. */
export async function adoptBookmarks(remote: Bookmark[]): Promise<void> {
  if (!remote.length) return;
  await run(["bookmarks"], "readwrite", (tx) => {
    const store = tx.objectStore("bookmarks");
    for (const mark of remote) {
      const request = store.get(mark.id);
      request.onsuccess = () => {
        const local = request.result as Bookmark | undefined;
        const [winner] = mergeBookmarks(local ? [local] : [], [mark]);
        if (winner !== local) store.put(winner);
      };
    }
  });
}

/** Removes every downloaded chapter from this device. */
export async function clearAllChapters(): Promise<void> {
  await run(["chapters"], "readwrite", (tx) => void tx.objectStore("chapters").clear());
}

export async function clearBookChapters(bookIds: string[]): Promise<void> {
  const hashes = await chapterHashes();
  const keys: Array<[string, number]> = [];
  for (const id of bookIds) for (const number of hashes.get(id)?.keys() ?? []) keys.push([id, number]);
  await deleteChapters(keys);
}

const bookRange = (bookId: string) => IDBKeyRange.bound([bookId, -Infinity], [bookId, Infinity]);

/**
 * Changes the installed-books record entry by entry inside the transaction
 * (read, change, write), so another tab's installs are never overwritten by
 * a stale copy. Resolves with the record as written.
 */
function changeInstalled(tx: IDBTransaction, change: (installed: Record<string, InstalledBook>) => void, done: (installed: Record<string, InstalledBook>) => void) {
  const kv = tx.objectStore("kv");
  const request = kv.get("installed");
  request.onsuccess = () => {
    const installed = { ...((request.result as Record<string, InstalledBook> | undefined) ?? {}) };
    change(installed);
    kv.put(installed, "installed");
    done(installed);
  };
}

/**
 * Replaces one book's chapters and its installed entry in a single
 * transaction: the device holds either the old copy or the whole new one.
 */
export async function installBook(bookId: string, chapters: StoredChapter[], entry: InstalledBook): Promise<Record<string, InstalledBook>> {
  let written: Record<string, InstalledBook> = {};
  await run(["chapters", "kv"], "readwrite", (tx) => {
    const store = tx.objectStore("chapters");
    store.delete(bookRange(bookId));
    for (const chapter of chapters) store.put(chapter);
    changeInstalled(tx, (installed) => void (installed[bookId] = entry), (installed) => (written = installed));
  });
  return written;
}

/** Backfills artwork for a downloaded edition without replacing its chapters. */
export async function installCovers(covers: Array<{ book: ManifestBook; cover: Blob }>): Promise<void> {
  await run(["kv"], "readwrite", (tx) => changeInstalled(tx, (installed) => {
    for (const { book, cover } of covers) {
      const entry = installed[book.id];
      if (entry && entry.book.revision === book.revision) {
        installed[book.id] = { ...entry, book: { ...entry.book, coverSha256: book.coverSha256 }, cover };
      }
    }
  }, () => undefined));
}

/** Removes books' chapters and their installed entries, in one transaction. */
export async function uninstallBooks(bookIds: string[]): Promise<Record<string, InstalledBook>> {
  let written: Record<string, InstalledBook> = {};
  await run(["chapters", "kv"], "readwrite", (tx) => {
    const store = tx.objectStore("chapters");
    for (const id of bookIds) store.delete(bookRange(id));
    changeInstalled(
      tx,
      (installed) => {
        for (const id of bookIds) delete installed[id];
      },
      (installed) => (written = installed),
    );
  });
  return written;
}
