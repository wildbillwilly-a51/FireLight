import { randomUUID } from "node:crypto";
import type { BookRequest, BookRequestView, DeliveryChoice, RequestStatus, RequestTitle } from "@/lib/accounts/book-request.ts";
import { canRequestBooks, DELIVERY_SOURCE_PREFIX, FAMILY_SOURCE } from "@/lib/accounts/reader-profile.ts";
import { permitsEdition } from "@/lib/accounts/content-ratings.ts";
import { canSee, canSeeBook, getUser, managedReader, visibleSources } from "@/lib/accounts/users.ts";
import { isBookDestination, SHARED_UPLOADS_ID, type BookDestination } from "@/lib/books/destination.ts";
import { nowIso, transaction } from "@/lib/db/database.ts";
import { catalogId } from "@/lib/discover.ts";
import { isAdmin, signedIn, type SignedIn } from "@/lib/server/account.ts";
import { hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverBook } from "@/lib/server/hardcover.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";
import { copyReviewedUpload, UploadProblem } from "@/lib/server/managed-uploads.ts";

export const dynamic = "force-dynamic";

type Entry = {
  id: string; readerId: string; reader: string; title: string; author: string; note: string; status: RequestStatus;
  updatedAt: string; decisionNote: string; sourceId: string | null; bookId: string | null;
  destination: BookDestination; requiresRating: number; canShare: number;
};

type Original = Omit<DeliveryChoice, "reviewed"> & { reviewed: number; sourceId: string; file: string; sha256: string; size: number };

const requestColumns = `SELECT r.id, r.reader_id AS readerId, u.username AS reader, r.title, r.author, r.note, r.status,
  r.updated_at AS updatedAt, r.decision_note AS decisionNote, r.destination, b.id AS bookId, s.source_id AS sourceId,
  (m.user_id IS NOT NULL) AS requiresRating,
  (m.user_id IS NULL AND u.role = 'reader' AND u.disabled_at IS NULL AND EXISTS (
    SELECT 1 FROM source_grants g WHERE g.user_id = u.id AND g.source_id = '${SHARED_UPLOADS_ID}'
  )) AS canShare
  FROM book_requests r JOIN users u ON u.id = r.reader_id LEFT JOIN managed_readers m ON m.user_id = r.reader_id
  LEFT JOIN books b ON b.id = r.delivered_book_id AND b.withdrawn_at IS NULL AND b.missing_since IS NULL AND b.file_missing_since IS NULL
  LEFT JOIN series s ON s.id = b.series_id AND s.missing_since IS NULL
    AND s.source_id = CASE r.destination WHEN 'shared' THEN '${SHARED_UPLOADS_ID}' ELSE r.delivery_source_id END`;

const editionColumns = `SELECT b.id AS bookId, e.id AS editionId, b.title, b.author, s.label AS shelf,
  s.id AS sourceId, f.path AS file, e.sha256, f.size, (r.sha256 IS NOT NULL) AS reviewed
  FROM books b JOIN editions e ON e.id = b.edition_id
  JOIN sources s ON s.id = e.source_id
  JOIN book_files f ON f.edition_id = e.id AND f.source_id = s.id
  LEFT JOIN content_ratings r ON r.sha256 = e.sha256
  WHERE s.kind = 'upload' AND b.missing_since IS NULL AND b.file_missing_since IS NULL
  AND b.archived = 0 AND b.withdrawn_at IS NULL AND f.state = 'imported' AND f.missing_since IS NULL`;

function canUse(signed: SignedIn): boolean {
  const admin = isAdmin(signed);
  return admin || Boolean(signed.reader.managed?.catalog) || canRequestBooks(admin, signed.reader.managed);
}

function view(signed: SignedIn) {
  const admin = isAdmin(signed);
  const policy = signed.reader.managed;
  const canRequest = canRequestBooks(admin, policy);
  const db = database();
  const entries = admin || canRequest
    ? db.prepare(`${requestColumns} WHERE (? OR r.reader_id = ?)
      ORDER BY r.status IN ('pending', 'approved') DESC, r.updated_at DESC, r.id LIMIT 150`)
      .all(Number(admin), signed.user.id) as Entry[]
    : [];
  const requests = entries.map(({ id, title, author, note, status, updatedAt, decisionNote, reader, sourceId, bookId,
    destination, requiresRating, canShare }): BookRequest => ({
    id, title, author, note, status, updatedAt, decisionNote, destination,
    ...(admin ? { reader, requiresRating: Boolean(requiresRating), canShare: Boolean(canShare) } : {}),
    ...(!admin && status === "available" && sourceId && bookId && canSeeBook(signed.reader, bookId, sourceId) ? { bookId } : {}),
  }));
  const hasFamily = policy?.catalog && db.prepare("SELECT 1 FROM source_grants WHERE user_id = ? AND source_id = ?")
    .get(signed.user.id, FAMILY_SOURCE);
  const catalog = hasFamily ? (db.prepare(`SELECT b.id, b.title, b.author FROM books b JOIN series s ON s.id = b.series_id
    WHERE s.source_id = ? AND b.archived = 0 AND b.withdrawn_at IS NULL
    AND b.missing_since IS NULL AND b.file_missing_since IS NULL
    ORDER BY b.title, b.id`).all(FAMILY_SOURCE) as (RequestTitle & { id: string })[])
    .filter(({ id }) => signed.reader.ratedBooks?.has(id)).slice(0, 150).map(({ title, author }) => ({ title, author })) : [];
  const editions = admin && entries.some((item) => item.status === "approved")
    ? (db.prepare(`${editionColumns} ORDER BY b.title, b.id`).all() as Original[])
      .filter((row) => canSee(signed.reader.sources, row.sourceId))
      .map(({ bookId, editionId, title, author, shelf, reviewed }) => ({ bookId, editionId, title, author, shelf, reviewed: Boolean(reviewed) }))
    : [];
  return json({ requests, catalog, editions, canRequest } satisfies BookRequestView);
}

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  return canUse(signed) ? view(signed) : problem(403, "Book requests are off for this reader.", "feature_off");
}

function text(value: unknown, maximum: number) {
  return typeof value === "string" && value.trim().length <= maximum ? value.trim() : null;
}

async function create(request: Request, signed: SignedIn, body: Record<string, unknown>) {
  if (!canRequestBooks(isAdmin(signed), signed.reader.managed)) {
    return problem(403, "Book requests are off for this reader.", "feature_off");
  }
  const note = text(body.note ?? "", 500);
  if (note === null) return problem(400, "Keep the note under 500 characters.");
  let title = text(body.title, 160);
  let author = text(body.author ?? "", 120);
  let hardcoverId: number | null = null;
  if (body.catalogBookId !== undefined) {
    if (signed.reader.managed) return problem(403, "Request by title or use the Family catalogue.", "feature_off");
    const id = typeof body.catalogBookId === "number" ? catalogId(String(body.catalogBookId)) : null;
    if (!id) return problem(400, "Choose a valid catalog book.");
    const settings = hardcoverSettings();
    if (!settings) return problem(404, "Discover is unavailable.");
    try {
      const book = await hardcoverBook(settings, id, new Set(), AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]));
      if (!book) return problem(404, "This book could not be found on Hardcover.");
      hardcoverId = book.id;
      title = book.title.slice(0, 160);
      author = book.author.slice(0, 120);
    } catch {
      return problem(424, "Couldn’t reach the Hardcover catalog. Try again shortly.");
    }
    const current = signedIn(request, { bind: true });
    if (current instanceof Response) return current;
    if (current.reader.managed || !canRequestBooks(isAdmin(current), current.reader.managed)) {
      return problem(403, "Discover is unavailable for this reader.", "feature_off");
    }
    signed = current;
  }
  if (!title || author === null) return problem(400, "Enter a title and a short note.");
  const requestedTitle = title.toLowerCase();
  const requestedAuthor = author.toLowerCase();
  const db = database();
  const issued = transaction(db, () => {
    const open = db.prepare("SELECT title, author, catalog_book_id AS id FROM book_requests WHERE reader_id = ? AND status IN ('pending', 'approved')")
      .all(signed.user.id) as { title: string; author: string; id: number | null }[];
    if (open.some((entry) => (hardcoverId !== null && entry.id === hardcoverId) ||
        (entry.title.toLowerCase() === requestedTitle && entry.author.toLowerCase() === requestedAuthor))) return "duplicate";
    if (open.length >= 5) return "full";
    const now = nowIso();
    db.prepare(`INSERT INTO book_requests (id, reader_id, title, author, note, status, created_at, updated_at, catalog_book_id)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`).run(randomUUID(), signed.user.id, title, author, note, now, now, hardcoverId);
    return "created";
  });
  if (issued === "duplicate") return problem(409, "You already asked for this book.");
  if (issued === "full") return problem(429, "You can have up to five open requests.");
  return view(signed);
}

function approvedOriginal(signed: SignedIn, bookId: string, editionId: string): Original | undefined {
  const original = database().prepare(`${editionColumns} AND b.id = ? AND e.id = ?`).get(bookId, editionId) as Original | undefined;
  if (original && canSee(signed.reader.sources, original.sourceId)) return original;
}

const delivering = new Set<string>();

async function deliver(request: Request, signed: SignedIn, item: Entry, body: Record<string, unknown>) {
  if (item.status !== "approved") return problem(409, "Approve this request before delivering a book.");
  if (typeof body.bookId !== "string" || typeof body.editionId !== "string") return problem(400, "Choose an uploaded edition.");
  const { bookId, editionId } = body;
  const original = approvedOriginal(signed, bookId, editionId);
  if (!original) return problem(404, "The selected edition is unavailable. Choose a current uploaded copy.");
  if (delivering.has(item.id)) return problem(409, "Delivery is already in progress.");
  const db = database();
  const shared = item.destination === "shared";
  if (shared && !item.canShare) return problem(409, "This reader cannot access the Shared library. Change the destination to their own library.");
  const initialPolicy = managedReader(db, item.readerId);
  if (initialPolicy && !original.reviewed) return problem(409, "Rate this edition in Ratings and review before delivering it.");
  if (initialPolicy && !permitsEdition(db, item.readerId, original.sha256)) {
    return problem(409, "This edition is outside the reader’s content limits. You can allow it for this reader in Ratings and review.");
  }
  const source = shared ? SHARED_UPLOADS_ID : DELIVERY_SOURCE_PREFIX + item.id + "_" + original.editionId;
  const authorized = () => {
    if (request.signal.aborted) return false;
    const current = signedIn(request, { bind: true });
    const recipient = getUser(db, item.readerId);
    if (current instanceof Response || !isAdmin(current) || !recipient || recipient.role !== "reader" || recipient.disabledAt) return false;
    const policy = managedReader(db, recipient.id);
    if (shared && (policy || !canSee(visibleSources(db, recipient), source))) return false;
    return Boolean(canRequestBooks(false, policy) && (!policy || policy.library && permitsEdition(db, item.readerId, original.sha256))
      && approvedOriginal(current, bookId, editionId)?.sha256 === original.sha256
      && db.prepare("SELECT 1 FROM book_requests WHERE id = ? AND status = 'approved' AND destination = ?").get(item.id, item.destination));
  };
  if (!authorized()) return problem(409, "This reader’s Library and book requests must be on to deliver a book.");
  // Run with the catalog write. A changed request must roll back a new Shared book as well.
  const onRecorded = (deliveredBookId: string) => {
    if (!authorized()) throw new UploadProblem(409, "The request or edition changed before delivery.");
    if (shared && !db.prepare(`SELECT 1 FROM books b JOIN series s ON s.id = b.series_id JOIN editions e ON e.id = b.edition_id
      WHERE b.id = ? AND s.source_id = ? AND e.sha256 = ? AND b.withdrawn_at IS NULL`).get(deliveredBookId, source, original.sha256)) {
      throw new UploadProblem(409, "The Shared library already has a different edition. Choose that copy or deliver this edition privately.");
    }
    const result = db.prepare(`UPDATE book_requests SET status = 'available', delivery_source_id = ?, delivered_book_id = ?, updated_at = ?, decided_by = ?
      WHERE id = ? AND status = 'approved' AND destination = ?`).run(shared ? null : source, deliveredBookId, nowIso(), signed.user.id,
      item.id, item.destination);
    if (!result.changes) throw new UploadProblem(409, "The request changed before delivery.");
  };
  delivering.add(item.id);
  try {
    if (!shared) {
      db.prepare(`INSERT OR IGNORE INTO sources (id, kind, label, created_at, owner_user_id)
        VALUES (?, 'upload', 'Delivered books', ?, ?)`).run(source, nowIso(), item.readerId);
    }
    if (shared && original.sourceId === source) transaction(db, () => onRecorded(original.bookId));
    else await copyReviewedUpload(signed.user.id, source, original, authorized, onRecorded);
    return view(signed);
  } catch (error) {
    if (error instanceof UploadProblem) return problem(error.status, error.message);
    return problem(409, "The original could not be delivered. Check the uploaded copy and try again.");
  } finally {
    delivering.delete(item.id);
  }
}

const decisions: Readonly<Record<string, { from: RequestStatus[]; to: RequestStatus }>> = {
  approve: { from: ["pending"], to: "approved" },
  destination: { from: ["approved"], to: "approved" },
  decline: { from: ["pending", "approved"], to: "declined" },
  revoke: { from: ["available"], to: "revoked" },
  withdraw: { from: ["pending", "approved"], to: "withdrawn" },
};

export async function POST(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to change a request.", "origin");
  const body = await readJson(request, 4096).catch(() => null) as Record<string, unknown> | null;
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!body || typeof body.action !== "string") return problem(400, "Choose a request action.");
  if (body.action === "create") return create(request, signed, body);
  const admin = isAdmin(signed);
  if (!admin && (body.action !== "withdraw" || !canRequestBooks(admin, signed.reader.managed))) {
    return problem(403, "This action is unavailable.", "feature_off");
  }
  if (typeof body.id !== "string") return problem(400, "Choose a request.");
  const db = database();
  const item = db.prepare(`${requestColumns} WHERE r.id = ? AND (? OR r.reader_id = ?)`)
    .get(body.id, Number(admin), signed.user.id) as Entry | undefined;
  if (!item) return problem(404, "Request unavailable.");
  if (body.action === "deliver") return deliver(request, signed, item, body);
  const decision = Object.hasOwn(decisions, body.action) ? decisions[body.action] : undefined;
  if (!decision || (admin && body.action === "withdraw")) return problem(400, "Choose a request action.");
  if (!decision.from.includes(item.status)) return problem(409, "This request has already changed.");
  if (body.action === "revoke" && item.destination === "shared") {
    return problem(409, "Use Edit library to withdraw a book from the Shared library.");
  }
  let destination = item.destination;
  if (body.action === "approve" || body.action === "destination") {
    const selected = body.action === "approve" && body.destination === undefined ? "private" : body.destination;
    if (!isBookDestination(selected)) return problem(400, "Choose a destination.");
    if (selected === "shared" && !item.canShare) {
      return problem(409, "This reader cannot access the Shared library. Choose their own library.");
    }
    destination = selected;
  }
  const note = admin && body.action !== "destination" ? text(body.note ?? "", 500) : item.decisionNote;
  if (note === null) return problem(400, "Keep the reply under 500 characters.");
  db.prepare(`UPDATE book_requests SET status = ?, destination = ?, decision_note = ?, updated_at = ?, decided_by = ?
    WHERE id = ? AND status = ?`).run(decision.to, destination, note, nowIso(), admin ? signed.user.id : null, item.id, item.status);
  return view(signed);
}
