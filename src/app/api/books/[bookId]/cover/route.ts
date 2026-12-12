import { canSeeBook } from "@/lib/accounts/users.ts";
import { bookCover, bookSourceId } from "@/lib/library/queries.ts";
import { signedIn } from "@/lib/server/account.ts";
import { problem } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ bookId: string }> }) {
  const { bookId } = await context.params;
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const hash = new URL(request.url).searchParams.get("v");
  if (!/^b_[0-9a-f]{20}$/.test(bookId) || !hash || !/^[0-9a-f]{64}$/.test(hash)) return problem(404, "Cover unavailable.");
  const db = database();
  const source = bookSourceId(db, bookId);
  if (!source || !canSeeBook(signed.reader, bookId, source)) return problem(404, "Cover unavailable.");
  const jpeg = bookCover(db, bookId, hash, signed.reader.sources);
  if (!jpeg) return problem(404, "Cover unavailable.");
  return new Response(new Uint8Array(jpeg), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
