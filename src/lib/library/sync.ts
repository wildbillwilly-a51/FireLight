// Mirrors a source's library into FireLight's own database, so reading keeps
// working while the source is busy or down.
// "Sync algorithm". Only changed or new chapters are fetched.

import { nowIso, transaction, type Database } from "../db/database.ts";
import { stableId } from "../hash.ts";
import type { BookSource, SourceBook, SourceChapterMeta } from "../sources/types.ts";

export type SourceRecord = {
  id: string;
  kind: BookSource["kind"];
  label: string;
  config?: Record<string, string>;
  credentialRef?: string | null;
};

export type SyncReport = {
  series: number;
  books: number;
  booksChecked: number;
  chaptersFetched: number;
  chaptersRemoved: number;
  errors: string[];
};

type StoredChapter = { number: number; version_id: string; prose_sha256: string };

export function registerSource(db: Database, source: SourceRecord): void {
  db.prepare(
    `INSERT INTO sources (id, kind, label, config_json, credential_ref, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, label = excluded.label,
       config_json = excluded.config_json, credential_ref = excluded.credential_ref`,
  ).run(source.id, source.kind, source.label, JSON.stringify(source.config ?? {}), source.credentialRef ?? null, nowIso());
}

export function seriesId(sourceId: string, externalId: string): string {
  return stableId("s", sourceId, externalId);
}

export function bookId(sourceId: string, seriesExternalId: string, externalId: string): string {
  return stableId("b", sourceId, seriesExternalId, externalId);
}

export async function syncLibrary(db: Database, sourceId: string, source: BookSource): Promise<SyncReport> {
  const report: SyncReport = { series: 0, books: 0, booksChecked: 0, chaptersFetched: 0, chaptersRemoved: 0, errors: [] };
  const started = nowIso();
  try {
    const allSeries = await source.listSeries();
    const seenSeries = new Set<string>();
    for (const series of allSeries) {
      const sid = seriesId(sourceId, series.externalId);
      seenSeries.add(sid);
      upsertSeries(db, sourceId, sid, series.externalId, series.title, series.sourceOrder);
      report.series += 1;

      let books: SourceBook[];
      try {
        books = await source.listBooks(series.externalId);
      } catch (error) {
        report.errors.push(`${series.title}: ${describe(error)}`);
        continue;
      }
      const seenBooks = new Set<string>();
      for (const book of books) {
        const bid = bookId(sourceId, series.externalId, book.externalId);
        seenBooks.add(bid);
        report.books += 1;
        try {
          await syncBook(db, source, sid, bid, series.externalId, book, report);
        } catch (error) {
          report.errors.push(`${series.title} / ${book.title}: ${describe(error)}`);
        }
      }
      markMissing(db, "books", "series_id", sid, seenBooks);
      db.prepare(
        `UPDATE series SET started_at = (SELECT min(started_at) FROM books WHERE series_id = ? AND missing_since IS NULL)
         WHERE id = ?`,
      ).run(sid, sid);
    }
    markMissing(db, "series", "source_id", sourceId, seenSeries);
  } catch (error) {
    report.errors.push(describe(error));
  }
  db.prepare("UPDATE sources SET last_sync_at = ?, last_sync_error = ? WHERE id = ?").run(
    started,
    report.errors.length ? report.errors.join("\n").slice(0, 2000) : null,
    sourceId,
  );
  return report;
}

async function syncBook(
  db: Database,
  source: BookSource,
  sid: string,
  bid: string,
  seriesExternalId: string,
  book: SourceBook,
  report: SyncReport,
): Promise<void> {
  const now = nowIso();
  const existing = db.prepare("SELECT source_revision FROM books WHERE id = ?").get(bid) as
    | { source_revision: string | null }
    | undefined;
  db.prepare(
    `INSERT INTO books (id, series_id, external_id, title, source_order, archived, accepted_chapters,
                        last_acceptance, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, source_order = excluded.source_order,
       archived = excluded.archived, last_acceptance = excluded.last_acceptance,
       missing_since = NULL, updated_at = excluded.updated_at`,
  ).run(bid, sid, book.externalId, book.title, book.sourceOrder, book.archived ? 1 : 0, book.acceptedChapters,
    book.lastAcceptance, now, now);

  if (existing?.source_revision === book.revision) return;
  report.booksChecked += 1;

  const ref = { series: seriesExternalId, book: book.externalId };
  const listed = await source.listChapters(ref, book.revision);
  const stored = new Map(
    (db.prepare("SELECT number, version_id, prose_sha256 FROM chapters WHERE book_id = ?").all(bid) as StoredChapter[])
      .map((row) => [row.number, row]),
  );

  // Fetch outside the transaction; a failure leaves the old copy untouched.
  const fetched: Array<{ meta: SourceChapterMeta; text: string }> = [];
  for (const meta of listed) {
    const old = stored.get(meta.number);
    if (old && old.version_id === meta.versionId && old.prose_sha256 === meta.sha256) continue;
    fetched.push({ meta, text: await source.readChapter(ref, meta) });
  }

  const listedNumbers = new Set(listed.map((meta) => meta.number));
  const removed = [...stored.keys()].filter((number) => !listedNumbers.has(number));
  const startedAt = listed.reduce<string | null>(
    (min, meta) => (meta.savedAt && (!min || meta.savedAt < min) ? meta.savedAt : min),
    null,
  );

  transaction(db, () => {
    const upsert = db.prepare(
      `INSERT INTO chapters (book_id, number, title, version_id, prose_sha256, words, text, saved_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (book_id, number) DO UPDATE SET title = excluded.title, version_id = excluded.version_id,
         prose_sha256 = excluded.prose_sha256, words = excluded.words, text = excluded.text,
         saved_at = excluded.saved_at, synced_at = excluded.synced_at`,
    );
    for (const { meta, text } of fetched) {
      upsert.run(bid, meta.number, meta.title, meta.versionId, meta.sha256, meta.words, text, meta.savedAt, now);
    }
    // Titles can change without the text changing (author corrections).
    const retitle = db.prepare("UPDATE chapters SET title = ? WHERE book_id = ? AND number = ? AND title <> ?");
    for (const meta of listed) retitle.run(meta.title, bid, meta.number, meta.title);
    const drop = db.prepare("DELETE FROM chapters WHERE book_id = ? AND number = ?");
    for (const number of removed) drop.run(bid, number);
    db.prepare(
      `UPDATE books SET source_revision = ?, accepted_chapters = ?, started_at = coalesce(?, started_at),
         last_sync_at = ?, updated_at = ? WHERE id = ?`,
    ).run(book.revision, listed.length, startedAt, now, now, bid);
  });
  report.chaptersFetched += fetched.length;
  report.chaptersRemoved += removed.length;
}

function upsertSeries(db: Database, sourceId: string, sid: string, externalId: string, title: string, order: number) {
  const now = nowIso();
  db.prepare(
    `INSERT INTO series (id, source_id, external_id, title, source_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, source_order = excluded.source_order,
       missing_since = NULL, updated_at = excluded.updated_at`,
  ).run(sid, sourceId, externalId, title, order, now, now);
}

function markMissing(db: Database, table: "series" | "books", parentColumn: string, parentId: string, seen: Set<string>) {
  const rows = db.prepare(`SELECT id FROM ${table} WHERE ${parentColumn} = ? AND missing_since IS NULL`).all(parentId) as Array<{ id: string }>;
  const mark = db.prepare(`UPDATE ${table} SET missing_since = ? WHERE id = ?`);
  for (const row of rows) if (!seen.has(row.id)) mark.run(nowIso(), row.id);
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Unknown error";
}
