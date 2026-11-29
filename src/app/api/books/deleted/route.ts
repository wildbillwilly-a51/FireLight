// Book files an admin deleted that can still be put back (30 days).
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json, problem } from "@/lib/server/http.ts";
import { deletedBooks } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can see deleted book files.", "admin_only");
  return json({ deleted: deletedBooks() });
}
