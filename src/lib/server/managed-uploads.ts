import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { canSee, ensureFamilySource, type Reader } from "../accounts/users.ts";
import { BOOK_FORMATS, maxBytesFor, sameFile, type ImportRequest } from "../books/contract.ts";
import { FAMILY_SOURCE, SHARED_UPLOADS_ID, UPLOAD_CHUNK_BYTES, uploadSourceId, type BookDestination, type UploadDestination } from "../books/destination.ts";
import { DOWNLOAD_SETTLE_MS, type IntakeBook } from "../books/download-intake.ts";
import { recordImport, WithdrawnBookImport } from "../books/scan.ts";
import { transaction } from "../db/database.ts";
import { dataDir } from "./config.ts";
import { database, importBook } from "./library.ts";

const KEEP_MS = 60 * 60 * 1000;
const DISK_RESERVE = 128 * 1024 * 1024;
const active = new Set<string>();

type Upload = { id: string; user_id: string; source_id: string; name: string; bytes: number; book_id: string | null };
type UploadResult = { bookId: string; duplicate: boolean };

export class UploadProblem extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class WithdrawnUpload extends UploadProblem {
  constructor() {
    super(409, "This book was withdrawn. You can restore it from Edit library.");
  }
}

function locations(upload: Pick<Upload, "id" | "source_id" | "name">) {
  const root = path.join(dataDir(), "managed-books");
  const stage = path.join(root, ".incoming", upload.id);
  const library = path.join(root, upload.source_id);
  const saved = path.join(library, "files", upload.id);
  return { root, stage, library, saved, partial: path.join(stage, upload.name), final: path.join(saved, upload.name) };
}

function safeName(filename: string) {
  const original = filename.split(/[\\/]/).at(-1)?.normalize("NFC") ?? "";
  const ext = path.extname(original).toLowerCase();
  if (!Object.hasOwn(BOOK_FORMATS, ext)) throw new UploadProblem(415, "Choose an EPUB, text PDF, TXT, RTF, MOBI, or Kindle book file.");
  const stem = original.slice(0, -ext.length).replace(/[<>:"|?*\p{Cc}]/gu, "_").trim().slice(0, 100);
  return (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? "_" + stem : stem || "Book") + ext;
}

function getUpload(reader: Reader, id: string): Upload {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new UploadProblem(404, "That upload was not found.");
  const row = database().prepare("SELECT id, user_id, source_id, name, bytes, book_id FROM managed_uploads WHERE id = ? AND user_id = ?")
    .get(id, reader.id) as Upload | undefined;
  if (!row) throw new UploadProblem(404, "That upload was not found.");
  if (row.source_id === FAMILY_SOURCE && !reader.admin) throw new UploadProblem(403, "Only an administrator can add to the Family shelf.");
  if (!canSee(reader.sources, row.source_id)) throw new UploadProblem(403, "You no longer have access to that library.");
  return row;
}

async function removeFile(file: string, dir: string) {
  await fs.unlink(file).catch(() => undefined);
  await fs.rmdir(dir).catch(() => undefined);
}

async function expireUploads() {
  if (active.has("cleanup")) return;
  active.add("cleanup");
  try {
    const db = database();
    const rows = db.prepare("SELECT id, user_id, source_id, name, bytes, book_id FROM managed_uploads WHERE updated_at < ?")
      .all(Date.now() - KEEP_MS) as Upload[];
    for (const row of rows) {
      if (active.has(row.id)) continue;
      active.add(row.id);
      try {
        const files = locations(row);
        await removeFile(files.partial, files.stage);
        if (!row.book_id) await removeFile(files.final, files.saved);
        db.prepare("DELETE FROM managed_uploads WHERE id = ?").run(row.id);
      } finally {
        active.delete(row.id);
      }
    }
  } finally {
    active.delete("cleanup");
  }
}

export function startUpload(reader: Reader, name: string, bytes: number, destination: UploadDestination) {
  if (destination === "family" && !reader.admin) throw new UploadProblem(403, "Only an administrator can add to the Family shelf.");
  if (destination === "shared" && !canSee(reader.sources, SHARED_UPLOADS_ID)) {
    throw new UploadProblem(403, "Ask an administrator for access to the shared library.");
  }
  if (destination === "family") ensureFamilySource(database());
  return reserveUpload(reader.id, uploadSourceId(reader.id, destination), name, bytes, destination === "private");
}

async function reserveUpload(userId: string, sourceId: string, name: string, bytes: number, privateSource = false) {
  const filename = safeName(name);
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxBytesFor(BOOK_FORMATS[path.extname(filename)])) {
    throw new UploadProblem(413, "That file is empty or too large.");
  }
  await expireUploads();
  const id = randomUUID();
  const files = locations({ id, source_id: sourceId, name: filename });
  await fs.mkdir(path.dirname(files.stage), { recursive: true, mode: 0o700 });
  const disk = await fs.statfs(files.root);
  const db = database();
  const outstanding = db.prepare(`
    SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS total,
      COALESCE(SUM(user_id = ?), 0) AS owned
    FROM managed_uploads WHERE book_id IS NULL
  `).get(userId) as { bytes: number; total: number; owned: number };
  if (outstanding.owned >= 4 || outstanding.total >= 32) throw new UploadProblem(429, "Too many uploads are waiting. Finish or cancel one first.");
  if (bytes + outstanding.bytes + DISK_RESERVE > disk.bavail * disk.bsize) {
    throw new UploadProblem(507, "There isn’t enough free space to add this book.");
  }
  if (privateSource) {
    db.prepare(`
      INSERT OR IGNORE INTO sources (id, kind, label, created_at, owner_user_id)
      VALUES (?, 'upload', 'Private library', ?, ?)
    `).run(sourceId, new Date().toISOString(), userId);
  }
  db.prepare("INSERT INTO managed_uploads (id, user_id, source_id, name, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, userId, sourceId, filename, bytes, Date.now());
  try {
    await fs.mkdir(files.stage, { mode: 0o700 });
    const file = await fs.open(/*turbopackIgnore: true*/ files.partial, "wx", 0o600);
    await file.close();
  } catch (error) {
    db.prepare("DELETE FROM managed_uploads WHERE id = ?").run(id);
    await removeFile(files.partial, files.stage);
    throw error;
  }
  return { id };
}

async function withUpload<T>(reader: Reader, id: string, work: (row: Upload) => Promise<T>): Promise<T> {
  const row = getUpload(reader, id);
  if (active.has(id)) throw new UploadProblem(409, "FireLight is still processing that upload. Try again.");
  active.add(id);
  try {
    return await work(row);
  } finally {
    active.delete(id);
  }
}

async function chunkBytes(request: Request, limit: number): Promise<Buffer> {
  const stream = request.body?.getReader();
  if (!stream || Number(request.headers.get("content-length")) > limit) throw new UploadProblem(413, "This part of the upload is too large.");
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await stream.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await stream.cancel().catch(() => undefined);
      throw new UploadProblem(413, "This part of the upload is too large.");
    }
    chunks.push(Buffer.from(value));
  }
  if (!size) throw new UploadProblem(400, "A part of the upload was empty.");
  return Buffer.concat(chunks, size);
}

export function appendUpload(reader: Reader, id: string, offset: number, request: Request) {
  return withUpload(reader, id, async (row) => {
    const limit = Math.min(UPLOAD_CHUNK_BYTES, row.bytes - offset);
    if (row.book_id || !Number.isSafeInteger(offset) || offset < 0 || limit < 1) {
      throw new UploadProblem(409, "This upload cannot accept more data.");
    }
    const bytes = await chunkBytes(request, limit);
    const { partial } = locations(row);
    const file = await fs.open(/*turbopackIgnore: true*/ partial, "r+");
    try {
      const { size } = await file.stat();
      if (offset > size) throw new UploadProblem(409, "Part of this upload is missing. Try adding the file again.");
      // Repeats after a lost connection must contain the same bytes.
      const overlap = Math.min(bytes.length, size - offset);
      if (overlap) {
        const existing = Buffer.alloc(overlap);
        const { bytesRead } = await file.read(existing, 0, overlap, offset);
        if (bytesRead !== overlap || !existing.equals(bytes.subarray(0, overlap))) {
          throw new UploadProblem(409, "This upload has changed. Try adding the file again.");
        }
      }
      let written = overlap;
      while (written < bytes.length) {
        const { bytesWritten } = await file.write(bytes, written, bytes.length - written, offset + written);
        if (!bytesWritten) throw new UploadProblem(507, "Couldn’t write this file to storage.");
        written += bytesWritten;
      }
      await file.sync();
    } finally {
      await file.close();
    }
    database().prepare("UPDATE managed_uploads SET updated_at = ? WHERE id = ?").run(Date.now(), id);
    return { offset: offset + bytes.length };
  });
}

export function discardUpload(reader: Reader, id: string) {
  return withUpload(reader, id, async (row) => {
    if (row.book_id) return;
    const files = locations(row);
    await removeFile(files.partial, files.stage);
    await removeFile(files.final, files.saved);
    database().prepare("DELETE FROM managed_uploads WHERE id = ?").run(id);
  });
}

/** Copy a completed downloader file into the same private storage used by uploads. */
export async function importCompletedFile(
  reader: Reader, book: IntakeBook, destination: BookDestination, authorized: (sourceId: string) => boolean,
): Promise<UploadResult> {
  const { file } = book;
  const ready = await fs.lstat(/*turbopackIgnore: true*/ file, { bigint: true });
  const expected = { size: Number(ready.size), mtimeMs: Number(ready.mtimeMs), dev: String(ready.dev), ino: String(ready.ino) };
  if (!ready.isFile() || expected.size !== book.size || expected.mtimeMs !== book.mtimeMs ||
      await fs.realpath(/*turbopackIgnore: true*/ file) !== file || Date.now() - expected.mtimeMs < DOWNLOAD_SETTLE_MS) {
    throw new UploadProblem(409, "This download is still changing.");
  }
  const sourceId = uploadSourceId(reader.id, destination);
  return copyOriginal(reader.id, sourceId, file, expected, () => startUpload(reader, path.basename(file), expected.size, destination), authorized);
}

type OriginalIdentity = Pick<ImportRequest, "size" | "mtimeMs" | "dev" | "ino">;
type ReviewedCopy = { sha256: string; onRecorded: (bookId: string) => void };

async function copyOriginal(
  userId: string, sourceId: string, file: string, expected: OriginalIdentity,
  reserve: () => Promise<{ id: string }>, authorized: (sourceId: string) => boolean, review?: ReviewedCopy,
): Promise<UploadResult> {
  const handle = await fs.open(/*turbopackIgnore: true*/ file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  // Starting a private upload may have just created this reader's library.
  const owner: Reader = { id: userId, sources: new Set([sourceId]) };
  let id: string | undefined;
  try {
    if (!sameFile(await handle.stat({ bigint: true }), expected)) throw new UploadProblem(409, "This download is still changing.");
    ({ id } = await reserve());
    if (!authorized(sourceId)) throw new UploadProblem(403, "You no longer have access to that library.");
    await withUpload(owner, id, async (row) => {
      const { partial } = locations(row);
      await pipeline(handle.createReadStream({ autoClose: false, end: expected.size - 1 }), createWriteStream(/*turbopackIgnore: true*/ partial, { flags: "r+" }));
      if (!sameFile(await handle.stat({ bigint: true }), expected)) throw new UploadProblem(409, "This download is still changing.");
      const original = await fs.open(/*turbopackIgnore: true*/ partial, "r+");
      try { await original.sync(); } finally { await original.close(); }
    });
    return await finishUpload(owner, id, authorized, review);
  } catch (error) {
    if (id) await discardUpload(owner, id).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
}

/** Copy an exact uploaded edition and record its delivery with the catalog write. */
export async function copyReviewedUpload(
  userId: string, destination: string, original: { sourceId: string; file: string; sha256: string; size: number },
  authorized: (sourceId: string) => boolean, onRecorded: ReviewedCopy["onRecorded"],
): Promise<UploadResult> {
  const root = await fs.realpath(/*turbopackIgnore: true*/ path.join(dataDir(), "managed-books", original.sourceId));
  const file = path.resolve(root, ...original.file.split("/"));
  const relative = path.relative(root, file);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative) ||
      await fs.realpath(/*turbopackIgnore: true*/ file) !== file) throw new UploadProblem(409, "The reviewed original is unavailable.");
  const stat = await fs.lstat(/*turbopackIgnore: true*/ file, { bigint: true });
  if (!stat.isFile() || Number(stat.size) !== original.size) throw new UploadProblem(409, "The reviewed original changed. Upload it again.");
  const expected = { size: Number(stat.size), mtimeMs: Number(stat.mtimeMs), dev: String(stat.dev), ino: String(stat.ino) };
  return copyOriginal(userId, destination, file, expected,
    () => reserveUpload(userId, destination, path.basename(file), expected.size), authorized, { sha256: original.sha256, onRecorded });
}

export function finishUpload(
  reader: Reader, id: string, authorized: (sourceId: string) => boolean, review?: ReviewedCopy,
): Promise<UploadResult> {
  return withUpload(reader, id, async (row) => {
    if (row.book_id) return { bookId: row.book_id, duplicate: false };
    const db = database();
    const files = locations(row);
    const partial = await fs.lstat(files.partial, { bigint: true }).catch(() => null);
    // A stopped process may have moved the original before committing the catalog.
    const original = partial ? files.partial : files.final;
    const stat = partial ?? await fs.lstat(original, { bigint: true }).catch(() => null);
    if (!stat?.isFile() || Number(stat.size) !== row.bytes) throw new UploadProblem(409, "The upload is incomplete.");
    const root = await fs.realpath(partial ? files.stage : files.saved);
    const request: ImportRequest = {
      path: original, root, format: BOOK_FORMATS[path.extname(row.name)],
      size: row.bytes, mtimeMs: Number(stat.mtimeMs), dev: String(stat.dev), ino: String(stat.ino),
    };
    const hash = createHash("sha256");
    for await (const part of createReadStream(/*turbopackIgnore: true*/ original)) hash.update(part);
    const sha = hash.digest("hex");
    if (review && sha !== review.sha256) throw new UploadProblem(409, "The reviewed original changed. Upload it again.");
    const duplicate = () => db.prepare(`
      SELECT e.book_id, b.withdrawn_at FROM editions e JOIN books b ON b.id = e.book_id
      WHERE e.source_id = ? AND e.sha256 = ?`).get(row.source_id, sha) as
      { book_id: string; withdrawn_at: string | null } | undefined;
    async function already(book: NonNullable<ReturnType<typeof duplicate>>, file: string, directory: string) {
      if (book.withdrawn_at) throw new WithdrawnUpload();
      transaction(db, () => {
        db.prepare("UPDATE managed_uploads SET book_id = ?, updated_at = ? WHERE id = ?").run(book.book_id, Date.now(), id);
        review?.onRecorded(book.book_id);
      });
      await removeFile(file, directory);
      return { bookId: book.book_id, duplicate: true };
    }
    const known = duplicate();
    if (!authorized(row.source_id)) throw new UploadProblem(403, "Your access changed. Sign in and try again.");
    if (known) return already(known, original, partial ? files.stage : files.saved);
    const result = await importBook(request);
    if (!result.ok) throw new UploadProblem(422, result.message);
    if (partial) {
      await fs.mkdir(path.dirname(files.saved), { recursive: true, mode: 0o700 });
      await fs.rename(files.stage, files.saved);
    }
    const current = await fs.lstat(files.final, { bigint: true });
    if (!current.isFile() || !sameFile(current, request)) throw new UploadProblem(409, "The file changed during the upload.");
    if (!authorized(row.source_id)) throw new UploadProblem(403, "Your access changed. Sign in and try again.");
    const raced = duplicate();
    if (raced) return already(raced, files.final, files.saved);
    try {
      const bookId = recordImport(db, row.source_id, `files/${id}/${row.name}`, sha, result.book, null, new Date().toISOString(),
        { uploadId: id, size: row.bytes, mtimeMs: request.mtimeMs, onRecorded: review?.onRecorded });
      return { bookId, duplicate: false };
    } catch (error) {
      if (error instanceof WithdrawnBookImport) throw new WithdrawnUpload();
      throw error;
    }
  });
}
