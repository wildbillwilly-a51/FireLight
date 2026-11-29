import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { bookSearchSettings, hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverDiscovery } from "@/lib/server/hardcover.ts";
import { json, problem } from "@/lib/server/http.ts";
import { ownedBookKeys } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can find books.", "admin_only");
  const settings = hardcoverSettings();
  if (!settings || !bookSearchSettings()) return problem(404, "Book discovery is unavailable.", "suggestions_disabled");

  return json(await hardcoverDiscovery(settings, ownedBookKeys(signed.reader.sources)));
}
