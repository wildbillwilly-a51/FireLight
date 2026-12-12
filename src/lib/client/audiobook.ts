import { AUDIOBOOK_ID, audioMediaUrl, audioPositionUrl, listeningPlace, newerPlace, type Audiobook, type ListeningPlace } from "../audiobook.ts";
import { onStop, stopped } from "./account.ts";
import { audioFolder, localAudioUrl, withAudioFiles } from "./audiobook-files.ts";
import { device } from "./device.ts";
import { kvGet, updateKv } from "./idb.ts";

type RequestApi = (path: string, init?: RequestInit) => Promise<Response>;
type Download = { key: string; bytes: number };
type LocalAudio = { edition: string; place: ListeningPlace | null; dirty: boolean; download: Download | null };
type AudioShelf = Record<string, LocalAudio>;
const KEY = "audiobook-v2";
const LEGACY_KEY = "audiobook-v1";
const EMPTY: LocalAudio = { edition: "", place: null, dirty: false, download: null };
const EMPTY_SHELF: AudioShelf = {};
let current = EMPTY_SHELF;
const listeners = new Set<() => void>();
const requests = new Map<string, { done: Promise<void>; again: boolean }>();

const editionOf = (book: Audiobook) => `${book.id}:${book.revision}`;
const forBook = (cache: LocalAudio, book: Audiobook) => cache.edition === editionOf(book);

export const audiobookSnapshot = () => current;
export const emptyAudiobookSnapshot = () => EMPTY_SHELF;
export function audioState(shelf: AudioShelf, book: Audiobook): LocalAudio {
  const value = shelf[book.id];
  return value && forBook(value, book) ? value : EMPTY;
}
export function subscribeAudiobook(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(value: AudioShelf) {
  current = value;
  for (const listener of listeners) listener();
}

async function local(): Promise<AudioShelf> {
  const stored = await kvGet<AudioShelf>(KEY);
  if (stored) return stored;
  const previous = await kvGet<LocalAudio>(LEGACY_KEY);
  const id = previous?.edition.split(":")[0];
  const initial = previous && id && AUDIOBOOK_ID.test(id) ? { [id]: previous } : EMPTY_SHELF;
  // The IndexedDB transaction makes migration idempotent across tabs.
  return updateKv<AudioShelf | null>(KEY, null, (shelf) => shelf ?? initial) as Promise<AudioShelf>;
}

async function change(book: Audiobook, update: (previous: LocalAudio) => LocalAudio): Promise<LocalAudio> {
  await local();
  const shelf = await updateKv(KEY, EMPTY_SHELF, (before) => {
    const old = audioState(before, book);
    const next = update(old);
    return next === old ? before : { ...before, [book.id]: next };
  });
  publish(shelf);
  return audioState(shelf, book);
}

async function discard(account: string, key: string) {
  try {
    await (await audioFolder(account, false)).removeEntry(`${key}.m4b`);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "NotFoundError") throw error;
  }
}

/** A missing/held entry remains cached in the manifest. Removed grants discard their local audio. */
export async function loadAudiobooks(account: string, books: readonly Audiobook[]) {
  const previous = await local();
  const editions = new Map(books.map((book) => [book.id, book]));
  if (Object.keys(previous).length === editions.size && books.every((book) => previous[book.id]?.edition === editionOf(book))) {
    publish(previous);
    return;
  }
  await withAudioFiles(account, async () => {
    const before = await local();
    const next = await updateKv(KEY, EMPTY_SHELF, (shelf) => {
      const refreshed: AudioShelf = {};
      for (const book of books) {
        const old = shelf[book.id];
        const edition = editionOf(book);
        const place = old?.place ? { ...old.place, seconds: Math.min(old.place.seconds, book.duration) } : null;
        refreshed[book.id] = old?.edition === edition
          ? old : { ...EMPTY, edition, place, dirty: Boolean(place && old?.dirty) };
      }
      return refreshed;
    });
    publish(next);
    for (const [id, state] of Object.entries(before)) {
      if (next[id]?.edition !== state.edition && state.download) await discard(account, state.download.key);
    }
  });
}

export async function pendingAudiobook(): Promise<number> {
  return Object.values(await local()).filter((state) => state.dirty).length;
}

export async function saveListeningPlace(book: Audiobook, seconds: number, request: RequestApi) {
  if (stopped()) return;
  await change(book, (value) => {
    if (!forBook(value, book)) return value;
    const place = {
      seconds: Math.max(0, Math.min(book.duration, seconds)), device: device().id,
      updatedAt: Math.max(Date.now(), (value.place?.updatedAt ?? 0) + 1),
    };
    return { ...value, place, dirty: true };
  });
  void syncAudiobook(book, request);
}

export async function syncAudiobooks(books: readonly Audiobook[], request: RequestApi, readRemote = true) {
  if (!books.length || stopped() || !navigator.onLine) return;
  try {
    const shelf = await local();
    for (const book of books) {
      if (audioState(shelf, book).dirty) await syncAudiobook(book, request);
    }
    if (!readRemote) return;
    const response = await request("/api/audiobook/position");
    if (!response.ok) return;
    const { places } = await response.json() as { places?: Record<string, unknown> };
    if (!places) return;
    publish(await updateKv(KEY, EMPTY_SHELF, (before) => {
      const next = { ...before };
      for (const book of books) {
        const state = audioState(before, book);
        const received = listeningPlace(places[book.id], book.duration);
        if (!state.dirty && forBook(state, book) && received && newerPlace(received, state.place)) {
          next[book.id] = { ...state, place: received };
        }
      }
      return next;
    }));
  } catch { /* Local positions stay queued. */ }
}

export function syncAudiobook(book: Audiobook, request: RequestApi): Promise<void> {
  const edition = editionOf(book);
  const active = requests.get(edition);
  if (active) {
    active.again = true;
    return active.done;
  }
  if (!navigator.onLine || stopped()) return Promise.resolve();
  const entry = { done: Promise.resolve(), again: false };
  entry.done = (async () => {
    do {
      entry.again = false;
      const loaded = audioState(await local(), book);
      if (!forBook(loaded, book)) return;
      const upload = loaded.dirty ? loaded.place : null;
      const response = await request(audioPositionUrl(book), upload ? {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(upload), keepalive: true,
      } : undefined);
      if (!response.ok) return;
      const json = (await response.json()) as { place?: unknown };
      const received = listeningPlace(json.place, book.duration);
      if (json.place !== null && !received) return;
      if (upload && (!received || newerPlace(upload, received))) return;
      const next = await change(book, (state) => {
        if (!forBook(state, book) || !received || (state.place && newerPlace(state.place, received))) return state;
        return { ...state, place: received, dirty: false };
      });
      if (next.dirty && upload) entry.again = true;
    } while (entry.again);
  })().catch(() => undefined).finally(() => { requests.delete(edition); });
  requests.set(edition, entry);
  return entry.done;
}

export function canDownloadAudio(): boolean {
  return Boolean(typeof navigator.storage?.getDirectory === "function" && navigator.serviceWorker?.controller &&
    typeof FileSystemFileHandle !== "undefined" && "createWritable" in FileSystemFileHandle.prototype);
}

export async function checkLocalAudio(account: string, download: Download): Promise<string | null> {
  if (!navigator.serviceWorker?.controller) return null;
  try {
    const url = localAudioUrl(account, download.key);
    const response = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(4000) });
    return response.ok && Number(response.headers.get("content-length")) === download.bytes ? url : null;
  } catch {
    return null;
  }
}

export async function downloadAudio(book: Audiobook, account: string, request: RequestApi, report: (bytes: number) => void) {
  const abort = new AbortController();
  const unsubscribe = onStop(() => abort.abort());
  try {
    await withAudioFiles(account, async () => {
      abort.signal.throwIfAborted();
      const before = audioState(await local(), book);
      if (!forBook(before, book)) throw new Error("This audiobook changed. Reopen it and try again.");
      const directory = await audioFolder(account, true);
      const key = crypto.randomUUID().replaceAll("-", "");
      const name = `${key}.m4b`;
      let published = false;
      try {
        const response = await request(audioMediaUrl(book, account), { signal: abort.signal });
        if (!response.ok || !response.body || Number(response.headers.get("X-FireLight-Audio-Bytes")) !== book.bytes) {
          throw new Error("The recording could not be downloaded.");
        }
        abort.signal.throwIfAborted();
        const writer = await (await directory.getFileHandle(name, { create: true })).createWritable();
        let size = 0;
        await response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            size += chunk.byteLength;
            report(size);
            controller.enqueue(chunk);
          },
          flush() {
            if (size !== book.bytes) throw new Error("The download stopped before the recording was complete.");
          },
        })).pipeTo(writer, { signal: abort.signal });
        const download = { key, bytes: size };
        if (!await checkLocalAudio(account, download)) throw new Error("Reload FireLight to prepare offline listening, then try again.");
        abort.signal.throwIfAborted();
        const state = await change(book, (value) => forBook(value, book) ? { ...value, download } : value);
        published = state.download?.key === key;
        if (!published) throw new Error("This audiobook changed. Reopen it and try again.");
        void navigator.storage.persist?.().catch(() => undefined);
        if (before.download) await discard(account, before.download.key);
      } finally {
        if (!published) await directory.removeEntry(name).catch(() => undefined);
      }
    });
  } finally {
    unsubscribe();
  }
}

export async function removeAudioDownload(book: Audiobook, account: string) {
  await withAudioFiles(account, async () => {
    const before = audioState(await local(), book);
    if (!forBook(before, book) || !before.download) return;
    await change(book, (value) => forBook(value, book) ? { ...value, download: null } : value);
    await discard(account, before.download.key);
  });
}
