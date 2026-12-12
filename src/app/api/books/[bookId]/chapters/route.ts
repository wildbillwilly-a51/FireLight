// Chapter text for downloading: /api/books/<id>/chapters?numbers=1,2,3 (at most 25).
// With &revision=<r>, answers 409 if the book has changed since, so a device
// never mixes chapters of two editions.
import { canSeeBook } from "@/lib/accounts/users.ts";
import { bookRevision, bookSourceId, getChapters } from "@/lib/library/queries.ts";
import { signedIn } from "@/lib/server/account.ts";
import { json, problem } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

const MAX = 25;
type Context = { params: Promise<{ bookId: string }> };

async function access(request: Request, context: Context) {
  const { bookId } = await context.params;
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!/^b_[0-9a-f]{20}$/.test(bookId)) return problem(400, "Unknown book.");
  // A book this reader may not see is answered exactly like one that does not exist.
  const db = database();
  const source = bookSourceId(db, bookId);
  if (!source || !canSeeBook(signed.reader, bookId, source)) return problem(404, "Unknown book.");
  const params = new URL(request.url).searchParams;
  return { db, bookId, params };
}

export async function HEAD(request: Request, context: Context) {
  const result = await access(request, context);
  if (result instanceof Response) return new Response(null, { status: result.status, headers: result.headers });
  const revision = result.params.get("revision");
  const current = revision === null || bookRevision(result.db, result.bookId) === revision;
  return new Response(null, { status: current ? 204 : 409, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request, context: Context) {
  const result = await access(request, context);
  if (result instanceof Response) return result;
  const { db, bookId, params } = result;
  const raw = params.get("numbers") ?? "";
  const numbers = [...new Set(raw.split(",").map((value) => Number(value.trim())))].filter(
    (value) => Number.isInteger(value) && value >= 1 && value <= 100_000,
  );
  if (!numbers.length || numbers.length > MAX) return problem(400, `Ask for 1 to ${MAX} chapters.`);
  const revision = params.get("revision");
  if (revision !== null && bookRevision(db, bookId) !== revision) return problem(409, "The book changed; download it again.");
  const chapters = getChapters(db, bookId, numbers).map((chapter) => ({
    number: chapter.number,
    title: chapter.title,
    sha256: chapter.sha256,
    versionId: chapter.versionId,
    text: chapter.text,
  }));
  return json({ bookId, chapters });
}
