import { canSee } from "@/lib/accounts/users.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { bookSearchSettings, hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverSuggestions } from "@/lib/server/hardcover.ts";
import { json, problem } from "@/lib/server/http.ts";
import { BOOK_FILES_ID, database, ownedBookKeys } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ bookId: string }> }) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can find books.", "admin_only");
  const settings = hardcoverSettings();
  if (!settings || !bookSearchSettings()) return problem(404, "Book suggestions are unavailable.", "suggestions_disabled");
  if (!canSee(signed.reader.sources, BOOK_FILES_ID)) return problem(404, "Unknown book.");

  const { bookId } = await context.params;
  const db = database();
  const book = db.prepare(`
    SELECT b.title, b.author, CASE WHEN json_type(e.metadata_json, '$.authors') = 'array'
           THEN json_extract(e.metadata_json, '$.authors') END AS authors,
           json_extract(e.metadata_json, '$.language') AS language
    FROM books b JOIN series s ON s.id = b.series_id JOIN editions e ON e.id = b.edition_id
    WHERE b.id = ? AND s.source_id = ? AND b.missing_since IS NULL AND b.file_missing_since IS NULL
  `).get(bookId, BOOK_FILES_ID) as { title: string; author: string | null; authors: string | null; language: string | null } | undefined;
  if (!book) return problem(404, "Unknown book.");

  const authors = new Set(book.author ? [book.author] : []);
  if (book.authors) {
    const names = JSON.parse(book.authors) as unknown;
    if (Array.isArray(names)) for (const name of names) if (typeof name === "string" && name.trim()) authors.add(name);
  }
  const isbns = (db.prepare(`
    SELECT key FROM book_keys WHERE book_id = ? AND key GLOB 'isbn:*' ORDER BY key LIMIT 13
  `).all(bookId) as { key: string }[]).map(({ key }) => key.slice(5)).filter((isbn) => /^97[89]\d{10}$/.test(isbn));
  const language = /^(?!und)([a-z]{2})(?:[-_]|$)/i.exec(book.language?.trim() ?? "")?.[1].toLowerCase() ?? "";
  if (isbns.length > 12) return json({ book: null, next: null, similar: [] });

  const owned = ownedBookKeys(signed.reader.sources);
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    return json(await hardcoverSuggestions(settings, { title: book.title, authors: [...authors], isbns, language }, owned, signal));
  } catch {
    return problem(424, "Couldn’t load suggestions from Hardcover. Try again shortly.", "hardcover_unavailable");
  }
}
