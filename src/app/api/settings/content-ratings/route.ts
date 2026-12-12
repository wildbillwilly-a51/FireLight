import { contentLabels, labelMask, ratingAge, type RatingReview } from "@/lib/accounts/content-ratings.ts";
import { canSee } from "@/lib/accounts/users.ts";
import { isAdmin, signedIn, type SignedIn } from "@/lib/server/account.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

type EditionRow = {
  id: string; bookId: string; title: string; author: string | null; shelf: string; format: string; source: string; delivered: number;
  sha256: string; age: number | null; labels: number | null;
};

const editionQuery = `SELECT e.id, b.id AS bookId, b.title, b.author, s.label AS shelf, e.format, s.id AS source, e.sha256,
  r.minimum_age AS age, r.labels, EXISTS (
    SELECT 1 FROM book_requests q WHERE q.delivery_source_id = s.id
    AND q.delivered_book_id = b.id AND q.status = 'available' AND q.decided_by = ?
  ) AS delivered
  FROM books b JOIN editions e ON e.id = b.edition_id AND e.book_id = b.id
  JOIN sources s ON s.id = e.source_id
  LEFT JOIN content_ratings r ON r.sha256 = e.sha256
  WHERE s.kind = 'upload' AND b.archived = 0 AND b.missing_since IS NULL AND b.file_missing_since IS NULL`;

function reviewable(signed: SignedIn, row: EditionRow): boolean {
  // The administrator who delivered an edition can still edit its rating
  // after the original is gone. This never exposes the reader's copy.
  return canSee(signed.reader.sources, row.source) || row.delivered === 1;
}

function review(signed: SignedIn) {
  const db = database();
  const readers = db.prepare(`SELECT u.id, u.username FROM users u JOIN managed_readers m ON m.user_id = u.id
    ORDER BY u.username, u.id`).all() as RatingReview["readers"];
  const exceptions = new Map<string, string[]>();
  for (const entry of db.prepare("SELECT sha256, reader_id FROM content_exceptions").all() as { sha256: string; reader_id: string }[]) {
    const current = exceptions.get(entry.sha256) ?? [];
    current.push(entry.reader_id);
    exceptions.set(entry.sha256, current);
  }
  const editionRows = db.prepare(editionQuery + " ORDER BY delivered, b.title COLLATE NOCASE, b.id")
    .all(signed.user.id) as EditionRow[];
  const seen = new Set<string>();
  const editions = editionRows.filter((row) => {
    if (!reviewable(signed, row) || seen.has(row.sha256)) return false;
    seen.add(row.sha256);
    return true;
  }).map(({ id, bookId, title, author, shelf, format, sha256, age, labels, source }) => ({
      id, title, author, shelf, format,
      ...(canSee(signed.reader.sources, source) ? { bookId } : {}),
      rating: age === null ? null : { minimumAge: age, labels: contentLabels(labels ?? 0) },
      exceptions: exceptions.get(sha256) ?? [],
    }));
  return json({ editions, readers } satisfies RatingReview);
}

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an administrator can manage content ratings.");
  return review(signed);
}

export async function POST(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to update content ratings.");
  const body = await readJson(request, 4096).catch(() => null) as Record<string, unknown> | null;
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an administrator can manage content ratings.");
  if (typeof body?.id !== "string") return problem(400, "Choose an uploaded edition.");
  const db = database();
  const row = db.prepare(editionQuery + " AND e.id = ?").get(signed.user.id, body.id) as EditionRow | undefined;
  if (!row || !reviewable(signed, row)) return problem(404, "That edition is unavailable.");
  if (body.action === "rate") {
    const labels = labelMask(body.labels);
    if (!ratingAge(body.minimumAge) || labels === null) return problem(400, "Choose an age from 0 to 18 and valid content labels.");
    db.prepare(`INSERT INTO content_ratings (sha256, minimum_age, labels) VALUES (?, ?, ?)
      ON CONFLICT (sha256) DO UPDATE SET minimum_age = excluded.minimum_age, labels = excluded.labels`)
      .run(row.sha256, body.minimumAge, labels);
  } else if (body.action === "unrate") {
    db.prepare("DELETE FROM content_ratings WHERE sha256 = ?").run(row.sha256);
  } else if (body.action === "exception" && typeof body.readerId === "string" && typeof body.enabled === "boolean") {
    if (row.age === null) return problem(409, "Review this edition before adding a reader exception.");
    const reader = db.prepare("SELECT 1 FROM managed_readers WHERE user_id = ?").get(body.readerId);
    if (!reader) return problem(404, "Choose a managed reader.");
    if (body.enabled) {
      db.prepare("INSERT OR IGNORE INTO content_exceptions (reader_id, sha256) VALUES (?, ?)").run(body.readerId, row.sha256);
    } else {
      db.prepare("DELETE FROM content_exceptions WHERE reader_id = ? AND sha256 = ?").run(body.readerId, row.sha256);
    }
  } else return problem(400, "Choose a rating or exception action.");
  return review(signed);
}
