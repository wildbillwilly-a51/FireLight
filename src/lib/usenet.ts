// Hydra's JSON version of a Newznab feed. Only the fields shown to the
// reader are carried forward. Its download URL is handled on the server.

import { AUDIOBOOK_DOWNLOAD_MAX_BYTES } from "./audiobook-downloads.ts";

export type ReleaseKind = "ebook" | "audiobook";

export type BookRelease = { id: string; title: string; size: number | null; format: string | null };
export type QueueOutcome = { id: string; status: "sent" | "rejected" | "unknown" | "expired" | "assigned" | "active" | "ready" | "audio_failed" };

type HydraRelease = Omit<BookRelease, "id"> & { downloadId: string };
type Fields = Record<string, unknown>;

export const MAX_QUERY = 120;
export const MAX_BOOK_SEARCH_FIELD = 512;
export const MAX_SELECTION = 10;
export const SEARCH_LIMIT = 80;

const EDITION_LABEL = /\s*(?:[:–—][^:–—()]*\bedition|\([^()]*\bedition\))\s*$/i;

function searchWords(value: string): string {
  return value.normalize("NFKC").replace(/(\p{L})['’](?=\p{L})/gu, "$1").replace(/[\p{P}\s]+/gu, " ").trim();
}

function fitQuery(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const boundary = value.lastIndexOf(" ", limit);
  return value.slice(0, boundary > 0 ? boundary : limit).replace(/[\uD800-\uDBFF]$/, "");
}

export function bookReleaseQueries(title: string, author: string): string[] {
  const titleOnly = fitQuery(searchWords(title), MAX_QUERY);
  if (!titleOnly) return [];
  const authorWords = searchWords(author);
  const titleAndAuthor = fitQuery(`${titleOnly} ${authorWords}`.trim(), MAX_QUERY);
  const fallback = fitQuery(searchWords(title.replace(EDITION_LABEL, "")), MAX_QUERY) || titleOnly;
  return titleAndAuthor === fallback ? [titleAndAuthor] : [titleAndAuthor, fallback];
}

function record(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

/** An upstream URL supplies only the release ID. SAB gets a new URL on the configured host. */
export function hydraDownloadId(value: unknown, base: URL): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  const path = value.match(/^https?:\/\/[^/?#\\]+(\/[^?#\\]*)/)?.[1];
  if (!path) return null;
  const prefix = new URL("getnzb/api/", base).pathname;
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

export function hydraDownloadUrl(base: URL, id: string, key: string): URL {
  const url = new URL(`getnzb/api/${id}`, base);
  url.searchParams.set("apikey", key);
  return url;
}

const SEPARATORS = /[._-]+/g;
const DISTRACTORS = /\b(?:audio ?books?|mp3|m4b|flac|cbr|cbz)\b/i;
const BOOK_FORMAT = /\b(epub|azw3|mobi|pdf|rtf|txt)\b/i;
const VIDEO_EPISODE = /\bs\d{1,2}(?:e\d{1,3})+\b/i;
const VIDEO_EXTENSION = /\.(?:mkv|mp4|avi)$/i;
const VIDEO_QUALITY = /\b(?:480|720|1080|2160)p\b/i;
const VIDEO_SOURCE = /\b(?:web dl|webrip|bluray|hdtv|x26[45]|hevc)\b/i;

export function parseHydraReleases(body: unknown, base: URL, kind: ReleaseKind = "ebook"): HydraRelease[] {
  const channel = record(record(body).channel);
  if (!channel.response || record(body).error) throw new Error("Invalid Hydra response");
  if (channel.item !== undefined && channel.item !== null && !Array.isArray(channel.item)) throw new Error("Invalid Hydra results");
  const items = Array.isArray(channel.item) ? channel.item : [];
  const found: HydraRelease[] = [];
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  let incompatible = false;
  for (const item of items.slice(0, SEARCH_LIMIT)) {
    const row = record(item);
    if (typeof row.title !== "string") continue;
    const title = row.title.trim().slice(0, 320);
    const words = title.replace(SEPARATORS, " ");
    if (!title) continue;
    const audio = kind === "audiobook";
    if (audio ? !/\bm4b\b/i.test(words) || /\b(?:mp3|flac)\b/i.test(words) : DISTRACTORS.test(words)) continue;
    const format = audio ? "M4B" : words.match(BOOK_FORMAT)?.[1].toUpperCase() ?? null;
    if (!format && (VIDEO_EPISODE.test(words) || VIDEO_EXTENSION.test(title) ||
        (VIDEO_QUALITY.test(words) && VIDEO_SOURCE.test(words)))) continue;
    const downloadId = hydraDownloadId(row.link, base);
    if (!downloadId) {
      incompatible = true;
      continue;
    }
    if (ids.has(downloadId)) continue;
    const attributes = Array.isArray(row.attr) ? row.attr.map((entry) => record(record(entry).attributes)) : [];
    const rawSize = attributes.find(({ name }) => name === "size")?.value ?? record(record(row.enclosure).attributes).length;
    const bytes = typeof rawSize === "number" || typeof rawSize === "string" ? Number(rawSize) : NaN;
    const size = Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
    if (audio && size !== null && size > AUDIOBOOK_DOWNLOAD_MAX_BYTES) continue;
    const duplicate = `${words.toLowerCase().replace(/\s+/g, " ")}\0${size}`;
    if (size !== null && duplicates.has(duplicate)) continue;
    ids.add(downloadId);
    duplicates.add(duplicate);
    found.push({ downloadId, title, size, format });
  }
  if (!found.length && incompatible) throw new Error("Hydra returned incompatible download links");
  return found.sort((a, b) => Number(b.format === "EPUB") - Number(a.format === "EPUB"));
}

/** A queued URL may still fail to download. Only SAB's explicit reply tells us it was sent. */
export function sabQueueStatus(body: unknown): QueueOutcome["status"] {
  return sabQueueReceipt(body).status;
}

export function sabQueueReceipt(body: unknown): { status: "sent" | "rejected" | "unknown"; sabId?: string } {
  const result = record(body);
  if (result.status === false) return { status: "rejected" };
  const sabId = result.status === true && Array.isArray(result.nzo_ids)
    ? result.nzo_ids.find((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id))
    : undefined;
  return sabId ? { status: "sent", sabId } : { status: "unknown" };
}
