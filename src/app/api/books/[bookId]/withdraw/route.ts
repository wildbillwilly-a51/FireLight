import { setBookWithdrawal } from "@/lib/library/withdrawal.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json, problem, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ bookId: string }> };

async function change(request: Request, { params }: Context, withdraw: boolean) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to manage this book.");
  const { bookId } = await params;
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!/^b_[0-9a-f]{20}$/.test(bookId) || !setBookWithdrawal(database(), bookId, signed.reader, isAdmin(signed), withdraw)) {
    return problem(404, "Unknown book.");
  }
  return json({ ok: true });
}

export function POST(request: Request, context: Context) {
  return change(request, context, true);
}

export function DELETE(request: Request, context: Context) {
  return change(request, context, false);
}
