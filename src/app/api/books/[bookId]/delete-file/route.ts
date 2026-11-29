// An admin deletes a book file (docs/architecture.md, "Removing books"). The
// file moves to a hidden folder and can be put back for 30 days; the book
// leaves the library for every reader at once.
import { DeleteRefused } from "@/lib/books/delete-file.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json, problem } from "@/lib/server/http.ts";
import { deleteBook } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ bookId: string }> }) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can delete book files.", "admin_only");
  const { bookId } = await context.params;
  if (!/^b_[0-9a-f]{20}$/.test(bookId)) return problem(400, "Unknown book.");
  try {
    return json({ deleted: await deleteBook(bookId, signed.user.id) });
  } catch (error) {
    if (error instanceof DeleteRefused) return problem(error.code === "unknown_book" ? 404 : 409, error.message, error.code);
    throw error;
  }
}
