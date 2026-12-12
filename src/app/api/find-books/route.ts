import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { searchBooks, sendBooks } from "@/lib/server/book-search.ts";
import { canSee } from "@/lib/accounts/users.ts";
import { isBookDestination, SHARED_UPLOADS_ID } from "@/lib/books/destination.ts";
import { bookDownloadFolders } from "@/lib/server/book-downloads.ts";
import { bookSearchSettings } from "@/lib/server/config.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { bookReleaseQueries, MAX_BOOK_SEARCH_FIELD, MAX_QUERY, MAX_SELECTION } from "@/lib/usenet.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can find books.", "admin_only");
  const settings = bookSearchSettings();
  if (!settings) return problem(404, "Find books is unavailable.", "book_search_disabled");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return problem(415, "This request must use JSON.");
  }
  let body: { query?: unknown; book?: { title?: unknown; author?: unknown }; ids?: unknown; destination?: unknown } | null;
  try {
    body = await readJson(request, 4096) as typeof body;
  } catch (error) {
    return problem(error instanceof RangeError ? 413 : 400, "The Find books request could not be read.");
  }
  if (body && body.ids === undefined && (body.query !== undefined || body.book !== undefined)) {
    let query: string | undefined;
    let fallback: string | undefined;
    if (typeof body.query === "string" && body.book === undefined) {
      query = body.query.trim();
    } else if (body.query === undefined && typeof body.book?.title === "string" && typeof body.book.author === "string" &&
               body.book.title.length <= MAX_BOOK_SEARCH_FIELD && body.book.author.length <= MAX_BOOK_SEARCH_FIELD) {
      [query, fallback] = bookReleaseQueries(body.book.title, body.book.author);
    }
    if (!query || query.length > MAX_QUERY) return problem(400, `Enter a title or author of up to ${MAX_QUERY} characters.`);
    try {
      return json(await searchBooks(settings, signed.user.id, query, fallback, request.signal));
    } catch {
      return problem(424, "Couldn’t search NZBHydra2. Try again shortly.", "hydra_unavailable");
    }
  }
  const ids: unknown = body?.ids;
  if (body?.query === undefined && body?.book === undefined && Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_SELECTION &&
      ids.every((id) => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id))) {
    if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to download a book.");
    const destination = body?.destination;
    if (!isBookDestination(destination)) return problem(400, "Choose Private or Shared library before downloading.");
    if (destination === "shared" && !canSee(signed.reader.sources, SHARED_UPLOADS_ID)) {
      return problem(403, "Ask an administrator for shared library access.");
    }
    if (!await bookDownloadFolders()) return problem(503, "The completed book folders are unavailable.");
    return json({ outcomes: await sendBooks(settings, signed.user.id, [...new Set<string>(ids)], destination) });
  }
  return problem(400, `Select up to ${MAX_SELECTION} search results to send.`);
}
