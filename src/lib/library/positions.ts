// Reading places and bookmarks synced from devices. Each upload carries an
// operation id and is applied once (receipts), so a phone retrying after a
// dropped connection never applies a stale change twice. Each device's place
// is last-write-wins; each bookmark is last-write-wins by its own id, and a
// delete is a tombstone so it reaches every device.

import { canSeeBook, type Reader } from "../accounts/users.ts";
import { nowIso, transaction, type Database } from "../db/database.ts";
import { sha256Hex } from "../hash.ts";
import type { Anchor } from "../reader/anchor.ts";
import { BOOKMARK_ID, type Bookmark } from "../reader/marks.ts";

export type PositionOperation = {
  operationId: string;
  kind: "position";
  anchor: Anchor;
};

export type BookmarkOperation = {
  operationId: string;
  kind: "bookmark";
  bookmark: Bookmark;
};

/** A reader's "Remove from my library" (removedAt set) or "bring back" (null) for one book. */
export type ShelfEntry = {
  book: string;
  removedAt: string | null;
  device: string;
  updatedAt: string;
};

export type ShelfOperation = {
  operationId: string;
  kind: "shelf";
  shelf: ShelfEntry;
};

export type Operation = PositionOperation | BookmarkOperation | ShelfOperation;

export type OperationResult = {
  operationId: string;
  status: "applied" | "unchanged" | "duplicate" | "rejected";
  reason?: string;
};

export type StoredPosition = Anchor;

const ID = /^[A-Za-z0-9_-]{6,80}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function validateAnchor(value: unknown): Anchor | null {
  const a = value as Record<string, unknown> | undefined;
  if (!a || typeof a !== "object") return null;
  const ok =
    typeof a.book === "string" && ID.test(a.book) &&
    Number.isInteger(a.chapter) && (a.chapter as number) >= 1 &&
    typeof a.chapterSha256 === "string" && /^[0-9a-f]{64}$/.test(a.chapterSha256) &&
    Number.isInteger(a.paragraph) && (a.paragraph as number) >= 0 &&
    Number.isInteger(a.offset) && (a.offset as number) >= 0 &&
    typeof a.quote === "string" && a.quote.length <= 200 &&
    typeof a.fraction === "number" && a.fraction >= 0 && a.fraction <= 1 &&
    typeof a.device === "string" && ID.test(a.device) &&
    typeof a.deviceLabel === "string" && a.deviceLabel.length >= 1 && a.deviceLabel.length <= 40 &&
    typeof a.updatedAt === "string" && ISO.test(a.updatedAt) &&
    (a.mode === "scroll" || a.mode === "pages") &&
    (a.rev === undefined || (typeof a.rev === "string" && /^[0-9a-f]{20}$/.test(a.rev))) &&
    (a.bookFraction === undefined || (typeof a.bookFraction === "number" && a.bookFraction >= 0 && a.bookFraction <= 1));
  if (!ok) return null;
  // The optional fields are added only when present, so an older device's
  // anchor (and its receipt fingerprint) is exactly what it was.
  const extra: Pick<Anchor, "rev" | "bookFraction"> = {};
  if (a.rev !== undefined) extra.rev = a.rev as string;
  if (a.bookFraction !== undefined) extra.bookFraction = a.bookFraction as number;
  return {
    book: a.book as string,
    chapter: a.chapter as number,
    chapterSha256: a.chapterSha256 as string,
    paragraph: a.paragraph as number,
    offset: a.offset as number,
    quote: a.quote as string,
    fraction: a.fraction as number,
    device: a.device as string,
    deviceLabel: a.deviceLabel as string,
    updatedAt: a.updatedAt as string,
    mode: a.mode as Anchor["mode"],
    ...extra,
  };
}

const isoOrNull = (value: unknown) => value === null || (typeof value === "string" && ISO.test(value));

function validateBookmark(value: unknown): Bookmark | null {
  const b = value as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") return null;
  const anchor = validateAnchor(b.anchor);
  const ok =
    anchor !== null &&
    typeof b.id === "string" && BOOKMARK_ID.test(b.id) &&
    b.book === anchor.book &&
    typeof b.quote === "string" && b.quote.length <= 300 &&
    (b.label === null || (typeof b.label === "string" && b.label.length <= 120)) &&
    typeof b.device === "string" && ID.test(b.device) &&
    typeof b.deviceLabel === "string" && b.deviceLabel.length >= 1 && b.deviceLabel.length <= 40 &&
    typeof b.createdAt === "string" && ISO.test(b.createdAt) &&
    typeof b.updatedAt === "string" && ISO.test(b.updatedAt) &&
    isoOrNull(b.deletedAt);
  if (!ok || !anchor) return null;
  return {
    id: b.id as string,
    book: anchor.book,
    anchor,
    quote: b.quote as string,
    label: (b.label as string | null) ?? null,
    device: b.device as string,
    deviceLabel: b.deviceLabel as string,
    createdAt: b.createdAt as string,
    updatedAt: b.updatedAt as string,
    deletedAt: (b.deletedAt as string | null) ?? null,
  };
}

function validateShelf(value: unknown): ShelfEntry | null {
  const e = value as Record<string, unknown> | undefined;
  if (!e || typeof e !== "object") return null;
  const ok =
    typeof e.book === "string" && ID.test(e.book) &&
    isoOrNull(e.removedAt) &&
    typeof e.device === "string" && ID.test(e.device) &&
    typeof e.updatedAt === "string" && ISO.test(e.updatedAt);
  if (!ok) return null;
  return { book: e.book as string, removedAt: (e.removedAt as string | null) ?? null, device: e.device as string, updatedAt: e.updatedAt as string };
}

export function validateOperation(value: unknown): Operation | string {
  if (!value || typeof value !== "object") return "not_an_object";
  const op = value as Record<string, unknown>;
  if (typeof op.operationId !== "string" || !ID.test(op.operationId)) return "bad_operation_id";
  if (op.kind === "position") {
    if (!op.anchor || typeof op.anchor !== "object") return "missing_anchor";
    const anchor = validateAnchor(op.anchor);
    return anchor ? { operationId: op.operationId, kind: "position", anchor } : "bad_anchor";
  }
  if (op.kind === "bookmark") {
    const bookmark = validateBookmark(op.bookmark);
    return bookmark ? { operationId: op.operationId, kind: "bookmark", bookmark } : "bad_bookmark";
  }
  if (op.kind === "shelf") {
    const shelf = validateShelf(op.shelf);
    return shelf ? { operationId: op.operationId, kind: "shelf", shelf } : "bad_shelf";
  }
  return "unknown_kind";
}

/** Writes one operation; the caller holds the transaction. */
function applyOne(db: Database, op: Operation, reader: Reader): { status: OperationResult["status"]; reason?: string } {
  const owner = reader.id;
  // A book this reader may not see is answered exactly like a book that does not exist.
  const book = op.kind === "position" ? op.anchor.book : op.kind === "bookmark" ? op.bookmark.book : op.shelf.book;
  const source = bookSource(db, book);
  if (!source || !canSeeBook(reader, book, source)) return { status: "rejected", reason: "unknown_book" };
  if (op.kind === "position") {
    const { anchor } = op;
    const current = db.prepare(
      "SELECT updated_at FROM positions WHERE owner_id = ? AND book_id = ? AND device_id = ?",
    ).get(owner, anchor.book, anchor.device) as { updated_at: string } | undefined;
    if (current && current.updated_at >= anchor.updatedAt) return { status: "unchanged" };
    db.prepare(
      `INSERT INTO positions (owner_id, book_id, device_id, device_label, anchor_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (owner_id, book_id, device_id) DO UPDATE SET device_label = excluded.device_label,
         anchor_json = excluded.anchor_json, updated_at = excluded.updated_at`,
    ).run(owner, anchor.book, anchor.device, anchor.deviceLabel, JSON.stringify(anchor), anchor.updatedAt);
    return { status: "applied" };
  }
  if (op.kind === "shelf") {
    const entry = op.shelf;
    const current = db.prepare("SELECT updated_at FROM shelf WHERE owner_id = ? AND book_id = ?").get(owner, entry.book) as
      | { updated_at: string }
      | undefined;
    if (current && current.updated_at >= entry.updatedAt) return { status: "unchanged" };
    db.prepare(
      `INSERT INTO shelf (owner_id, book_id, removed_at, device_id, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (owner_id, book_id) DO UPDATE SET removed_at = excluded.removed_at, device_id = excluded.device_id,
         updated_at = excluded.updated_at`,
    ).run(owner, entry.book, entry.removedAt, entry.device, entry.updatedAt);
    return { status: "applied" };
  }
  const mark = op.bookmark;
  const current = db.prepare("SELECT owner_id, updated_at FROM bookmarks WHERE id = ?").get(mark.id) as
    | { owner_id: string; updated_at: string }
    | undefined;
  if (current && current.owner_id !== owner) return { status: "rejected", reason: "not_yours" };
  if (current && current.updated_at >= mark.updatedAt) return { status: "unchanged" };
  db.prepare(
    `INSERT INTO bookmarks (id, owner_id, kind, book_id, anchor_json, label, quote, device_id, device_label, created_at, updated_at, deleted_at)
     VALUES (?, ?, 'bookmark', ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET anchor_json = excluded.anchor_json, label = excluded.label, quote = excluded.quote,
       updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
  ).run(
    mark.id, owner, mark.book, JSON.stringify(mark.anchor), mark.label, mark.quote,
    mark.device, mark.deviceLabel, mark.createdAt, mark.updatedAt, mark.deletedAt,
  );
  return { status: "applied" };
}

export function applyOperations(db: Database, operations: unknown[], reader: Reader, now = Date.now()): OperationResult[] {
  const owner = reader.id;
  return operations.map((raw) => {
    const op = validateOperation(raw);
    const operationId =
      raw && typeof raw === "object" && typeof (raw as { operationId?: unknown }).operationId === "string"
        ? ((raw as { operationId: string }).operationId)
        : "";
    if (typeof op === "string") return { operationId, status: "rejected", reason: op };
    // A clock far in the future would pin this device's change forever.
    const changedAt = op.kind === "position" ? op.anchor.updatedAt : op.kind === "bookmark" ? op.bookmark.updatedAt : op.shelf.updatedAt;
    if (Date.parse(changedAt) > now + 5 * 60_000) {
      return { operationId, status: "rejected", reason: "clock_ahead" };
    }
    const fingerprint = sha256Hex(JSON.stringify(op.kind === "position" ? op.anchor : op.kind === "bookmark" ? op.bookmark : op.shelf));
    return transaction(db, (): OperationResult => {
      const receipt = db.prepare("SELECT fingerprint FROM receipts WHERE owner_id = ? AND operation_id = ?").get(owner, operationId) as
        | { fingerprint: string }
        | undefined;
      if (receipt) {
        return receipt.fingerprint === fingerprint
          ? { operationId, status: "duplicate" }
          : { operationId, status: "rejected", reason: "operation_id_reused" };
      }
      const { status, reason } = applyOne(db, op, reader);
      db.prepare(
        "INSERT INTO receipts (owner_id, operation_id, fingerprint, result_json, applied_at) VALUES (?, ?, ?, ?, ?)",
      ).run(owner, operationId, fingerprint, JSON.stringify({ status, reason }), nowIso());
      return reason ? { operationId, status, reason } : { operationId, status };
    });
  });
}

function bookSource(db: Database, bookId: string): string | null {
  const row = db.prepare("SELECT s.source_id FROM books b JOIN series s ON s.id = b.series_id WHERE b.id = ?").get(bookId) as
    | { source_id: string }
    | undefined;
  return row?.source_id ?? null;
}

const SOURCE_OF_BOOK = "(SELECT s.source_id FROM books b JOIN series s ON s.id = b.series_id WHERE b.id = book_id AND b.withdrawn_at IS NULL)";

/** Every device's latest place, newest first, for books the reader may still see. */
export function listPositions(db: Database, reader: Reader): StoredPosition[] {
  const rows = db.prepare(
    `SELECT book_id, anchor_json, ${SOURCE_OF_BOOK} AS source_id FROM positions WHERE owner_id = ? ORDER BY updated_at DESC`,
  ).all(reader.id) as Array<{ book_id: string; anchor_json: string; source_id: string | null }>;
  return rows
    .filter((row) => row.source_id !== null && canSeeBook(reader, row.book_id, row.source_id))
    .map((row) => JSON.parse(row.anchor_json) as StoredPosition);
}

/**
 * Every bookmark, deletes included (as tombstones), for devices to merge.
 * Bookmarks in books the reader may no longer see (a source grant was
 * removed) are left out: their quotes are text from those books.
 */
export function listBookmarks(db: Database, reader: Reader): Bookmark[] {
  const rows = db.prepare(
    `SELECT id, book_id, anchor_json, label, quote, device_id, device_label, created_at, updated_at, deleted_at, ${SOURCE_OF_BOOK} AS source_id
     FROM bookmarks WHERE owner_id = ? AND kind = 'bookmark' ORDER BY updated_at`,
  ).all(reader.id) as Array<Record<string, string | null>>;
  return rows.filter((row) => row.source_id !== null && canSeeBook(reader, row.book_id as string, row.source_id as string)).map((row) => ({
    id: row.id as string,
    book: row.book_id as string,
    anchor: JSON.parse(row.anchor_json as string) as Anchor,
    quote: row.quote ?? "",
    label: row.label,
    device: row.device_id as string,
    deviceLabel: row.device_label as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    deletedAt: row.deleted_at,
  }));
}

/** The reader's removals and bring-backs, for books they may still see. */
export function listShelf(db: Database, reader: Reader): ShelfEntry[] {
  const rows = db.prepare(
    `SELECT book_id, removed_at, device_id, updated_at, ${SOURCE_OF_BOOK} AS source_id FROM shelf WHERE owner_id = ? ORDER BY updated_at`,
  ).all(reader.id) as Array<{ book_id: string; removed_at: string | null; device_id: string; updated_at: string; source_id: string | null }>;
  return rows
    .filter((row) => row.source_id !== null && canSeeBook(reader, row.book_id, row.source_id))
    .map((row) => ({ book: row.book_id, removedAt: row.removed_at, device: row.device_id, updatedAt: row.updated_at }));
}

/** Receipts only need to outlive device retries; keep 90 days. */
export function pruneReceipts(db: Database, now = Date.now()): void {
  db.prepare("DELETE FROM receipts WHERE applied_at < ?").run(new Date(now - 90 * 86_400_000).toISOString());
}
