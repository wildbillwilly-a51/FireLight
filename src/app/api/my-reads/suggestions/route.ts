import { canSeeBook } from "@/lib/accounts/users.ts";
import { entriesOf } from "@/lib/library/my-reads.ts";
import { audiobookById } from "@/lib/server/audiobook.ts";
import { signedIn } from "@/lib/server/account.ts";
import { hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverSuggestions } from "@/lib/server/hardcover.ts";
import { json, problem } from "@/lib/server/http.ts";
import { database, ownedBookKeys } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const settings = hardcoverSettings();
  if (signed.reader.managed || !settings) return problem(404, "Hardcover suggestions are unavailable.");

  const db = database();
  const entries = entriesOf(db, signed.reader).filter((entry) => !entry.removed);
  const candidates = entries.flatMap((entry) => {
    let author = entry.author;
    let title = entry.title;
    let catalogId = entry.catalogId;
    if (!title && entry.audiobookId) {
      const audio = audiobookById(db, signed, entry.audiobookId)?.book;
      if (audio) {
        title = audio.title;
        author = audio.author ?? "";
        catalogId = audio.hardcoverId ?? catalogId;
      }
    }
    if (entry.bookId && !title) {
      const book = db.prepare(`SELECT b.title, b.author, s.source_id FROM books b JOIN series s ON s.id = b.series_id
        WHERE b.id = ? AND b.withdrawn_at IS NULL AND b.missing_since IS NULL AND b.file_missing_since IS NULL`)
        .get(entry.bookId) as { title: string; author: string | null; source_id: string } | undefined;
      if (!book || !canSeeBook(signed.reader, entry.bookId, book.source_id)) return [];
      title = book.title;
      author = book.author ?? "";
    }
    if (!title || !author) return [];
    return entry.readings.filter((reading) => reading.read).map((reading) => ({
      title, author, catalogId, stars: reading.stars ?? 0, finishedOn: reading.finishedOn ?? entry.changedAt,
    }));
  }).sort((a, b) => b.stars - a.stars || b.finishedOn.localeCompare(a.finishedOn));
  const seed = candidates[0];
  if (!seed) return json({ seed: null, books: [] });
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    const related = await hardcoverSuggestions(settings, { title: seed.title, authors: [seed.author], isbns: [], language: "" },
      ownedBookKeys(signed.reader.sources), signal, seed.catalogId);
    const logged = new Set(entries.map((entry) => entry.catalogId).filter(Boolean));
    const books = [related.next, ...related.similar].flatMap((book) => book && !logged.has(book.id) ? [book] : []).slice(0, 6);
    return json({ seed: seed.title, books });
  } catch {
    return problem(424, "Hardcover suggestions are temporarily unavailable.");
  }
}
