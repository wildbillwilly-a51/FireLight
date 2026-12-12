// The book-files source: a read-only scan of the books folder
// (docs/architecture.md, "Scanning and the import contract"). FireLight never
// writes, moves or deletes anything there. Each scan:
//   1. walks the folder (asynchronously, symlinks skipped, bounded);
//   2. records what it saw; files that changed start settling again;
//   3. marks files gone, only after a complete walk and never en masse
//      (that is held until the owner confirms);
//   4. imports settled files, one at a time, in the importer child;
//   5. reconciles each book: current edition still present, switched to
//      another present edition (the downloader's upgrade), or file missing.

import { createHash, randomBytes } from "node:crypto";
import { constants, promises as fsp, type Dirent } from "node:fs";
import path from "node:path";
import { nowIso as isoNow, transaction, type Database } from "../db/database.ts";
import { sha256Hex, stableId } from "../hash.ts";
import type { RunnerReport } from "../library/runners.ts";
import type { Importer } from "./child.ts";
import { BookError } from "./errors.ts";
import type { ImportedBook, Metadata } from "./chapters.ts";
import { BOOK_FORMATS, FORMAT_RANK, IMPORTER_VERSION, LATER_FORMATS, maxBytesFor, sameFile, type ImportFormat } from "./contract.ts";
import { IDENTITY_VERSION, identityKeys, normalizeAuthor, normalizeText, normalizeTitle, titlesAgree, type IdentityKeys } from "./identity.ts";
import { namesFromFile } from "./txt.ts";

export type ScanOptions = {
  dir: string;
  settleMs: number;
  missingDays: number;
  importer: Importer;
  now?: () => number;
  /** No new import starts after this long. */
  budgetMs?: number;
  maxEntries?: number;
  maxDepth?: number;
};

export type ScanReport = RunnerReport & {
  files: number;
  imported: number;
  pending: number;
  failed: number;
  missing: number;
  held: number;
};

const PARTIAL = /(?:\.part|\.tmp|\.temp|\.crdownload|\.download|\.!qb|\.!sab|~)$/i;
const MAX_ATTEMPTS = 3;
/** Hashing one file stops after this long (a slow or stalled disk is retried). */
const HASH_TIME_MS = 30_000;
/** A file untouched this long is complete even on first sight. */
const FIRST_SIGHT_MS = 10 * 60_000;

type Seen = { format: string; size: number; mtimeMs: number; dev: string; ino: string };

type FileRow = {
  path: string;
  format: string;
  size: number;
  mtime_ms: number;
  state: "seen" | "imported" | "duplicate" | "unsupported" | "failed";
  sha256: string | null;
  edition_id: string | null;
  attempts: number;
  missing_since: string | null;
};

type SourceState = {
  held?: { paths: string[]; at: string };
  identityVersion?: number;
  /** Failed date reads per edition (fillMetadata). */
  fillTries?: Record<string, number>;
};

export async function scanBooks(db: Database, sourceId: string, options: ScanOptions): Promise<ScanReport> {
  const now = options.now ?? Date.now;
  const started = now();
  const report: ScanReport = { errors: [], files: 0, imported: 0, pending: 0, failed: 0, missing: 0, held: 0 };
  const iso = () => new Date(now()).toISOString();

  let root: string;
  try {
    const stat = await fsp.stat(options.dir);
    if (!stat.isDirectory()) throw new Error("not a folder");
    root = await fsp.realpath(options.dir);
  } catch {
    report.errors.push("The books folder is missing or cannot be read.");
    finish(db, sourceId, started, report);
    return report;
  }

  // Identity keys computed an older way: recompute them and undo wrong merges.
  if ((readState(db, sourceId).identityVersion ?? 1) < IDENTITY_VERSION) repairIdentity(db, sourceId);

  const walked = await walk(root, options.maxEntries ?? 50_000, options.maxDepth ?? 8);
  report.errors.push(...walked.problems);
  report.files = walked.files.size;

  // 2. Record what was seen.
  const existing = new Map(
    (db.prepare(
      "SELECT path, format, size, mtime_ms, state, sha256, edition_id, attempts, missing_since FROM book_files WHERE source_id = ?",
    ).all(sourceId) as FileRow[]).map((row) => [row.path, row]),
  );
  const settledBefore = new Set<string>();
  transaction(db, () => {
    const at = iso();
    for (const [rel, seen] of walked.files) {
      const row = existing.get(rel);
      const later = BOOK_FORMATS[`.${seen.format}`] ? undefined : (LATER_FORMATS[`.${seen.format}`] ?? seen.format.toUpperCase());
      const state = later ? "unsupported" : "seen";
      const note = later ? `${later} books are not supported yet.` : null;
      if (!row) {
        db.prepare(
          `INSERT INTO book_files (source_id, path, format, size, mtime_ms, state, error, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(sourceId, rel, seen.format, seen.size, seen.mtimeMs, state, note, at, at);
      } else if (row.size !== seen.size || row.mtime_ms !== seen.mtimeMs || row.format !== seen.format) {
        // Changed in place: a new file as far as FireLight is concerned.
        db.prepare(
          `UPDATE book_files SET format = ?, size = ?, mtime_ms = ?, state = ?, sha256 = NULL, edition_id = NULL,
             error_code = NULL, error = ?, attempts = 0, last_seen_at = ?, missing_since = NULL
           WHERE source_id = ? AND path = ?`,
        ).run(seen.format, seen.size, seen.mtimeMs, state, note, at, sourceId, rel);
      } else {
        db.prepare("UPDATE book_files SET last_seen_at = ?, missing_since = NULL WHERE source_id = ? AND path = ?").run(at, sourceId, rel);
        settledBefore.add(rel);
      }
    }
  });

  // 3. Files gone: only a complete walk can say so, and never en masse.
  const present = [...existing.values()].filter((row) => row.missing_since === null);
  const gone = present.filter((row) => !walked.files.has(row.path)).map((row) => row.path);
  if (walked.complete) {
    const suspicious = (gone.length >= 5 && gone.length > present.length / 4) || (walked.files.size === 0 && present.length > 0);
    const state = readState(db, sourceId);
    if (suspicious) {
      state.held = { paths: gone, at: iso() };
      report.held = gone.length;
      report.errors.push(`The books folder looks unmounted: ${gone.length} book files are gone at once.`);
    } else {
      delete state.held;
      const mark = db.prepare("UPDATE book_files SET missing_since = ? WHERE source_id = ? AND path = ? AND missing_since IS NULL");
      transaction(db, () => {
        const at = iso();
        for (const rel of gone) mark.run(at, sourceId, rel);
      });
      report.missing = gone.length;
    }
    writeState(db, sourceId, state);
  }

  // A newer importer tries the files an older one refused, and the files of
  // formats it can now read (other unsupported formats stay as they are).
  db.prepare(
    "UPDATE book_files SET state = 'seen', attempts = 0 WHERE source_id = ? AND state = 'failed' AND coalesce(failed_importer, 1) < ?",
  ).run(sourceId, IMPORTER_VERSION);
  const readable = [...new Set(Object.keys(BOOK_FORMATS).map((extension) => extension.slice(1)))];
  db.prepare(
    `UPDATE book_files SET state = 'seen', error = NULL, error_code = NULL, attempts = 0
     WHERE source_id = ? AND state = 'unsupported' AND format IN (${readable.map(() => "?").join(", ")})`,
  ).run(sourceId, ...readable);

  // 4. Import settled files, oldest first, one at a time, within the budget.
  const budget = options.budgetMs ?? 20_000;
  const candidates = (db.prepare(
    "SELECT path, format, size, mtime_ms, state, sha256, edition_id, attempts, missing_since FROM book_files WHERE source_id = ? AND state = 'seen' AND missing_since IS NULL ORDER BY mtime_ms",
  ).all(sourceId) as FileRow[]).filter((row) => walked.files.has(row.path));
  const work: FileRow[] = [];
  for (const row of candidates) {
    const age = now() - row.mtime_ms;
    // Unchanged since the previous scan and old enough; or, on first sight,
    // untouched for a long time (writing a file always updates its time).
    if ((settledBefore.has(row.path) && age >= options.settleMs) || age >= Math.max(options.settleMs, FIRST_SIGHT_MS)) work.push(row);
    else report.pending += 1;
  }
  const context = { db, sourceId, root, options, report, now, iso, started, budget };
  for (const [index, row] of work.entries()) {
    if (now() - started > budget) {
      report.pending += work.length - index;
      break;
    }
    await importOne(context, row, walked.files.get(row.path) as Seen, null);
  }

  // 5. Reconcile books; switch editions whose files are all gone (budget allowing).
  const switches = reconcileBooks(db, sourceId, options.missingDays, iso());
  for (const job of switches) {
    if (now() - started > budget) {
      report.pending += 1;
      continue;
    }
    const seen = walked.files.get(job.path);
    const row = db.prepare(
      "SELECT path, format, size, mtime_ms, state, sha256, edition_id, attempts, missing_since FROM book_files WHERE source_id = ? AND path = ?",
    ).get(sourceId, job.path) as FileRow | undefined;
    if (seen && row) await importOne(context, row, seen, job.bookId);
  }

  // 6. Fill in publication details and covers for earlier imports.
  const unfilled = await fillMetadata(context, walked.files);

  report.failed = (db.prepare("SELECT count(*) AS n FROM book_files WHERE source_id = ? AND state = 'failed' AND missing_since IS NULL").get(sourceId) as { n: number }).n;
  report.again = report.pending > 0 || unfilled > 0;
  finish(db, sourceId, started, report);
  return report;
}

/** Formats that can supply publication details and embedded covers. */
const RICH_METADATA_FORMATS = new Set(["epub", "mobi", "azw3"]);

/**
 * Fills publication date, author "file as" name and artwork for older current
 * editions, within the scan budget. Existing chapters, revisions and identity
 * are preserved. Only files whose bytes still match the edition are read again.
 */
async function fillMetadata(context: Context & { started: number; budget: number }, files: Map<string, Seen>): Promise<number> {
  const { db, sourceId, root, options, now } = context;
  const editions = db.prepare(
    `SELECT e.id, e.sha256, e.format, json_type(e.metadata_json, '$.published') IS NULL AS needs_date
     FROM editions e JOIN books b ON b.edition_id = e.id JOIN series s ON s.id = b.series_id
     LEFT JOIN edition_covers c ON c.edition_id = e.id
     WHERE s.source_id = ? AND (
       json_type(e.metadata_json, '$.published') IS NULL OR
       (e.format IN ('epub', 'mobi', 'azw3') AND c.edition_id IS NULL)
     ) ORDER BY e.imported_at`,
  ).all(sourceId) as Array<{ id: string; sha256: string; format: string; needs_date: number }>;
  const save = (edition: (typeof editions)[number], book?: ImportedBook) => {
    transaction(db, () => {
      if (edition.needs_date) db.prepare(
        "UPDATE editions SET metadata_json = json_set(metadata_json, '$.published', ?, '$.authorSort', ?) WHERE id = ?",
      ).run(book?.metadata.published ?? null, book?.metadata.authorSort ?? null, edition.id);
      if (RICH_METADATA_FORMATS.has(edition.format)) recordCover(db, edition.id, book?.cover);
    });
  };
  // Failed reads per edition (a slow disk, a timeout): after MAX_ATTEMPTS the
  // edition gets no date, so a bad file never keeps the scan coming back.
  const state = readState(db, sourceId);
  const tries: Record<string, number> = { ...(state.fillTries ?? {}) };
  const failed = (edition: (typeof editions)[number]) => {
    tries[edition.id] = (tries[edition.id] ?? 0) + 1;
    if (tries[edition.id] < MAX_ATTEMPTS) return 1;
    save(edition);
    delete tries[edition.id];
    return 0;
  };
  // Editions that failed before go last, so they never hold up the others.
  editions.sort((a, b) => (tries[a.id] ?? 0) - (tries[b.id] ?? 0));
  let left = 0;
  for (const edition of editions) {
    if (!RICH_METADATA_FORMATS.has(edition.format)) {
      save(edition);
      continue;
    }
    const file = (db.prepare(
      `SELECT path FROM book_files WHERE source_id = ? AND edition_id = ? AND missing_since IS NULL AND state IN ('imported', 'duplicate')
       ORDER BY path LIMIT 1`,
    ).get(sourceId, edition.id) as { path: string } | undefined);
    const seen = file ? files.get(file.path) : undefined;
    // No copy in the folder now: tried again when one is, without hurrying the scan.
    if (!file || !seen) continue;
    if (now() - context.started > context.budget) {
      left += 1;
      continue;
    }
    const absolute = path.join(root, ...file.path.split("/"));
    let sha: string;
    try {
      sha = await hashFile(absolute, root, seen);
    } catch {
      left += failed(edition);
      continue;
    }
    // Changed since it was imported: the import steps above deal with it.
    if (sha !== edition.sha256) continue;
    const result = await options.importer({
      path: absolute,
      root,
      format: edition.format as ImportFormat,
      size: seen.size,
      mtimeMs: seen.mtimeMs,
      dev: seen.dev,
      ino: seen.ino,
    });
    if (result.ok) {
      save(edition, result.book);
      delete tries[edition.id];
    } else if (result.transient || result.code === "changed") left += failed(edition);
    // A file that no longer imports keeps its existing book and metadata.
    else {
      save(edition);
      delete tries[edition.id];
    }
  }
  // Only editions still waiting keep a count.
  const waiting = new Set(editions.map((edition) => edition.id));
  for (const id of Object.keys(tries)) if (!waiting.has(id)) delete tries[id];
  if (JSON.stringify(tries) !== JSON.stringify(state.fillTries ?? {})) {
    writeState(db, sourceId, { ...readState(db, sourceId), fillTries: Object.keys(tries).length ? tries : undefined });
  }
  return left;
}

type Context = {
  db: Database;
  sourceId: string;
  root: string;
  options: ScanOptions;
  report: ScanReport;
  now: () => number;
  iso: () => string;
};

/** Hashes, imports (if new content) and records one file. `switchBook`: make this the book's current edition. */
async function importOne(context: Context, row: FileRow, seen: Seen, switchBook: string | null): Promise<void> {
  const { db, sourceId, root, report, options } = context;
  const absolute = path.join(root, ...row.path.split("/"));
  // Too large to be a book we read: refused before it is even hashed.
  if (seen.size > maxBytesFor(row.format)) {
    recordFailure(db, sourceId, { ...row, attempts: MAX_ATTEMPTS }, { code: "too_large", message: "The file is too large.", transient: false });
    return;
  }
  let sha: string;
  try {
    sha = await hashFile(absolute, root, seen);
  } catch (error) {
    if (error instanceof BookError && error.code === "changed") {
      report.pending += 1;
      return;
    }
    recordFailure(db, sourceId, row, { code: "unreadable", message: "The file could not be read.", transient: true });
    report.pending += 1;
    return;
  }

  const known = db.prepare("SELECT id, book_id FROM editions WHERE source_id = ? AND sha256 = ?").get(sourceId, sha) as
    { id: string; book_id: string } | undefined;
  if (known && !switchBook) {
    linkFile(db, sourceId, row.path, sha, known.id, null);
    return;
  }

  const result = await options.importer({
    path: absolute,
    root,
    format: row.format as ImportFormat,
    size: seen.size,
    mtimeMs: seen.mtimeMs,
    dev: seen.dev,
    ino: seen.ino,
  });
  if (!result.ok) {
    if (result.code === "changed") {
      report.pending += 1;
      return;
    }
    recordFailure(db, sourceId, row, result);
    if (result.transient) report.pending += 1;
    return;
  }
  recordImport(db, sourceId, row.path, sha, result.book, switchBook, context.iso());
  report.imported += 1;
}

function recordFailure(db: Database, sourceId: string, row: FileRow, failure: { code: string; message: string; transient: boolean }) {
  const attempts = row.attempts + 1;
  const state = failure.transient && attempts < MAX_ATTEMPTS ? "seen" : "failed";
  db.prepare("UPDATE book_files SET state = ?, error_code = ?, error = ?, attempts = ?, failed_importer = ? WHERE source_id = ? AND path = ?").run(
    state, failure.code, failure.message.slice(0, 300), attempts, IMPORTER_VERSION, sourceId, row.path,
  );
}

function linkFile(db: Database, sourceId: string, rel: string, sha: string, editionId: string, note: string | null) {
  const other = db.prepare(
    "SELECT 1 FROM book_files WHERE source_id = ? AND edition_id = ? AND path <> ? AND missing_since IS NULL AND state IN ('imported', 'duplicate')",
  ).get(sourceId, editionId, rel);
  db.prepare(
    "UPDATE book_files SET state = ?, sha256 = ?, edition_id = ?, error_code = NULL, error = ?, attempts = 0 WHERE source_id = ? AND path = ?",
  ).run(other ? "duplicate" : "imported", sha, editionId, note, sourceId, rel);
}

/** Automatic and manual imports cannot bring back a deliberately withdrawn title. */
export class WithdrawnBookImport extends Error {}

/** Finds the book for new content, creates its edition, and installs its chapters when it should be read. */
export function recordImport(
  db: Database,
  sourceId: string,
  rel: string,
  sha: string,
  imported: ImportedBook,
  switchBook: string | null,
  at: string,
  managedFile?: { uploadId: string; size: number; mtimeMs: number; onRecorded?: (bookId: string) => void },
): string {
  const fallbackTitle = namesFromFile(rel).title;
  const keys = identityKeys(imported.metadata, fallbackTitle);
  const match = switchBook ? { bookId: switchBook, conflict: false } : findBook(db, sourceId, keys);
  return transaction(db, () => {
    const bookId = match.bookId ?? newBookId(db);
    if (managedFile) {
      if (match.bookId && db.prepare("SELECT 1 FROM books WHERE id = ? AND withdrawn_at IS NOT NULL").get(bookId)) {
        throw new WithdrawnBookImport();
      }
      db.prepare(`
        INSERT INTO book_files (source_id, path, format, size, mtime_ms, state, first_seen_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, 'seen', ?, ?)
      `).run(sourceId, rel, imported.format, managedFile.size, managedFile.mtimeMs, at, at);
      db.prepare("UPDATE managed_uploads SET updated_at = ? WHERE id = ?").run(Date.now(), managedFile.uploadId);
    }
    const existing = db.prepare("SELECT id FROM editions WHERE source_id = ? AND sha256 = ?").get(sourceId, sha) as
      { id: string } | undefined;
    const editionHash = sourceId === "bookfiles" ? sha : sha256Hex(`${sourceId}\n${sha}`);
    const editionId = existing?.id ?? `e_${editionHash.slice(0, 20)}`;
    // The book row first (editions and keys point at it).
    const book = db.prepare("SELECT edition_id FROM books WHERE id = ?").get(bookId) as { edition_id: string | null } | undefined;
    const currentPresent = book?.edition_id ? editionPresent(db, sourceId, book.edition_id) : false;
    if (!book || !book.edition_id || switchBook || !currentPresent || betterUnstarted(db, bookId, book.edition_id, imported.format)) {
      installEdition(db, sourceId, bookId, editionId, imported, fallbackTitle, at, Boolean(book?.edition_id && book.edition_id !== editionId));
    } else if (imported.metadata.series) {
      // A copy that names the series gives it to a book whose current copy does not.
      adoptSeries(db, sourceId, bookId, imported.metadata, at);
    }
    db.prepare(
      `INSERT INTO editions (id, book_id, source_id, sha256, format, metadata_json, importer_version, chapter_count, imported_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
    ).run(editionId, bookId, sourceId, sha, imported.format, JSON.stringify(imported.metadata), IMPORTER_VERSION, imported.chapters.length, at);
    if (RICH_METADATA_FORMATS.has(imported.format)) recordCover(db, editionId, imported.cover);
    const addKey = db.prepare("INSERT OR IGNORE INTO book_keys (key, book_id) VALUES (?, ?)");
    for (const key of [...keys.strong, keys.titleAuthor]) if (key) addKey.run(key, bookId);
    linkFile(db, sourceId, rel, sha, editionId, match.conflict ? "Kept as a separate book: its details match more than one book." : null);
    if (managedFile) {
      db.prepare("UPDATE managed_uploads SET book_id = ? WHERE id = ?").run(bookId, managedFile.uploadId);
      managedFile.onRecorded?.(bookId);
    }
    return bookId;
  });
}

function recordCover(db: Database, editionId: string, base64: string | undefined): void {
  const jpeg = base64 ? Buffer.from(base64, "base64") : null;
  const sha = jpeg ? createHash("sha256").update(jpeg).digest("hex") : null;
  db.prepare("INSERT OR IGNORE INTO edition_covers (edition_id, sha256, jpeg) VALUES (?, ?, ?)").run(editionId, sha, jpeg);
}

/**
 * A better format (EPUB over Kindle over text) replaces the current copy only
 * while nobody has started the book: no place and no bookmark refer to it.
 */
function betterUnstarted(db: Database, bookId: string, currentEdition: string, format: string): boolean {
  const current = db.prepare("SELECT format FROM editions WHERE id = ?").get(currentEdition) as { format: string } | undefined;
  if (!current || (FORMAT_RANK[format] ?? 9) >= (FORMAT_RANK[current.format] ?? 9)) return false;
  const started =
    db.prepare("SELECT 1 FROM positions WHERE book_id = ? LIMIT 1").get(bookId) ||
    db.prepare("SELECT 1 FROM bookmarks WHERE book_id = ? LIMIT 1").get(bookId);
  return !started;
}

/** Puts a standalone book into the series another copy of it names. */
function adoptSeries(db: Database, sourceId: string, bookId: string, meta: Metadata, at: string) {
  const book = db.prepare("SELECT b.title, b.author, s.standalone FROM books b JOIN series s ON s.id = b.series_id WHERE b.id = ?").get(bookId) as
    | { title: string; author: string | null; standalone: number }
    | undefined;
  if (!book || book.standalone !== 1 || !meta.series) return;
  const sid = placeInSeries(db, sourceId, bookId, book.title, book.author ?? meta.authors[0] ?? null, meta.series, at);
  db.prepare("UPDATE books SET series_id = ?, series_index = ?, source_order = ?, updated_at = ? WHERE id = ?").run(
    sid, meta.seriesIndex, meta.seriesIndex !== null ? Math.round(meta.seriesIndex * 1000) : 1_000_000_000, at, bookId,
  );
}

/** The series row for a book (a one-book group when there is no series), created if needed. */
function placeInSeries(
  db: Database,
  sourceId: string,
  bookId: string,
  title: string,
  author: string | null,
  series: string | null,
  at: string,
): string {
  const external = series ? `series:${normalizeText(series)}|${author ? normalizeAuthor(author) : ""}` : `book:${bookId}`;
  const sid = stableId("s", sourceId, external);
  db.prepare(
    `INSERT INTO series (id, source_id, external_id, title, source_order, started_at, standalone, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, missing_since = NULL, updated_at = excluded.updated_at`,
  ).run(sid, sourceId, external, (series ?? title).slice(0, 300), at, series ? 0 : 1, at, at);
  return sid;
}

/** Another edition's series, for a copy that names none. */
function seriesFromEditions(db: Database, bookId: string): { series: string; seriesIndex: number | null } | null {
  const rows = db.prepare("SELECT metadata_json FROM editions WHERE book_id = ?").all(bookId) as Array<{ metadata_json: string }>;
  for (const row of rows) {
    try {
      const meta = JSON.parse(row.metadata_json) as Metadata;
      if (meta.series) return { series: meta.series, seriesIndex: meta.seriesIndex };
    } catch {
      // A damaged record is ignored.
    }
  }
  return null;
}

function editionPresent(db: Database, sourceId: string, editionId: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM book_files WHERE source_id = ? AND edition_id = ? AND missing_since IS NULL").get(sourceId, editionId),
  );
}

/** The single book these keys point to, or none; a conflict never merges. */
function findBook(db: Database, sourceId: string, keys: IdentityKeys): { bookId: string | null; conflict: boolean } {
  const found = new Map<string, { strong: boolean; titleAuthor: boolean }>();
  const lookup = db.prepare(`
    SELECT k.book_id FROM book_keys k JOIN books b ON b.id = k.book_id JOIN series s ON s.id = b.series_id
    WHERE s.source_id = ? AND k.key = ?
  `);
  for (const key of keys.strong) {
    for (const row of lookup.all(sourceId, key) as Array<{ book_id: string }>) {
      const entry = found.get(row.book_id) ?? { strong: false, titleAuthor: false };
      entry.strong = true;
      found.set(row.book_id, entry);
    }
  }
  if (keys.titleAuthor) {
    for (const row of lookup.all(sourceId, keys.titleAuthor) as Array<{ book_id: string }>) {
      const entry = found.get(row.book_id) ?? { strong: false, titleAuthor: false };
      entry.titleAuthor = true;
      found.set(row.book_id, entry);
    }
  }
  if (found.size === 0) return { bookId: null, conflict: false };
  // Keys pointing at different books: never merge.
  if (found.size > 1) return { bookId: null, conflict: true };
  const [[bookId, how]] = [...found.entries()];
  if (!how.titleAuthor) {
    // Some tools stamp one template id on many books: the titles must agree too.
    const book = db.prepare("SELECT title FROM books WHERE id = ?").get(bookId) as { title: string } | undefined;
    if (!book || !titlesAgree(normalizeTitle(book.title), keys.title)) return { bookId: null, conflict: true };
  }
  return { bookId, conflict: false };
}

function newBookId(db: Database): string {
  for (;;) {
    const id = `b_${randomBytes(10).toString("hex")}`;
    if (!db.prepare("SELECT 1 FROM books WHERE id = ?").get(id)) return id;
  }
}

/** Makes an edition the book's current one: book and series rows, and its chapters, in the caller's transaction. */
function installEdition(
  db: Database,
  sourceId: string,
  bookId: string,
  editionId: string,
  imported: ImportedBook,
  fallbackTitle: string,
  at: string,
  changed: boolean,
) {
  const own = imported.metadata;
  // A copy without a series keeps the one another copy of the book named.
  const inherited = own.series ? null : seriesFromEditions(db, bookId);
  const meta: Metadata = inherited ? { ...own, series: inherited.series, seriesIndex: inherited.seriesIndex } : own;
  const title = (meta.title ?? fallbackTitle).slice(0, 300) || "Untitled";
  const author = meta.authors[0]?.slice(0, 200) ?? null;
  const previous = db.prepare("SELECT series_id FROM books WHERE id = ?").get(bookId) as { series_id: string } | undefined;
  const sid = placeInSeries(db, sourceId, bookId, title, author, meta.series, at);

  const hashes = imported.chapters.map((chapter) => sha256Hex(chapter.text));
  const revision = sha256Hex([editionId, IMPORTER_VERSION, ...hashes].join("\n")).slice(0, 20);
  const order = meta.seriesIndex !== null ? Math.round(meta.seriesIndex * 1000) : 1_000_000_000;
  // A book that moves to another group is updated, never deleted and re-created.
  db.prepare(
    `INSERT INTO books (id, series_id, external_id, title, source_order, started_at, archived, source_revision,
                        accepted_chapters, last_acceptance, last_sync_at, created_at, updated_at, author, series_index,
                        content_format, edition_id, edition_changed_at, start_chapter)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'blocks1', ?, NULL, ?)
     ON CONFLICT (id) DO UPDATE SET series_id = excluded.series_id, title = excluded.title, source_order = excluded.source_order,
       source_revision = excluded.source_revision, accepted_chapters = excluded.accepted_chapters, last_sync_at = excluded.last_sync_at,
       updated_at = excluded.updated_at, author = excluded.author, series_index = excluded.series_index,
       content_format = 'blocks1', edition_id = excluded.edition_id, start_chapter = excluded.start_chapter,
       missing_since = NULL, file_missing_since = NULL`,
  ).run(bookId, sid, bookId, title, order, at, revision, imported.chapters.length, at, at, at, at, author, meta.seriesIndex, editionId, imported.startChapter);
  if (changed) db.prepare("UPDATE books SET edition_changed_at = ? WHERE id = ?").run(at, bookId);

  db.prepare("DELETE FROM chapters WHERE book_id = ?").run(bookId);
  const insert = db.prepare(
    `INSERT INTO chapters (book_id, number, title, version_id, prose_sha256, words, text, saved_at, synced_at, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  );
  imported.chapters.forEach((chapter, index) => {
    insert.run(bookId, index + 1, chapter.title, `${editionId}:${index + 1}`, hashes[index], chapter.words, chapter.text, at, Buffer.byteLength(chapter.text, "utf8"));
  });
  const restart = db.prepare(
    "UPDATE series SET started_at = (SELECT min(started_at) FROM books WHERE series_id = ? AND missing_since IS NULL) WHERE id = ?",
  );
  restart.run(sid, sid);
  if (previous && previous.series_id !== sid) restart.run(previous.series_id, previous.series_id);
}

/**
 * Each book of this source: its current edition still has a file, or another
 * present edition takes over (returned as a job), or the book's file is
 * missing (listed for `missingDays`, then hidden; nothing is deleted).
 */
export function reconcileBooks(db: Database, sourceId: string, missingDays: number, at: string): Array<{ bookId: string; path: string }> {
  const books = db.prepare(
    `SELECT b.id, b.edition_id, b.file_missing_since, b.missing_since FROM books b JOIN series s ON s.id = b.series_id
     WHERE s.source_id = ? AND b.edition_id IS NOT NULL`,
  ).all(sourceId) as Array<{ id: string; edition_id: string; file_missing_since: string | null; missing_since: string | null }>;
  const presentFiles = db.prepare(
    `SELECT f.path, f.edition_id, e.format, f.mtime_ms FROM book_files f JOIN editions e ON e.id = f.edition_id
     WHERE f.source_id = ? AND e.book_id = ? AND f.missing_since IS NULL AND f.state IN ('imported', 'duplicate')`,
  );
  const jobs: Array<{ bookId: string; path: string }> = [];
  transaction(db, () => {
    for (const book of books) {
      const files = presentFiles.all(sourceId, book.id) as Array<{ path: string; edition_id: string; format: string; mtime_ms: number }>;
      if (files.some((file) => file.edition_id === book.edition_id)) {
        if (book.file_missing_since || book.missing_since) {
          db.prepare("UPDATE books SET file_missing_since = NULL, missing_since = NULL WHERE id = ?").run(book.id);
        }
        continue;
      }
      if (files.length) {
        const best = [...files].sort((a, b) => (FORMAT_RANK[a.format] ?? 9) - (FORMAT_RANK[b.format] ?? 9) || b.mtime_ms - a.mtime_ms)[0];
        jobs.push({ bookId: book.id, path: best.path });
        continue;
      }
      const since = book.file_missing_since ?? at;
      const hide = Date.parse(at) - Date.parse(since) >= missingDays * 86_400_000;
      db.prepare("UPDATE books SET file_missing_since = ?, missing_since = CASE WHEN ? THEN coalesce(missing_since, ?) ELSE missing_since END WHERE id = ?").run(
        since, hide ? 1 : 0, at, book.id,
      );
    }
  });
  return jobs;
}

/** Files in the books folder that are not in the library, and why (a few names each). */
export function fileNotices(db: Database, sourceId: string): string[] {
  const rows = db.prepare(
    `SELECT path, state, format, error FROM book_files
     WHERE source_id = ? AND missing_since IS NULL AND state IN ('failed', 'unsupported') ORDER BY path`,
  ).all(sourceId) as Array<{ path: string; state: string; format: string; error: string | null }>;
  const name = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
  const list = (items: typeof rows) => {
    const shown = items.slice(0, 3).map((item) => name(item.path));
    return items.length > 3 ? `${shown.join(", ")} and ${items.length - 3} more` : shown.join(", ");
  };
  const notices: string[] = [];
  const unsupported = rows.filter((row) => row.state === "unsupported");
  const failed = rows.filter((row) => row.state === "failed");
  if (unsupported.length) {
    const kinds = [...new Set(unsupported.map((row) => row.format.toUpperCase()))].join(", ");
    notices.push(`${unsupported.length} ${unsupported.length === 1 ? "file is" : "files are"} in a format FireLight can’t read yet (${kinds}): ${list(unsupported)}.`);
  }
  if (failed.length) {
    const first = failed[0];
    notices.push(
      `${failed.length} ${failed.length === 1 ? "book" : "books"} could not be read: ${list(failed)}.${failed.length === 1 && first.error ? ` ${first.error}` : ""}`,
    );
  }
  return notices;
}

/**
 * Recomputes every book's identity keys the current way and undoes merges
 * the old keys made: an edition whose title + author no longer agrees with
 * its book's current edition, and which shares no identifier with it, is
 * detached; its files are imported again (as a book of their own). Places
 * and bookmarks stay with the book they were made in.
 */
export function repairIdentity(db: Database, sourceId: string): { detached: number } {
  let detached = 0;
  transaction(db, () => {
    const books = db.prepare(
      `SELECT b.id, b.edition_id FROM books b JOIN series s ON s.id = b.series_id WHERE s.source_id = ? AND b.edition_id IS NOT NULL`,
    ).all(sourceId) as Array<{ id: string; edition_id: string }>;
    const editionsOf = db.prepare("SELECT id, metadata_json FROM editions WHERE book_id = ?");
    // As at import: a file without a title is known by its file name.
    const fileOf = db.prepare("SELECT path FROM book_files WHERE edition_id = ? ORDER BY missing_since IS NOT NULL, path LIMIT 1");
    const titleOf = db.prepare("SELECT title FROM books WHERE id = ?");
    const keysOf = (editionId: string, json: string, bookId: string): IdentityKeys | null => {
      try {
        const file = fileOf.get(editionId) as { path: string } | undefined;
        const fallback = file ? namesFromFile(file.path).title : ((titleOf.get(bookId) as { title: string } | undefined)?.title ?? "");
        return identityKeys(JSON.parse(json) as Metadata, fallback);
      } catch {
        return null;
      }
    };
    for (const book of books) {
      const editions = (editionsOf.all(book.id) as Array<{ id: string; metadata_json: string }>).map((row) => ({ id: row.id, keys: keysOf(row.id, row.metadata_json, book.id) }));
      const current = editions.find((edition) => edition.id === book.edition_id);
      const keep: IdentityKeys[] = current?.keys ? [current.keys] : [];
      for (const edition of editions) {
        if (edition.id === book.edition_id || !edition.keys) continue;
        const sameTitle = Boolean(current?.keys?.titleAuthor && current.keys.titleAuthor === edition.keys.titleAuthor);
        const sharedId = edition.keys.strong.some((key) => current?.keys?.strong.includes(key));
        if (sameTitle || sharedId) {
          keep.push(edition.keys);
          continue;
        }
        db.prepare("UPDATE book_files SET state = 'seen', edition_id = NULL, error = NULL, error_code = NULL, attempts = 0 WHERE edition_id = ?").run(edition.id);
        db.prepare("DELETE FROM editions WHERE id = ?").run(edition.id);
        detached += 1;
      }
      db.prepare("DELETE FROM book_keys WHERE book_id = ?").run(book.id);
      const add = db.prepare("INSERT OR IGNORE INTO book_keys (key, book_id) VALUES (?, ?)");
      for (const keys of keep) for (const key of [...keys.strong, keys.titleAuthor]) if (key) add.run(key, book.id);
    }
  });
  const state = readState(db, sourceId);
  state.identityVersion = IDENTITY_VERSION;
  writeState(db, sourceId, state);
  return { detached };
}

/** The owner confirmed the held disappearance: mark those files gone. */
export function acceptMissing(db: Database, sourceId: string, at = isoNow()): number {
  const state = readState(db, sourceId);
  if (!state.held) return 0;
  const held = state.held;
  let count = 0;
  transaction(db, () => {
    const mark = db.prepare(
      "UPDATE book_files SET missing_since = ? WHERE source_id = ? AND path = ? AND missing_since IS NULL AND last_seen_at < ?",
    );
    for (const rel of held.paths) count += Number(mark.run(at, sourceId, rel, held.at).changes);
  });
  delete state.held;
  writeState(db, sourceId, state);
  reconcileBooks(db, sourceId, Number.POSITIVE_INFINITY, at);
  db.prepare("UPDATE sources SET last_sync_error = NULL WHERE id = ?").run(sourceId);
  return count;
}

function readState(db: Database, sourceId: string): SourceState {
  const row = db.prepare("SELECT state_json FROM sources WHERE id = ?").get(sourceId) as { state_json: string } | undefined;
  try {
    return row ? (JSON.parse(row.state_json) as SourceState) : {};
  } catch {
    return {};
  }
}

function writeState(db: Database, sourceId: string, state: SourceState) {
  db.prepare("UPDATE sources SET state_json = ? WHERE id = ?").run(JSON.stringify(state), sourceId);
}

function finish(db: Database, sourceId: string, started: number, report: ScanReport) {
  db.prepare("UPDATE sources SET last_sync_at = ?, last_sync_error = ? WHERE id = ?").run(
    new Date(started).toISOString(),
    report.errors.length ? report.errors.join("\n").slice(0, 2000) : null,
    sourceId,
  );
}

/** Lists book files under the root. `complete` is false if anything could not be read or a limit was hit. */
async function walk(root: string, maxEntries: number, maxDepth: number) {
  const files = new Map<string, Seen>();
  const problems: string[] = [];
  let complete = true;
  let entries = 0;
  const stack: Array<{ dir: string; rel: string; depth: number }> = [{ dir: root, rel: "", depth: 0 }];
  while (stack.length) {
    const { dir, rel, depth } = stack.pop() as { dir: string; rel: string; depth: number };
    let list: Dirent[];
    try {
      list = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      complete = false;
      problems.push(`A folder in the books folder could not be read: ${rel || "."}`);
      continue;
    }
    for (const entry of list) {
      entries += 1;
      if (entries > maxEntries) {
        complete = false;
        problems.push("The books folder has too many entries; some were not checked.");
        return { files, complete, problems };
      }
      const name = entry.name;
      if (name.startsWith(".") || PARTIAL.test(name) || entry.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${name}` : name;
      const childPath = path.join(dir, name);
      if (entry.isDirectory()) {
        if (/^(?:_UNPACK_|__ADMIN__|_FAILED_)/.test(name)) continue;
        if (depth + 1 > maxDepth) {
          complete = false;
          problems.push(`The books folder is nested too deeply at ${childRel}.`);
          continue;
        }
        stack.push({ dir: childPath, rel: childRel, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const extension = path.extname(name).toLowerCase();
      const format = BOOK_FORMATS[extension] ?? (LATER_FORMATS[extension] ? extension.slice(1) : null);
      if (!format) continue;
      try {
        const stat = await fsp.lstat(childPath, { bigint: true });
        if (!stat.isFile()) continue;
        files.set(childRel, { format, size: Number(stat.size), mtimeMs: Number(stat.mtimeMs), dev: String(stat.dev), ino: String(stat.ino) });
      } catch {
        complete = false;
        problems.push(`A book file could not be checked: ${childRel}`);
      }
    }
  }
  return { files, complete, problems };
}

/** The promise's result, or a timeout error at the deadline (the read itself may finish later). */
function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new BookError("timeout", "The file took too long to read.")), Math.max(0, deadline - Date.now()));
    }),
  ]).finally(() => clearTimeout(timer));
}

/** SHA-256 of a file, opened without following a symlink, checked to be the file the walk saw. */
async function hashFile(absolute: string, root: string, seen: Seen): Promise<string> {
  const real = await fsp.realpath(absolute);
  if (!real.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) throw new BookError("unreadable", "Outside the books folder.");
  const handle = await fsp.open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || !sameFile(before, seen)) throw new BookError("changed", "The file changed.");
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1024 * 1024);
    const deadline = Date.now() + HASH_TIME_MS;
    let position = 0;
    for (;;) {
      // Never more than the size the walk saw (a growing file has changed), never for long.
      const { bytesRead } = await withDeadline(handle.read(buffer, 0, Math.min(buffer.length, seen.size + 1 - position), position), deadline);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
      if (position > seen.size) throw new BookError("changed", "The file changed.");
      if (Date.now() > deadline) throw new BookError("timeout", "The file took too long to read.");
    }
    const after = await handle.stat({ bigint: true });
    if (!sameFile(after, seen) || position !== seen.size) throw new BookError("changed", "The file changed.");
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}
