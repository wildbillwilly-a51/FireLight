import { applyMyReadsBatch, myReadsSnapshot } from "@/lib/library/my-reads.ts";
import { audiobookById } from "@/lib/server/audiobook.ts";
import { signedIn } from "@/lib/server/account.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  return json({ ...myReadsSnapshot(database(), signed.reader), supportsAudiobooks: true, supportsPlanning: true });
}

export async function POST(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight to update My Reads.", "origin_required");
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    return problem(error instanceof RangeError ? 413 : 400, "These reading changes could not be read.");
  }
  const operations = (body as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(operations) || operations.length > 24) return problem(400, "Send up to 24 reading changes.");
  // Resolve grants again after reading an asynchronous request body.
  const current = signedIn(request, { bind: true });
  if (current instanceof Response) return current;
  const db = database();
  return json({ ...applyMyReadsBatch(db, current.reader, operations, Date.now(),
    (id) => audiobookById(db, current, id)?.book), supportsAudiobooks: true, supportsPlanning: true });
}
