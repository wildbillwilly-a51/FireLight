// An admin puts a deleted book file back; the book returns with the same id,
// so every reader's places and bookmarks still apply.
import { DeleteRefused } from "@/lib/books/delete-file.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json, problem } from "@/lib/server/http.ts";
import { restoreBook } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ deletionId: string }> }) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can put deleted book files back.", "admin_only");
  const { deletionId } = await context.params;
  if (!/^d_[0-9a-f]{20}$/.test(deletionId)) return problem(400, "Unknown deleted book.");
  try {
    return json({ restored: await restoreBook(deletionId) });
  } catch (error) {
    if (error instanceof DeleteRefused) return problem(error.code === "unknown_deletion" ? 404 : 409, error.message, error.code);
    throw error;
  }
}
