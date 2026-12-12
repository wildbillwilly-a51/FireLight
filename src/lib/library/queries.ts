// Read-side queries over FireLight's stored library.

import { canSee, type Visible } from "../accounts/users.ts";
import type { Database } from "../db/database.ts";

export type LibraryBook = {
  id: string;
  title: string;
  archived: boolean;
  chapters: number;
  words: number;
  lastAcceptance: string | null;
};

export type LibrarySeries = {
  id: string;
  title: string;
  startedAt: string | null;
  books: LibraryBook[];
};

export type ChapterRecord = {
  bookId: string;
  number: number;
  title: string;
  versionId: string;
  sha256: string;
  text: string;
};

/**
 * Series and books in "started first" order (a reader-chosen order wins when
 * set). Archived books are left out unless asked for.
 */
export function listLibrary(db: Database, options: { includeArchived?: boolean } = {}): LibrarySeries[] {
  const seriesRows = db.prepare(
    `SELECT id, title, started_at FROM series WHERE missing_since IS NULL
     ORDER BY user_order IS NULL, user_order, started_at IS NULL, started_at, source_order`,
  ).all() as Array<{ id: string; title: string; started_at: string | null }>;
  const bookRows = db.prepare(
    `SELECT b.id, b.series_id, b.title, b.archived, b.last_acceptance,
            count(c.number) AS chapters, coalesce(sum(c.words), 0) AS words
     FROM books b LEFT JOIN chapters c ON c.book_id = b.id
     WHERE b.missing_since IS NULL AND (? OR b.archived = 0)
     GROUP BY b.id
     ORDER BY b.user_order IS NULL, b.user_order, b.source_order`,
  ).all(options.includeArchived ? 1 : 0) as Array<{
    id: string;
    series_id: string;
    title: string;
    archived: number;
    last_acceptance: string | null;
    chapters: number;
    words: number;
  }>;
  const bySeries = new Map<string, LibraryBook[]>();
  for (const row of bookRows) {
    const list = bySeries.get(row.series_id) ?? [];
    list.push({
      id: row.id,
      title: row.title,
      archived: row.archived === 1,
      chapters: Number(row.chapters),
      words: Number(row.words),
      lastAcceptance: row.last_acceptance,
    });
    bySeries.set(row.series_id, list);
  }
  return seriesRows
    .map((row) => ({ id: row.id, title: row.title, startedAt: row.started_at, books: bySeries.get(row.id) ?? [] }))
    .filter((series) => series.books.length > 0);
}

export type ManifestChapter = { number: number; title: string; sha256: string; versionId: string; words: number };
export type ContentFormat = "prose" | "blocks1";
export type ManifestBook = {
  id: string;
  title: string;
  archived: boolean;
  order: number;
  revision: string | null;
  lastAcceptance: string | null;
  chapters: ManifestChapter[];
  /** Book files only (phase 5); sample library books leave these empty. */
  author: string | null;
  format: ContentFormat;
  /** UTF-8 size of the chapter text: what a download costs. */
  bytes: number;
  startChapter: number | null;
  editionChangedAt: string | null;
  fileMissingSince: string | null;
  /** When the book first came into FireLight. Missing from manifests cached by older versions. */
  addedAt?: string | null;
  /** Book files: the publication date the file states ("2011", "2011-08-04"); often the edition's, not the first release. */
  published?: string | null;
  /** Book files: the author's "file as" name ("Le Guin, Ursula K."), when the file has one. */
  authorSort?: string | null;
  /** A versioned thumbnail for the book's active edition, when it has art. */
  coverSha256?: string;
  /** Admins only: the book's file is in a writable folder and can be deleted. */
  deletable?: boolean;
  /** The signed-in reader may withdraw this managed book. */
  withdrawable?: boolean;
};
export type DownloadUnit = "series" | "book";
export type ManifestSeries = {
  id: string;
  title: string;
  order: number;
  /** The source's kind ("sample-library", "fixture", "bookfiles"). */
  source: string;
  /** Managed books need the exact source to remove withdrawn offline copies. */
  sourceId?: string;
  /** A one-book group for a book file without series metadata. */
  standalone: boolean;
  /** sample library downloads whole series; book files one book at a time. */
  downloadUnit: DownloadUnit;
  books: ManifestBook[];
};

/**
 * Everything a device needs to decide what to download: series and books in
 * display order, with each chapter's hash. No chapter text.
 */
export function libraryManifest(
  db: Database,
  options: { formats?: readonly ContentFormat[]; sources?: Visible; bookIds?: ReadonlySet<string> } = {},
): ManifestSeries[] {
  // Only the sources this reader may see (every source when not given: tools and tests).
  const visible = options.sources ?? "all";
  // A device lists only the formats it can show (an app version from before
  // book files would show their stored JSON as text).
  const formats = new Set(options.formats ?? ["prose", "blocks1"]);
  const series = (db.prepare(
    `SELECT s.id, s.title, s.standalone, src.kind, src.id AS source_id FROM series s JOIN sources src ON src.id = s.source_id
     WHERE s.missing_since IS NULL
     ORDER BY s.user_order IS NULL, s.user_order, s.started_at IS NULL, s.started_at, s.source_order, s.title`,
  ).all() as Array<{ id: string; title: string; standalone: number; kind: string; source_id: string }>)
    .filter((row) => canSee(visible, row.source_id));
  const books = db.prepare(
    `SELECT b.id, b.series_id, b.title, b.archived, b.source_revision, b.last_acceptance, b.author, b.content_format,
            b.start_chapter, b.edition_changed_at, b.file_missing_since, b.created_at,
            json_extract(e.metadata_json, '$.published') AS published,
            json_extract(e.metadata_json, '$.authorSort') AS author_sort, c.sha256 AS cover_sha256
     FROM books b LEFT JOIN editions e ON e.id = b.edition_id
     LEFT JOIN edition_covers c ON c.edition_id = e.id
     WHERE b.missing_since IS NULL AND b.withdrawn_at IS NULL
     ORDER BY b.user_order IS NULL, b.user_order, b.source_order, b.title`,
  ).all() as Array<{
    id: string;
    series_id: string;
    title: string;
    archived: number;
    source_revision: string | null;
    last_acceptance: string | null;
    author: string | null;
    content_format: string;
    start_chapter: number | null;
    edition_changed_at: string | null;
    file_missing_since: string | null;
    created_at: string;
    published: unknown;
    author_sort: unknown;
    cover_sha256: string | null;
  }>;
  const chapters = db.prepare(
    "SELECT book_id, number, title, prose_sha256, version_id, words, coalesce(bytes, 0) AS bytes FROM chapters ORDER BY book_id, number",
  ).all() as Array<{ book_id: string; number: number; title: string; prose_sha256: string; version_id: string; words: number; bytes: number }>;

  const chaptersByBook = new Map<string, ManifestChapter[]>();
  const bytesByBook = new Map<string, number>();
  for (const row of chapters) {
    const list = chaptersByBook.get(row.book_id) ?? [];
    list.push({ number: row.number, title: row.title, sha256: row.prose_sha256, versionId: row.version_id, words: row.words });
    chaptersByBook.set(row.book_id, list);
    bytesByBook.set(row.book_id, (bytesByBook.get(row.book_id) ?? 0) + Number(row.bytes));
  }
  const booksBySeries = new Map<string, ManifestBook[]>();
  for (const row of books) {
    if (options.bookIds && !options.bookIds.has(row.id)) continue;
    if (!formats.has(row.content_format === "blocks1" ? "blocks1" : "prose")) continue;
    const list = booksBySeries.get(row.series_id) ?? [];
    list.push({
      id: row.id,
      title: row.title,
      archived: row.archived === 1,
      order: list.length,
      revision: row.source_revision,
      lastAcceptance: row.last_acceptance,
      chapters: chaptersByBook.get(row.id) ?? [],
      author: row.author,
      format: row.content_format === "blocks1" ? "blocks1" : "prose",
      bytes: bytesByBook.get(row.id) ?? 0,
      startChapter: row.start_chapter,
      editionChangedAt: row.edition_changed_at,
      fileMissingSince: row.file_missing_since,
      addedAt: row.created_at,
      published: typeof row.published === "string" ? row.published : null,
      authorSort: typeof row.author_sort === "string" ? row.author_sort : null,
      ...(row.cover_sha256 ? { coverSha256: row.cover_sha256 } : {}),
    });
    booksBySeries.set(row.series_id, list);
  }
  return series
    .map((row, index) => ({
      id: row.id,
      title: row.title,
      order: index,
      source: row.kind,
      ...(row.kind === "upload" ? { sourceId: row.source_id } : {}),
      standalone: row.standalone === 1,
      downloadUnit: (row.kind === "bookfiles" || row.kind === "upload" ? "book" : "series") as DownloadUnit,
      books: booksBySeries.get(row.id) ?? [],
    }))
    .filter((row) => row.books.length > 0);
}

/** Art belongs to the listed, active edition and its book's source grant. */
export function bookCover(db: Database, bookId: string, hash: string, sources: Visible): Uint8Array | undefined {
  const row = db.prepare(
    `SELECT s.source_id, c.jpeg
     FROM books b JOIN series s ON s.id = b.series_id
     JOIN edition_covers c ON c.edition_id = b.edition_id
     WHERE b.id = ? AND c.sha256 = ? AND b.missing_since IS NULL AND s.missing_since IS NULL AND b.withdrawn_at IS NULL`,
  ).get(bookId, hash) as { source_id: string; jpeg: Uint8Array } | undefined;
  if (row && canSee(sources, row.source_id)) return row.jpeg;
}

export function getChapters(db: Database, bookId: string, numbers: number[]): ChapterRecord[] {
  const result: ChapterRecord[] = [];
  for (const number of numbers) {
    const chapter = getChapter(db, bookId, number);
    if (chapter) result.push(chapter);
  }
  return result;
}

export function getChapter(db: Database, bookId: string, number: number): ChapterRecord | null {
  const row = db.prepare(
    "SELECT book_id, number, title, version_id, prose_sha256, text FROM chapters WHERE book_id = ? AND number = ?",
  ).get(bookId, number) as
    | { book_id: string; number: number; title: string; version_id: string; prose_sha256: string; text: string }
    | undefined;
  if (!row) return null;
  return {
    bookId: row.book_id,
    number: row.number,
    title: row.title,
    versionId: row.version_id,
    sha256: row.prose_sha256,
    text: row.text,
  };
}

/** The source serving a book, or null if the book is unknown or withdrawn. */
export function bookSourceId(db: Database, bookId: string): string | null {
  const row = db.prepare("SELECT s.source_id FROM books b JOIN series s ON s.id = b.series_id WHERE b.id = ? AND b.withdrawn_at IS NULL").get(bookId) as
    | { source_id: string }
    | undefined;
  return row?.source_id ?? null;
}

/** The book's current revision (sample library canon revision or book-file content revision). */
export function bookRevision(db: Database, bookId: string): string | null {
  const row = db.prepare("SELECT source_revision FROM books WHERE id = ?").get(bookId) as { source_revision: string | null } | undefined;
  return row?.source_revision ?? null;
}
