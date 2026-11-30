import { canSee, type Reader } from "../accounts/users.ts";
import { SHARED_UPLOADS_ID, uploadSourceId } from "../books/destination.ts";
import { nowIso, type Database } from "../db/database.ts";

type ManagedBook = { id: string; title: string; author: string | null; source_id: string; withdrawn_at: string | null };
export type WithdrawnBook = Pick<ManagedBook, "id" | "title" | "author">;

const SELECT_MANAGED = `
  SELECT b.id, b.title, b.author, src.id AS source_id, b.withdrawn_at
  FROM books b JOIN series s ON s.id = b.series_id JOIN sources src ON src.id = s.source_id
  WHERE (src.kind = 'upload' AND (src.id = '${SHARED_UPLOADS_ID}' OR src.id = 'uploads_' || src.owner_user_id)
    OR src.kind = 'bookfiles' AND src.linked_migrated_at IS NOT NULL)
    AND b.missing_since IS NULL AND b.file_missing_since IS NULL AND s.missing_since IS NULL
`;

function mayManage(book: ManagedBook, reader: Reader, admin: boolean): boolean {
  return canSee(reader.sources, book.source_id) &&
    (book.source_id === uploadSourceId(reader.id, "private") ||
      (admin && (book.source_id === SHARED_UPLOADS_ID || book.source_id === "bookfiles")));
}

export function managedBookAccess(db: Database, reader: Reader, admin: boolean) {
  const rows = db.prepare(SELECT_MANAGED + " ORDER BY b.title COLLATE NOCASE, b.id").all() as ManagedBook[];
  const withdrawable = new Set<string>();
  const withdrawn: string[] = [];
  const restorable: WithdrawnBook[] = [];
  for (const book of rows) {
    if (book.withdrawn_at && canSee(reader.sources, book.source_id)) withdrawn.push(book.id);
    if (!mayManage(book, reader, admin)) continue;
    if (book.withdrawn_at) restorable.push({ id: book.id, title: book.title, author: book.author });
    else withdrawable.add(book.id);
  }
  return { withdrawable, withdrawn, restorable };
}

export function setBookWithdrawal(db: Database, bookId: string, reader: Reader, admin: boolean, withdraw: boolean): boolean {
  const row = db.prepare(SELECT_MANAGED + " AND b.id = ?").get(bookId) as ManagedBook | undefined;
  if (!row || !mayManage(row, reader, admin)) return false;
  if (Boolean(row.withdrawn_at) !== withdraw) {
    db.prepare("UPDATE books SET withdrawn_at = ? WHERE id = ?").run(withdraw ? nowIso() : null, bookId);
  }
  return true;
}
