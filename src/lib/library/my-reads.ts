import { createHash } from "node:crypto";
import { canSeeBook, type Reader } from "../accounts/users.ts";
import { transaction, type Database } from "../db/database.ts";
import { applyMyReads, parseMyReadsOperation, updateMyReads, type MyRead, type MyReadsResult, type MyReadsSnapshot, type ReadingGoals } from "../my-reads.ts";

export function entriesOf(db: Database, reader: Reader): MyRead[] {
  const rows = db.prepare("SELECT entry_json FROM my_reads_entries WHERE user_id = ? ORDER BY id").all(reader.id) as Array<{ entry_json: string }>;
  return rows.map(({ entry_json }) => JSON.parse(entry_json) as MyRead);
}

function goalsOf(db: Database, reader: Reader): ReadingGoals {
  const rows = db.prepare("SELECT year, target FROM my_reads_goals WHERE user_id = ?").all(reader.id) as Array<{ year: number; target: number }>;
  return Object.fromEntries(rows.map(({ year, target }) => [year, target]));
}

function revisionOf(db: Database, reader: Reader): number {
  return Number(db.prepare("SELECT coalesce(max(sequence), 0) AS revision FROM my_reads_receipts WHERE user_id = ?").get(reader.id)?.revision);
}

// Entries contain user-entered or public catalog details and opaque book IDs. Title, cover and opening
// a linked ebook always come from the current authorized manifest, never from this endpoint.
export function myReadsSnapshot(db: Database, reader: Reader): MyReadsSnapshot {
  return transaction(db, () => ({ revision: revisionOf(db, reader), entries: entriesOf(db, reader), goals: goalsOf(db, reader) }));
}

export function applyMyReadsBatch(db: Database, reader: Reader, changes: unknown[], now = Date.now(),
  authorizedAudio?: (id: string) => { bookId: string | null; title?: string; author?: string | null; hardcoverId?: number | null } | undefined): MyReadsSnapshot & { results: MyReadsResult[] } {
  return transaction(db, () => {
    let entries = entriesOf(db, reader);
    const previous = db.prepare("SELECT fingerprint, rejection FROM my_reads_receipts WHERE user_id = ? AND operation_id = ?");
    const receipt = db.prepare("INSERT INTO my_reads_receipts (user_id, operation_id, fingerprint, rejection) VALUES (?, ?, ?, ?)");
    const put = db.prepare(`INSERT INTO my_reads_entries (user_id, id, book_id, entry_json) VALUES (?, ?, ?, ?)
      ON CONFLICT (user_id, id) DO UPDATE SET book_id = excluded.book_id, entry_json = excluded.entry_json`);
    const book = db.prepare(`SELECT s.source_id, b.title, b.author FROM books b JOIN series s ON s.id = b.series_id
      WHERE b.id = ? AND b.missing_since IS NULL AND b.file_missing_since IS NULL AND b.withdrawn_at IS NULL`);
    const results = changes.map((raw): MyReadsResult => {
      const op = parseMyReadsOperation(raw);
      if (!op) return { id: typeof (raw as { id?: unknown } | null)?.id === "string" ? (raw as { id: string }).id : "", error: "This reading change could not be saved." };
      const fingerprint = createHash("sha256").update(JSON.stringify(op)).digest("hex");
      const old = previous.get(reader.id, op.id);
      if (old) {
        if (old.fingerprint !== fingerprint) return { id: op.id, error: "That reading change was already used." };
        return typeof old.rejection === "string" ? { id: op.id, error: old.rejection } : { id: op.id };
      }
      let error: string | undefined;
      let identity: { title: string; author: string | null; catalogId?: number | null } | undefined;
      const bookId = "bookId" in op ? op.bookId : null;
      if (bookId && op.kind !== "auto-audio") {
        const row = book.get(bookId) as { source_id: string; title: string; author: string | null } | undefined;
        if (!row || !canSeeBook(reader, bookId, row.source_id)) error = "That ebook is unavailable.";
        else identity = row;
      }
      if ((op.kind === "add" || op.kind === "plan") && op.catalogId && reader.managed) {
        error = "The Hardcover catalog is unavailable for this reader.";
      }
      if (op.kind === "auto-audio") {
        const audio = authorizedAudio?.(op.audiobookId);
        if (!audio || audio.bookId !== op.bookId) error = "That audiobook or ebook link is unavailable.";
        else if (audio.title) identity = { title: audio.title, author: audio.author ?? null, catalogId: audio.hardcoverId };
      }
      if (!error && op.kind === "goal") {
        if (op.target === null) db.prepare("DELETE FROM my_reads_goals WHERE user_id = ? AND year = ?").run(reader.id, op.year);
        else db.prepare(`INSERT INTO my_reads_goals (user_id, year, target) VALUES (?, ?, ?)
          ON CONFLICT(user_id, year) DO UPDATE SET target = excluded.target`).run(reader.id, op.year, op.target);
      } else if (!error) {
        const dated = Date.parse(op.at) > now ? { ...op, at: new Date(now).toISOString() } : op;
        const applied = applyMyReads(entries, dated, identity);
        error = applied.error;
        for (const entry of applied.changed) put.run(reader.id, entry.id, entry.bookId, JSON.stringify(entry));
        if (applied.changed.length) entries = updateMyReads(entries, applied.changed);
      }
      receipt.run(reader.id, op.id, fingerprint, error ?? null);
      return error ? { id: op.id, error } : { id: op.id };
    });
    return { revision: revisionOf(db, reader), entries, goals: goalsOf(db, reader), results };
  });
}
