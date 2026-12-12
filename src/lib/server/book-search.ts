import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { AUDIOBOOK_DOWNLOAD_CATEGORY, type DownloadAudiobook } from "../audiobook-downloads.ts";
import { DOWNLOAD_CATEGORY } from "../books/download-intake.ts";
import type { BookDestination } from "../books/destination.ts";
import {
  hydraDownloadUrl, sabQueueReceipt, SEARCH_LIMIT, type BookRelease, type QueueOutcome,
} from "../usenet.ts";
import { expireUnfinishedAudiobookDownloads } from "./audiobook-downloads.ts";
import { fetchHydraReleases } from "./book-search-connection.ts";
import { readJson } from "./http.ts";
import { bookSearchDeploymentManaged, type BookSearchSettings } from "./config.ts";
import { database } from "./library.ts";

const TTL = 30 * 60_000;
const MAX_RELEASES = 2_000;

type Entry = {
  id: string;
  owner: string;
  hydra: string;
  downloadId: string;
  expires: number;
  audio?: DownloadAudiobook;
  audioSend?: Promise<QueueOutcome>;
  /** Stored before starting the request, so a second send shares its outcome. */
  send?: { destination: BookDestination; outcome: Promise<QueueOutcome> };
  status?: QueueOutcome["status"];
};

// A search can be repeated across tabs and routes on this process. An
// accepted or uncertain submission keeps its receipt until it expires.
const state = globalThis as typeof globalThis & { __firelightBookSearch?: Map<string, Entry> };
const entries = state.__firelightBookSearch ??= new Map();

function prune(now: number) {
  for (const [id, entry] of entries) if (entry.expires <= now) entries.delete(id);
}

export async function searchBooks(
  settings: BookSearchSettings, owner: string, query: string, fallback: string | undefined, signal: AbortSignal,
  audio?: DownloadAudiobook,
): Promise<{ results: BookRelease[]; query: string }> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const kind = audio ? "audiobook" : "ebook";
  let matches = await fetchHydraReleases(settings, query, deadline, SEARCH_LIMIT, kind);
  if (matches.length === 0 && fallback) {
    deadline.throwIfAborted();
    query = fallback;
    matches = await fetchHydraReleases(settings, query, deadline, SEARCH_LIMIT, kind);
  }
  deadline.throwIfAborted();
  const now = Date.now();
  prune(now);
  // A confirmed rejection can be tried again after a new search. Replaying
  // the old ID still returns the original outcome.
  const known = new Map([...entries.values()]
    .filter((entry) => entry.owner === owner && entry.hydra === settings.hydra.href && entry.status !== "rejected" &&
      Boolean(entry.audio) === Boolean(audio) && entry.audio?.hardcoverId === audio?.hardcoverId &&
      (!audio || !entry.audioSend))
    .map((entry) => [entry.downloadId, entry]));
  const searchIds = new Set(matches.map(({ downloadId }) => downloadId));
  const extra = matches.filter(({ downloadId }) => !known.has(downloadId)).length;
  // Old unsubmitted results can be searched again. Keep receipts through their TTL.
  for (const [id, entry] of entries) {
    if (entries.size + extra <= MAX_RELEASES) break;
    if (!entry.send && !entry.audioSend && (entry.owner !== owner || entry.hydra !== settings.hydra.href ||
        Boolean(entry.audio) !== Boolean(audio) || entry.audio?.hardcoverId !== audio?.hardcoverId ||
        !searchIds.has(entry.downloadId))) entries.delete(id);
  }
  if (entries.size + extra > MAX_RELEASES) throw new Error("Book search temporarily busy");
  const results = matches.map(({ downloadId, ...release }) => {
    let entry = known.get(downloadId);
    if (!entry) {
      entry = { id: randomUUID(), hydra: settings.hydra.href, downloadId, owner, expires: now + TTL,
        audio: audio ? { ...audio, title: audio.title || release.title.slice(0, 180) } : undefined };
      entries.set(entry.id, entry);
    } else if (!entry.send && !entry.audioSend) {
      entry.expires = now + TTL;
    }
    return { id: entry.id, ...release };
  });
  return { results, query };
}

type Receipt = { user_id: string; destination: BookDestination; state: string };

function priorOutcome(id: string, row: Receipt, destination: BookDestination): QueueOutcome {
  if (row.destination !== destination) return { id, status: "assigned" };
  const status = row.state === "added" || row.state === "held" || row.state === "sent" ? "sent" :
    row.state === "rejected" ? "rejected" : "unknown";
  return { id, status };
}

async function addUrl(settings: BookSearchSettings, entry: Entry, destination: BookDestination): Promise<QueueOutcome> {
  const id = entry.id;
  const db = database();
  // Hydra release IDs belong to one installation. Preserve recent receipts
  // written before instance scoping for deployments using the old settings.
  const release = createHash("sha256").update(entry.hydra).update("\0").update(entry.downloadId).digest("hex");
  const previousRelease = bookSearchDeploymentManaged() ? entry.downloadId : release;
  const pending = db.prepare(`
    SELECT user_id, destination, state FROM book_downloads
    WHERE user_id = ? AND release_id IN (?, ?) AND destination = ? AND state IN ('submitting', 'sent', 'unknown', 'held')
    AND created_at >= ? ORDER BY created_at DESC LIMIT 1
  `).get(entry.owner, release, previousRelease, destination, Date.now() - TTL) as Receipt | undefined;
  if (pending) return priorOutcome(id, pending, destination);
  db.prepare(
    "INSERT INTO book_downloads (id, user_id, destination, release_id, state, created_at) VALUES (?, ?, ?, ?, 'submitting', ?)",
  ).run(id, entry.owner, destination, release, Date.now());
  const receipt = await queueSabRelease(settings, entry, DOWNLOAD_CATEGORY, "firelight-" + id);
  db.prepare("UPDATE book_downloads SET state = ?, sab_id = ? WHERE id = ? AND state = 'submitting'")
    .run(receipt.status, receipt.sabId ?? null, id);
  return { id, status: receipt.status };
}

export async function sendBooks(
  settings: BookSearchSettings, owner: string, ids: string[], destination: BookDestination,
): Promise<QueueOutcome[]> {
  const now = Date.now();
  prune(now);
  return Promise.all(ids.map((id): QueueOutcome | Promise<QueueOutcome> => {
    const entry = entries.get(id);
    if (entry?.audio) return { id, status: "expired" };
    if (entry?.owner === owner && entry.send) {
      return entry.send.destination === destination ? entry.send.outcome : { id, status: "assigned" };
    }
    const saved = database().prepare("SELECT user_id, destination, state FROM book_downloads WHERE id = ?").get(id) as Receipt | undefined;
    if (saved?.user_id === owner) return priorOutcome(id, saved, destination);
    if (!entry || entry.owner !== owner || entry.hydra !== settings.hydra.href) return { id, status: "expired" };
    entry.expires = now + TTL;
    entry.send = { destination, outcome: addUrl(settings, entry, destination).then((outcome) => {
        entry.status = outcome.status;
        return outcome;
      }) };
    return entry.send.outcome;
  }));
}

async function queueSabRelease(settings: BookSearchSettings, entry: Entry, category: string, jobName: string): Promise<ReturnType<typeof sabQueueReceipt>> {
  try {
    const body = new URLSearchParams({
      mode: "addurl", cat: category, nzbname: jobName, output: "json", apikey: settings.sabKey,
      name: hydraDownloadUrl(settings.hydra, entry.downloadId, settings.hydraKey).href,
    });
    if (entry.audio) body.set("script", "None");
    const response = await fetch(new URL("api", settings.sab), {
      method: "POST", body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return sabQueueReceipt(await readJson(response, 32 * 1024));
  } catch {
    // A network failure after submission leaves its outcome unknown.
  }
  return { status: "unknown" } as const;
}

function audioReceipt(id: string, state: string, retryAfter: number | null): QueueOutcome {
  return { id, status: state === "ready" ? "ready"
    : state === "rejected" || (state === "held" && retryAfter === null) ? "audio_failed" : "active" };
}

export async function sendAudiobook(settings: BookSearchSettings, owner: string, id: string): Promise<QueueOutcome> {
  const now = Date.now();
  prune(now);
  const entry = entries.get(id);
  const db = database();
  expireUnfinishedAudiobookDownloads(db, now);
  const saved = db.prepare("SELECT state, retry_after FROM audiobook_downloads WHERE user_id = ? AND id = ?").get(owner, id);
  if (saved) return audioReceipt(id, String(saved.state), saved.retry_after as number | null);
  if (!entry?.audio || entry.owner !== owner || entry.hydra !== settings.hydra.href) return { id, status: "expired" };
  const { title, author, hardcoverId } = entry.audio;
  const fingerprint = createHash("sha256").update(entry.hydra).update("\0").update(entry.downloadId).digest("hex");
  const existing = db.prepare(`
    SELECT state, retry_after FROM audiobook_downloads WHERE user_id = ? AND (
      (release_id = ? AND state != 'rejected' AND (state != 'held' OR retry_after IS NOT NULL)) OR
      (hardcover_id = ? AND (state IN ('submitting', 'sent', 'unknown', 'importing') OR
        (state = 'held' AND retry_after IS NOT NULL)))
    ) ORDER BY created_at DESC LIMIT 1
  `);
  const prior = existing.get(owner, fingerprint, hardcoverId);
  if (prior) return audioReceipt(id, String(prior.state), prior.retry_after as number | null);
  const reserved = db.prepare(`
    INSERT OR IGNORE INTO audiobook_downloads (id, user_id, release_id, title, author, hardcover_id, state, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'submitting', ?)
  `).run(id, owner, fingerprint, title, author, hardcoverId, now);
  if (!reserved.changes) {
    const winner = existing.get(owner, fingerprint, hardcoverId);
    return winner ? audioReceipt(id, String(winner.state), winner.retry_after as number | null) : { id, status: "unknown" };
  }
  entry.audioSend = (async () => {
    const receipt = await queueSabRelease(settings, entry, AUDIOBOOK_DOWNLOAD_CATEGORY, "firelight-audio-" + id);
    db.prepare("UPDATE audiobook_downloads SET state = ?, sab_id = ? WHERE id = ? AND state = 'submitting'")
      .run(receipt.status, receipt.sabId ?? null, id);
    entry.status = receipt.status;
    return { id, status: receipt.status };
  })();
  return entry.audioSend;
}
