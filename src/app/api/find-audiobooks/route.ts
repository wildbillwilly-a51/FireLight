import { AUDIOBOOK_JOB_ID, type DownloadAudiobook } from "@/lib/audiobook-downloads.ts";
import { bookReleaseQueries, MAX_BOOK_SEARCH_FIELD, MAX_QUERY } from "@/lib/usenet.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { audiobookDownloadFolder, listAudiobookDownloads, refreshAudiobookDownloads } from "@/lib/server/audiobook-downloads.ts";
import { searchBooks, sendAudiobook } from "@/lib/server/book-search.ts";
import { bookSearchSettings } from "@/lib/server/config.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

type FindAudiobook = {
  query?: unknown;
  book?: { title?: unknown; author?: unknown; hardcoverId?: unknown };
  id?: unknown;
};

export async function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed) || signed.reader.managed) return problem(403, "Only an administrator can see these downloads.", "admin_only");
  const db = database();
  void refreshAudiobookDownloads(db);
  return json({ jobs: listAudiobookDownloads(db, signed.user.id) });
}

export async function POST(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to download an audiobook.", "origin_required");
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed) || signed.reader.managed) return problem(403, "Only an administrator can find audiobooks.", "admin_only");
  const settings = bookSearchSettings();
  if (!settings || !await audiobookDownloadFolder()) return problem(503, "Audiobook downloads are unavailable.", "audiobook_downloads_unavailable");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return problem(415, "This request must use JSON.");
  }
  let body: FindAudiobook | null;
  try {
    body = await readJson(request, 4096) as FindAudiobook | null;
  } catch (error) {
    return problem(error instanceof RangeError ? 413 : 400, "The audiobook search request could not be read.");
  }
  if (body && typeof body.id === "string" && AUDIOBOOK_JOB_ID.test(body.id) &&
      body.query === undefined && body.book === undefined) {
    const current = signedIn(request, { bind: true });
    if (current instanceof Response) return current;
    if (!isAdmin(current) || current.reader.managed || current.user.id !== signed.user.id) {
      return problem(403, "Only an administrator can send audiobook downloads.", "admin_only");
    }
    return json({ outcomes: [await sendAudiobook(settings, current.user.id, body.id)] });
  }
  let query: string | undefined;
  let fallback: string | undefined;
  let audio: DownloadAudiobook = { title: "", author: null, hardcoverId: null };
  if (body && body.id === undefined && typeof body.query === "string" && body.book === undefined) {
    query = body.query.trim();
  } else if (body && body.id === undefined && body.query === undefined &&
      typeof body.book?.title === "string" && typeof body.book.author === "string" &&
      body.book.title.length <= MAX_BOOK_SEARCH_FIELD && body.book.author.length <= MAX_BOOK_SEARCH_FIELD) {
    const hardcoverId = body.book.hardcoverId;
    if (hardcoverId !== undefined && (typeof hardcoverId !== "number" || !Number.isSafeInteger(hardcoverId) ||
        hardcoverId < 1 || hardcoverId > 2147483647)) return problem(400, "Choose a valid audiobook from Discover.");
    const title = body.book.title.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
    const author = body.book.author.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
    [query, fallback] = bookReleaseQueries(title, author);
    audio = { title: title.slice(0, 180), author: author.slice(0, 160) || null, hardcoverId: hardcoverId ?? null };
  }
  if (!query || query.length > MAX_QUERY) return problem(400, `Enter a title or author of up to ${MAX_QUERY} characters.`);
  try {
    return json(await searchBooks(settings, signed.user.id, query, fallback, request.signal, audio));
  } catch {
    return problem(424, "Couldn’t search NZBHydra2. Try again shortly.", "hydra_unavailable");
  }
}
