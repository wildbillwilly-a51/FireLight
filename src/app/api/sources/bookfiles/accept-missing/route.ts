// "They were removed on purpose": an admin confirms that the book files a
// scan held back (the folder looked unmounted) really are gone.
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json, problem } from "@/lib/server/http.ts";
import { acceptMissing } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can confirm that.", "admin_only");
  return json({ accepted: acceptMissing() });
}
