// Deleting a book file (docs/architecture.md, "Removing books"). Only in a
// folder the operator made writable (FIRELIGHT_BOOKS_WRITABLE), and never at
// once: the book's files (or the download folder holding only them) move to
// "<writable folder>/.firelight-deleted/<id>/", which scans skip. They can be
// put back for KEEP_DAYS; after that they are deleted for good. Places and
// bookmarks are kept, so a book that comes back opens where the reader was.
// Plain .ts with relative imports, so unit tests run it directly.

import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { nowIso, transaction, type Database } from "../db/database.ts";
import { reconcileBooks } from "./scan.ts";

export const KEEP_DAYS = 30;
export const TRASH = ".firelight-deleted";

export type DeleteCode = "unknown_book" | "no_file" | "not_writable" | "in_the_way" | "unknown_deletion" | "move_failed" | "busy";

/** A delete or restore that did not happen; nothing was changed. `message` is plain language. */
export class DeleteRefused extends Error {
  readonly code: DeleteCode;
  constructor(code: DeleteCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type DeletedBook = {
  id: string;
  bookId: string;
  title: string;
  author: string | null;
  deletedAt: string;
  /** When the files are deleted for good. */
  purgeAt: string;
};

type Moves = { root: string; moves: Array<{ from: string; to: string }>; files: string[] };

/** "_Usenet", " _Usenet/ " → "_Usenet". Empty, absolute or climbing entries are dropped. */
export function writableFolders(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((item) => item.trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, ""))
    .filter((item) => item && !item.split("/").some((part) => part === ".." || part === "." || part.startsWith(".")));
}

const rootOf = (rel: string, writable: readonly string[]) => writable.find((root) => rel.startsWith(`${root}/`)) ?? null;

/** The present files of a book: every copy of every edition. */
function filesOf(db: Database, sourceId: string, bookId: string): string[] {
  return (db.prepare(
    `SELECT f.path FROM book_files f JOIN editions e ON e.id = f.edition_id
     WHERE f.source_id = ? AND e.book_id = ? AND f.missing_since IS NULL ORDER BY f.path`,
  ).all(sourceId, bookId) as Array<{ path: string }>).map((row) => row.path);
}

/** Books whose every present file is in one writable folder: what an admin may delete. */
export function deletableBooks(db: Database, sourceId: string, writable: readonly string[]): Set<string> {
  const result = new Set<string>();
  if (!writable.length) return result;
  const rows = db.prepare(
    `SELECT e.book_id, f.path FROM book_files f JOIN editions e ON e.id = f.edition_id
     JOIN books b ON b.id = e.book_id
     WHERE f.source_id = ? AND f.missing_since IS NULL AND b.missing_since IS NULL`,
  ).all(sourceId) as Array<{ book_id: string; path: string }>;
  const roots = new Map<string, Set<string | null>>();
  for (const row of rows) {
    const set = roots.get(row.book_id) ?? new Set<string | null>();
    set.add(rootOf(row.path, writable));
    roots.set(row.book_id, set);
  }
  for (const [bookId, set] of roots) if (set.size === 1 && !set.has(null)) result.add(bookId);
  return result;
}

/** What a downloader leaves beside a book: release notes, covers, checksums, metadata. */
const SIDECARS = new Set([".nfo", ".jpg", ".jpeg", ".png", ".gif", ".webp", ".opf", ".sfv", ".srr", ".nzb", ".md5", ".sha1", ".url"]);

/**
 * True when a download folder holds nothing but this book's own files (at
 * least one of them) and the downloader's sidecar files. Anything else (an
 * archive, an audiobook, another book, a file FireLight does not know) keeps
 * the folder where it is, and only the book's files move.
 */
async function onlyThisBook(absolute: string, base: string, own: ReadonlySet<string>): Promise<boolean> {
  let mine = 0;
  const stack = [absolute];
  while (stack.length) {
    const dir = stack.pop() as string;
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(child);
        continue;
      }
      if (!entry.isFile()) return false;
      const rel = path.relative(base, child).split(path.sep).join("/");
      if (own.has(rel)) mine += 1;
      else if (!SIDECARS.has(path.extname(entry.name).toLowerCase())) return false;
    }
  }
  return mine > 0;
}

const exists = (absolute: string) => fsp.lstat(absolute).then(() => true, () => false);

/** Moves a file or folder; across file systems, copies (keeping times) and then removes the original. */
async function move(from: string, to: string): Promise<void> {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    // Copied under a temporary name first, so a failed copy never looks like the real thing.
    const temporary = path.join(path.dirname(to), `.firelight-moving-${randomBytes(6).toString("hex")}`);
    try {
      await fsp.cp(from, temporary, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
      await fsp.rename(temporary, to);
    } catch (failure) {
      await fsp.rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      throw failure;
    }
    await fsp.rm(from, { recursive: true });
  }
}

/** Removes empty folders from `rel`'s parent up to (not including) `stop`. */
async function pruneEmpty(dir: string, rel: string, stop: string): Promise<void> {
  let current = path.posix.dirname(rel);
  while (current !== stop && current.startsWith(`${stop}/`)) {
    try {
      await fsp.rmdir(path.join(dir, current));
    } catch {
      return;
    }
    current = path.posix.dirname(current);
  }
}

/**
 * Deletes a book file: moves it out of the library folder and takes the book
 * out of the library for every reader at once. The caller makes sure no scan
 * of this source runs meanwhile.
 */
export async function deleteBookFile(
  db: Database,
  sourceId: string,
  bookId: string,
  options: { dir: string; writable: readonly string[]; by: string; now?: () => number },
): Promise<DeletedBook> {
  const now = options.now ?? Date.now;
  const book = db.prepare(
    `SELECT b.title, b.author FROM books b JOIN series s ON s.id = b.series_id WHERE b.id = ? AND s.source_id = ? AND b.missing_since IS NULL`,
  ).get(bookId, sourceId) as { title: string; author: string | null } | undefined;
  if (!book) throw new DeleteRefused("unknown_book", "That book is not in the library.");
  const files = filesOf(db, sourceId, bookId);
  if (!files.length) throw new DeleteRefused("no_file", "This book has no file in the books folder to delete.");
  const roots = new Set(files.map((file) => rootOf(file, options.writable)));
  if (roots.size !== 1 || roots.has(null)) {
    throw new DeleteRefused("not_writable", "This book's file is in a folder FireLight is not allowed to change.");
  }
  const root = [...roots][0] as string;
  const id = `d_${randomBytes(10).toString("hex")}`;
  const trash = `${root}/${TRASH}/${id}`;

  // A download folder holding only this book's files moves whole; otherwise each file moves.
  const own = new Set(files);
  const sources = new Set<string>();
  for (const file of files) {
    const parts = file.slice(root.length + 1).split("/");
    const folder = parts.length > 1 ? `${root}/${parts[0]}` : null;
    if (folder && !sources.has(folder) && (await onlyThisBook(path.join(options.dir, folder), options.dir, own).catch(() => false))) {
      sources.add(folder);
      continue;
    }
    if (!folder || ![...sources].some((source) => file.startsWith(`${source}/`))) sources.add(file);
  }
  const moves = [...sources].map((from) => ({ from, to: `${trash}/${from.slice(root.length + 1)}` }));

  // Recorded before anything moves: whatever happens next, files in the trash
  // always have a record, so they can be put back or purged.
  const at = new Date(now()).toISOString();
  const record: Moves = { root, moves, files };
  db.prepare(
    `INSERT INTO deleted_books (id, source_id, book_id, title, author, moves_json, deleted_by, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, sourceId, bookId, book.title, book.author, JSON.stringify(record), options.by, at);

  const done: typeof moves = [];
  try {
    for (const step of moves) {
      await move(path.join(options.dir, step.from), path.join(options.dir, step.to));
      done.push(step);
    }
  } catch {
    // Put back what already moved; nothing else changed.
    const undone = [];
    for (const step of done.reverse()) {
      undone.push(await move(path.join(options.dir, step.to), path.join(options.dir, step.from)).then(() => true, () => false));
    }
    if (undone.every(Boolean)) {
      db.prepare("DELETE FROM deleted_books WHERE id = ?").run(id);
      await fsp.rm(path.join(options.dir, trash), { recursive: true, force: true }).catch(() => undefined);
    }
    throw new DeleteRefused("move_failed", "The book's file could not be moved out of the books folder. Nothing was deleted.");
  }
  for (const step of moves) await pruneEmpty(options.dir, step.from, root);

  transaction(db, () => {
    const mark = db.prepare("UPDATE book_files SET missing_since = ? WHERE source_id = ? AND path = ?");
    for (const file of files) mark.run(at, sourceId, file);
    db.prepare("UPDATE books SET missing_since = ?, file_missing_since = coalesce(file_missing_since, ?), updated_at = ? WHERE id = ?").run(
      at, at, at, bookId,
    );
  });
  return { id, bookId, title: book.title, author: book.author, deletedAt: at, purgeAt: purgeAt(at) };
}

const purgeAt = (deletedAt: string) => new Date(Date.parse(deletedAt) + KEEP_DAYS * 86_400_000).toISOString();

type DeletedRow = { id: string; book_id: string; title: string; author: string | null; moves_json: string; deleted_at: string };

/** Deleted books that can still be put back, newest first. */
export function listDeleted(db: Database, sourceId: string): DeletedBook[] {
  return (db.prepare(
    `SELECT id, book_id, title, author, moves_json, deleted_at FROM deleted_books
     WHERE source_id = ? AND restored_at IS NULL AND purged_at IS NULL ORDER BY deleted_at DESC`,
  ).all(sourceId) as DeletedRow[]).map((row) => ({
    id: row.id,
    bookId: row.book_id,
    title: row.title,
    author: row.author,
    deletedAt: row.deleted_at,
    purgeAt: purgeAt(row.deleted_at),
  }));
}

/** Puts a deleted book's files back where they were; the book returns to the library with the same id. */
export async function restoreBookFile(
  db: Database,
  sourceId: string,
  deletionId: string,
  options: { dir: string; now?: () => number },
): Promise<{ bookId: string }> {
  const now = options.now ?? Date.now;
  const row = db.prepare(
    "SELECT id, book_id, title, author, moves_json, deleted_at FROM deleted_books WHERE id = ? AND source_id = ? AND restored_at IS NULL AND purged_at IS NULL",
  ).get(deletionId, sourceId) as DeletedRow | undefined;
  if (!row) throw new DeleteRefused("unknown_deletion", "That book can no longer be put back.");
  const record = JSON.parse(row.moves_json) as Moves;
  // Only what is in the trash goes back (an interrupted delete may have moved part of it).
  const steps: Moves["moves"] = [];
  for (const step of record.moves) if (await exists(path.join(options.dir, step.to))) steps.push(step);
  for (const step of steps) {
    if (await exists(path.join(options.dir, step.from))) {
      throw new DeleteRefused("in_the_way", "Something with the same name is back in the books folder. Nothing was changed.");
    }
  }
  const done: Moves["moves"] = [];
  try {
    for (const step of steps) {
      await move(path.join(options.dir, step.to), path.join(options.dir, step.from));
      done.push(step);
    }
  } catch {
    for (const step of done.reverse()) await move(path.join(options.dir, step.from), path.join(options.dir, step.to)).catch(() => undefined);
    throw new DeleteRefused("move_failed", "The book's file could not be put back. Nothing was changed.");
  }
  await fsp.rm(path.join(options.dir, record.root, TRASH, row.id), { recursive: true, force: true }).catch(() => undefined);
  const at = new Date(now()).toISOString();
  transaction(db, () => {
    const mark = db.prepare("UPDATE book_files SET missing_since = NULL, last_seen_at = ? WHERE source_id = ? AND path = ?");
    for (const file of record.files) mark.run(at, sourceId, file);
    db.prepare("UPDATE deleted_books SET restored_at = ? WHERE id = ?").run(at, row.id);
  });
  // The book's file is present again: it returns to the library.
  reconcileBooks(db, sourceId, Number.POSITIVE_INFINITY, at);
  return { bookId: row.book_id };
}

/** Deletes for good the files of books deleted more than KEEP_DAYS ago. Never throws. */
export async function purgeDeleted(
  db: Database,
  sourceId: string,
  options: { dir: string; writable: readonly string[]; now?: () => number },
): Promise<number> {
  const now = options.now ?? Date.now;
  const before = new Date(now() - KEEP_DAYS * 86_400_000).toISOString();
  const rows = db.prepare(
    "SELECT id, moves_json FROM deleted_books WHERE source_id = ? AND restored_at IS NULL AND purged_at IS NULL AND deleted_at <= ?",
  ).all(sourceId, before) as Array<{ id: string; moves_json: string }>;
  let purged = 0;
  for (const row of rows) {
    try {
      const { root } = JSON.parse(row.moves_json) as Moves;
      // Only ever this deletion's own folder inside the hidden trash folder.
      if (!/^d_[0-9a-f]{20}$/.test(row.id) || !options.writable.includes(root)) continue;
      // An unmounted folder shows no trash: nothing is marked purged until it really is.
      const folder = path.join(options.dir, root, TRASH, row.id);
      if (!(await exists(folder))) continue;
      await fsp.rm(folder, { recursive: true });
      db.prepare("UPDATE deleted_books SET purged_at = ? WHERE id = ?").run(nowIso(), row.id);
      purged += 1;
    } catch {
      // Tried again after the next scan.
    }
  }
  return purged;
}
