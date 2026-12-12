import { catalogId, type CatalogBook } from "@/lib/discover.ts";
import type { Reader } from "@/lib/accounts/users.ts";
import { applyMyReadsBatch, entriesOf } from "@/lib/library/my-reads.ts";
import { myReadsId } from "@/lib/my-reads.ts";
import { signedIn } from "@/lib/server/account.ts";
import { hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverBook } from "@/lib/server/hardcover.ts";
import { json, problem, sameOriginWrite } from "@/lib/server/http.ts";
import { database, ownedBookKeys } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

function readerFor(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (signed.reader.managed) return problem(403, "Discover is unavailable for this reader.", "feature_off");
  return signed.reader;
}

function savedBooks(reader: Reader): CatalogBook[] {
  const db = database();
  const legacy = db.prepare("SELECT hardcover_id, snapshot FROM discover_saved WHERE user_id = ? AND json_valid(snapshot)").all(reader.id) as
    Array<{ hardcover_id: number; snapshot: string }>;
  const oldCards = new Map(legacy.map(({ hardcover_id, snapshot }) => [hardcover_id, JSON.parse(snapshot) as CatalogBook]));
  return entriesOf(db, reader).flatMap((entry) => {
    if (entry.removed || entry.readings.length || !entry.catalogId) return [];
    const old = oldCards.get(entry.catalogId);
    const book: CatalogBook = {
      description: "", authors: entry.author ? [entry.author] : [], originalDate: null, series: [], ebookDate: null,
      ...old, id: entry.catalogId, title: entry.title, author: entry.author, owned: false,
    };
    return [{ book, at: entry.changedAt }];
  }).sort((a, b) => b.at.localeCompare(a.at) || b.book.id - a.book.id).map(({ book }) => book);
}

export function GET(request: Request) {
  const reader = readerFor(request);
  return reader instanceof Response ? reader : json(savedBooks(reader));
}

export async function PUT(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight to update Saved.");
  const reader = readerFor(request);
  if (reader instanceof Response) return reader;
  const id = catalogId(new URL(request.url).searchParams.get("id"));
  if (!id) return problem(400, "Choose a valid catalog book.");
  const db = database();
  const existing = entriesOf(db, reader).find((entry) => entry.catalogId === id && !entry.removed && !entry.mergedInto);
  if (existing) return existing.readings.length ? problem(409, "This book is already in My Reads.") : json(savedBooks(reader));
  const settings = hardcoverSettings();
  if (!settings) return problem(404, "Discover is unavailable.", "suggestions_disabled");
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    const book = await hardcoverBook(settings, id, ownedBookKeys(reader.sources), signal);
    if (!book) return problem(404, "This book could not be found on Hardcover.");
    const current = readerFor(request);
    if (current instanceof Response) return current;
    // Keep the cached Hardcover details available when Discover is offline.
    db.prepare(`INSERT INTO discover_saved (user_id, hardcover_id, snapshot) VALUES (?, ?, ?)
      ON CONFLICT(user_id, hardcover_id) DO UPDATE SET snapshot = excluded.snapshot`)
      .run(current.id, book.id, JSON.stringify(book));
    const result = applyMyReadsBatch(db, current, [{
      kind: "plan", id: myReadsId(), entryId: myReadsId(), at: new Date().toISOString(),
      catalogId: book.id, title: book.title.slice(0, 240), author: book.author.slice(0, 160),
    }]).results[0];
    return result.error ? problem(409, result.error) : json(savedBooks(current));
  } catch {
    return problem(424, "Couldn’t save this book. Try again shortly.", "hardcover_unavailable");
  }
}

export function DELETE(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight to update Saved.");
  const reader = readerFor(request);
  if (reader instanceof Response) return reader;
  const id = catalogId(new URL(request.url).searchParams.get("id"));
  if (!id) return problem(400, "Choose a valid catalog book.");
  const db = database();
  const entry = entriesOf(db, reader).find((item) => item.catalogId === id && !item.removed && !item.readings.length);
  if (entry) applyMyReadsBatch(db, reader, [{ kind: "remove", id: myReadsId(), at: new Date().toISOString(), entryId: entry.id }]);
  return json(savedBooks(reader));
}
