import { isBookDestination } from "@/lib/books/destination.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { addInboxBook, listInbox } from "@/lib/server/book-downloads.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { UploadProblem } from "@/lib/server/managed-uploads.ts";

export const dynamic = "force-dynamic";

function failure(error: unknown) {
  if (error instanceof UploadProblem) return problem(error.status, error.message);
  return problem(503, "Completed downloads are unavailable. Try again.");
}

export async function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an administrator can review completed downloads.");
  try {
    return json({ books: await listInbox(signed.user.id) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an administrator can review completed downloads.");
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to add a book.");
  const body = await readJson(request, 4096).catch(() => null) as { id?: unknown; destination?: unknown } | null;
  if (typeof body?.id !== "string" || !/^[a-f0-9]{64}$/.test(body.id) || !isBookDestination(body.destination)) {
    return problem(400, "Choose a completed download and a library.");
  }
  try {
    await addInboxBook(signed.reader, body.id, body.destination);
    return json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
