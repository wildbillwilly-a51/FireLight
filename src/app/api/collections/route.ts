import { applyCollectionAction, collectionCatalog, CollectionProblem, parseCollectionAction } from "@/lib/library/collection-store.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json, problem, readJson } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can organize shared collections.", "admin_only");
  return json(collectionCatalog(database(), signed.reader));
}

export async function POST(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can organize shared collections.", "admin_only");
  try {
    const action = parseCollectionAction(await readJson(request, 128 * 1024));
    return json(applyCollectionAction(database(), signed.reader, action));
  } catch (error) {
    if (error instanceof CollectionProblem) return problem(400, error.message);
    if (error instanceof RangeError) return problem(413, "Choose fewer books at a time.");
    if (error instanceof SyntaxError) return problem(400, "Choose a valid collection action.");
    throw error;
  }
}
