import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { DOWNLOAD_CATEGORY } from "../books/download-intake.ts";
import type { BookDestination } from "../books/destination.ts";
import {
  hydraDownloadUrl, sabQueueReceipt, type BookRelease, type QueueOutcome,
} from "../usenet.ts";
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

export async function searchBooks(settings: BookSearchSettings, owner: string, query: string): Promise<BookRelease[]> {
  const matches = await fetchHydraReleases(settings, query, AbortSignal.timeout(30_000));
  const now = Date.now();
  prune(now);
  // A confirmed rejection can be tried again after a new search. Replaying
  // the old ID still returns the original outcome.
  const known = new Map([...entries.values()]
    .filter((entry) => entry.owner === owner && entry.hydra === settings.hydra.href && entry.status !== "rejected")
    .map((entry) => [entry.downloadId, entry]));
  const searchIds = new Set(matches.map(({ downloadId }) => downloadId));
  const extra = matches.filter(({ downloadId }) => !known.has(downloadId)).length;
  // Old unsubmitted results can be searched again. Keep receipts through their TTL.
  for (const [id, entry] of entries) {
    if (entries.size + extra <= MAX_RELEASES) break;
    if (!entry.send && (entry.owner !== owner || entry.hydra !== settings.hydra.href || !searchIds.has(entry.downloadId))) entries.delete(id);
  }
  if (entries.size + extra > MAX_RELEASES) throw new Error("Book search temporarily busy");
  return matches.map(({ downloadId, ...release }) => {
    let entry = known.get(downloadId);
    if (!entry) {
      entry = { id: randomUUID(), hydra: settings.hydra.href, downloadId, owner, expires: now + TTL };
      entries.set(entry.id, entry);
    } else if (!entry.send) {
      entry.expires = now + TTL;
    }
    return { id: entry.id, ...release };
  });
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
  let receipt: ReturnType<typeof sabQueueReceipt> = { status: "unknown" };
  try {
    const response = await fetch(new URL("api", settings.sab), {
      method: "POST",
      body: new URLSearchParams({
        mode: "addurl", cat: DOWNLOAD_CATEGORY, nzbname: "firelight-" + id, output: "json", apikey: settings.sabKey,
        name: hydraDownloadUrl(settings.hydra, entry.downloadId, settings.hydraKey).href,
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) receipt = sabQueueReceipt(await readJson(response, 32 * 1024));
  } catch {
    // A network failure after submission leaves its outcome unknown.
  }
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
