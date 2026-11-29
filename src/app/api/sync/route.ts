// Device sync: POST uploads queued operations (reading places and bookmark
// changes) and answers with every device's latest place and every bookmark
// (deletes as tombstones) and the reader's removed books; GET returns those
// without uploading.
// Everything is the signed-in reader's own, for books they may see.
import { applyOperations, listBookmarks, listPositions, listShelf, pruneReceipts } from "@/lib/library/positions.ts";
import { signedIn } from "@/lib/server/account.ts";
import { json, problem, readJson } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

const MAX_OPERATIONS = 200;

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const db = database();
  return json({ positions: listPositions(db, signed.reader), bookmarks: listBookmarks(db, signed.reader), shelf: listShelf(db, signed.reader) });
}

export async function POST(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    return problem(error instanceof RangeError ? 413 : 400, "The sync upload could not be read.");
  }
  const operations = (body as { operations?: unknown })?.operations;
  if (!Array.isArray(operations) || operations.length > MAX_OPERATIONS) {
    return problem(400, `Send 0 to ${MAX_OPERATIONS} operations.`);
  }
  const db = database();
  const results = applyOperations(db, operations, signed.reader);
  if (Math.random() < 0.02) pruneReceipts(db);
  return json({
    results,
    positions: listPositions(db, signed.reader),
    bookmarks: listBookmarks(db, signed.reader),
    shelf: listShelf(db, signed.reader),
  });
}
