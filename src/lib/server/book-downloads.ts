import "server-only";

import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { canSee, getUser, readerOf, type Reader } from "../accounts/users.ts";
import { SHARED_UPLOADS_ID, type BookDestination } from "../books/destination.ts";
import { downloadJobId, intakeFolders, intakeOverlaps, readyIntakeBooks, type IntakeBook } from "../books/download-intake.ts";
import { dataDir, sourceSettings } from "./config.ts";
import { database } from "./library.ts";
import { importCompletedFile, UploadProblem, WithdrawnUpload } from "./managed-uploads.ts";

type Folders = { jobs: string; inbox: string };

type Download = { id: string; user_id: string; destination: BookDestination; state: string };
const queue = new Set<string>();
let refreshing = false;

export function downloadsConfigured(): boolean {
  return Boolean(process.env.FIRELIGHT_BOOK_DOWNLOADS_DIR?.trim());
}

export async function bookDownloadFolders(): Promise<Folders | null> {
  const configured = process.env.FIRELIGHT_BOOK_DOWNLOADS_DIR?.trim();
  if (!configured) return null;
  try {
    const root = await realpath(/*turbopackIgnore: true*/ configured);
    const protectedDirs = await Promise.all([dataDir(), ...sourceSettings().flatMap(setting =>
      setting.kind === "bookfiles" ? [setting.dir] : []
    )].map(async dir => realpath(/*turbopackIgnore: true*/ dir).catch(() => path.resolve(dir))));
    if (intakeOverlaps(root, protectedDirs)) return null;
    const jobs = path.join(root, "jobs");
    const inbox = path.join(root, "inbox");
    for (const folder of [jobs, inbox]) {
      if (!(await lstat(folder)).isDirectory() || await realpath(/*turbopackIgnore: true*/ folder) !== folder) return null;
    }
    return { jobs, inbox };
  } catch {
    return null;
  }
}

function getDownload(id: string): Download | undefined {
  return database().prepare("SELECT id, user_id, destination, state FROM book_downloads WHERE id = ?").get(id) as Download | undefined;
}

function readerFor(userId: string): Reader | null {
  const db = database();
  const user = getUser(db, userId);
  return user && !user.disabledAt ? readerOf(db, user) : null;
}

function writeState(id: string, state: "added" | "held", retryAfter?: number) {
  database().prepare("UPDATE book_downloads SET state = ?, retry_after = ? WHERE id = ?")
    .run(state, retryAfter ?? null, id);
}

async function addCompleted(download: Download, files: IntakeBook[]) {
  if (queue.has(download.id)) throw new UploadProblem(409, "This book is already being added.");
  queue.add(download.id);
  try {
    const reader = readerFor(download.user_id);
    if (!reader || (download.destination === "shared" && !canSee(reader.sources, SHARED_UPLOADS_ID))) {
      throw new UploadProblem(403, "Access to the chosen library has changed.");
    }
    for (const file of files) {
      await importCompletedFile(reader, file, download.destination, source => {
        const current = readerFor(download.user_id);
        return current !== null && canSee(current.sources, source);
      });
    }
    writeState(download.id, "added");
  } catch (error) {
    // Leave the job in its chosen destination. A retry uses existing per-library deduplication.
    const rejected = error instanceof WithdrawnUpload || (error instanceof UploadProblem && error.status === 422);
    writeState(download.id, "held", rejected ? undefined : Date.now() + 60 * 60_000);
    throw error;
  } finally {
    queue.delete(download.id);
  }
}

export async function refreshCompletedDownloads() {
  if (refreshing || !downloadsConfigured()) return;
  refreshing = true;
  try {
    const folders = await bookDownloadFolders();
    if (!folders) return;
    const pending = database().prepare(`
      SELECT id, user_id, destination, state FROM book_downloads
      WHERE release_id IS NOT NULL AND (
        state IN ('submitting', 'sent', 'unknown') OR (state = 'held' AND retry_after <= ?)
      ) ORDER BY created_at
    `).all(Date.now()) as Download[];
    if (!pending.length) return;
    const wanted = new Set(pending.map(job => job.id));
    const candidates = new Map<string, string | null>();
    for await (const name of intakeFolders(folders.jobs)) {
      const id = downloadJobId(name);
      if (id && wanted.has(id)) candidates.set(id, candidates.has(id) ? null : name);
    }
    // The wait spans restarts, including a restart before SAB's queue reply arrived.
    let imports = 0;
    for (const request of pending) {
      const name = candidates.get(request.id);
      if (name === null) writeState(request.id, "held", Date.now() + 60 * 60_000);
      if (!name) continue;
      const files = await readyIntakeBooks(folders.jobs, name).catch(() => null);
      if (!files) continue;
      const ebooks = files.filter(file => !file.name.toLowerCase().endsWith(".txt"));
      const books = ebooks.length ? ebooks : files;
      if (!books.length) {
        writeState(request.id, "held");
        continue;
      }
      await addCompleted(request, books).catch(error => {
        // Keep the operator log useful without disclosing a private title or path.
        console.warn("FireLight: completed book download held", error instanceof UploadProblem ? error.status : "file unavailable");
      });
      if (++imports >= 10) break;
    }
  } catch {
    // A disconnected intake mount is retried by the next refresh.
  } finally {
    refreshing = false;
  }
}

async function inboxFiles(root: string, userId: string, wanted?: string): Promise<IntakeBook[]> {
  const results: IntakeBook[] = [];
  for await (const folder of intakeFolders(root)) {
    // Reserved FireLight job names never qualify for manual placement.
    if (/^firelight-(?:audio-)?[0-9a-f-]{36}/i.test(folder)) continue;
    const books = await readyIntakeBooks(root, folder).catch(() => null);
    for (const file of books ?? []) {
      if (wanted && file.id !== wanted) continue;
      const job = getDownload("inbox-" + file.id);
      if (job && (job.state === "added" || job.user_id !== userId)) continue;
      results.push(file);
      if (wanted || results.length >= 50) return results;
    }
  }
  return results;
}

export async function listInbox(userId: string) {
  const folders = await bookDownloadFolders();
  if (!folders) throw new UploadProblem(503, "The completed book folders are unavailable.");
  const files = await inboxFiles(folders.inbox, userId);
  return files.map(({ id, name, size }) => ({
    id, name, size, destination: getDownload("inbox-" + id)?.destination,
  }));
}

export async function addInboxBook(reader: Reader, fileId: string, destination: BookDestination) {
  const folders = await bookDownloadFolders();
  if (!folders) throw new UploadProblem(503, "The completed book folders are unavailable.");
  if (destination === "shared" && !canSee(reader.sources, SHARED_UPLOADS_ID)) {
    throw new UploadProblem(403, "Ask an administrator for shared library access.");
  }
  const id = "inbox-" + fileId;
  const existing = getDownload(id);
  if (existing && (existing.user_id !== reader.id || existing.destination !== destination)) {
    throw new UploadProblem(409, "This book was already assigned to a library.");
  }
  if (existing?.state === "added") return;
  const [file] = await inboxFiles(folders.inbox, reader.id, fileId);
  if (!file) throw new UploadProblem(404, "This download is no longer ready to add.");

  const db = database();
  db.prepare(
    "INSERT OR IGNORE INTO book_downloads (id, user_id, destination, state, created_at) VALUES (?, ?, ?, 'sent', ?)",
  ).run(id, reader.id, destination, Date.now());
  const job = getDownload(id)!;
  if (job.user_id !== reader.id || job.destination !== destination) {
    throw new UploadProblem(409, "This book was already assigned to a library.");
  }
  if (job.state !== "added") await addCompleted(job, [file]);
}
