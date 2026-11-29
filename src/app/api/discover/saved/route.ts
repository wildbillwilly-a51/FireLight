import { catalogId, type CatalogBook } from "@/lib/discover.ts";
import { signedIn } from "@/lib/server/account.ts";
import { hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverBook } from "@/lib/server/hardcover.ts";
import { json, problem } from "@/lib/server/http.ts";
import { database, ownedBookKeys } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

function readerFor(request: Request) {
  const signed = signedIn(request, { bind: true });
  return signed instanceof Response ? signed : signed.reader;
}

function savedBooks(readerId: string): CatalogBook[] {
  const rows = database().prepare(`
    SELECT snapshot FROM discover_saved WHERE user_id = ?
    ORDER BY saved_at DESC, hardcover_id DESC
  `).all(readerId) as { snapshot: string }[];
  return rows.map(({ snapshot }) => JSON.parse(snapshot) as CatalogBook);
}

export function GET(request: Request) {
  const reader = readerFor(request);
  return reader instanceof Response ? reader : json(savedBooks(reader.id));
}

export async function PUT(request: Request) {
  const reader = readerFor(request);
  if (reader instanceof Response) return reader;
  const id = catalogId(new URL(request.url).searchParams.get("id"));
  if (!id) return problem(400, "Choose a valid catalog book.");
  const db = database();
  if (db.prepare("SELECT 1 FROM discover_saved WHERE user_id = ? AND hardcover_id = ?").get(reader.id, id)) {
    return json(savedBooks(reader.id));
  }
  const settings = hardcoverSettings();
  if (!settings) return problem(404, "Discover is unavailable.", "suggestions_disabled");
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    const book = await hardcoverBook(settings, id, ownedBookKeys(reader.sources), signal);
    if (!book) return problem(404, "This book could not be found on Hardcover.");
    db.prepare("INSERT OR IGNORE INTO discover_saved (user_id, hardcover_id, snapshot) VALUES (?, ?, ?)")
      .run(reader.id, book.id, JSON.stringify(book));
    return json(savedBooks(reader.id));
  } catch {
    return problem(424, "Couldn’t save this book. Try again shortly.", "hardcover_unavailable");
  }
}

export function DELETE(request: Request) {
  const reader = readerFor(request);
  if (reader instanceof Response) return reader;
  const id = catalogId(new URL(request.url).searchParams.get("id"));
  if (!id) return problem(400, "Choose a valid catalog book.");
  database().prepare("DELETE FROM discover_saved WHERE user_id = ? AND hardcover_id = ?").run(reader.id, id);
  return json(savedBooks(reader.id));
}
