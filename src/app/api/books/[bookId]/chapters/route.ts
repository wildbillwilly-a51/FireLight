// Chapter text for downloading: /api/books/<id>/chapters?numbers=1,2,3 (at most 25).
// With &revision=<r>, answers 409 if the book has changed since, so a device
// never mixes chapters of two editions.
import { canSee } from "@/lib/accounts/users.ts";
import { bookRevision, bookSourceId, getChapters } from "@/lib/library/queries.ts";
import { signedIn } from "@/lib/server/account.ts";
import { json, problem } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

const MAX = 25;

export async function GET(request: Request, context: { params: Promise<{ bookId: string }> }) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const { bookId } = await context.params;
  if (!/^b_[0-9a-f]{20}$/.test(bookId)) return problem(400, "Unknown book.");
  // A book this reader may not see is answered exactly like one that does not exist.
  const source = bookSourceId(database(), bookId);
  if (!source || !canSee(signed.reader.sources, source)) return problem(404, "Unknown book.");
  const params = new URL(request.url).searchParams;
  const raw = params.get("numbers") ?? "";
  const numbers = [...new Set(raw.split(",").map((value) => Number(value.trim())))].filter(
    (value) => Number.isInteger(value) && value >= 1 && value <= 100_000,
  );
  if (!numbers.length || numbers.length > MAX) return problem(400, `Ask for 1 to ${MAX} chapters.`);
  const db = database();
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
