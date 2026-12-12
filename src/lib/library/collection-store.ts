import { canSeeBook, type Reader } from "../accounts/users.ts";
import { normalizeText } from "../books/identity.ts";
import { transaction, type Database } from "../db/database.ts";
import { stableId } from "../hash.ts";
import { SEED_COLLECTIONS, suggestCollection, type SuggestionBook } from "./collection-suggestions.ts";
import {
  BOOK_ID,
  COLLECTION_ID,
  visibleCollections,
  type CollectionAction,
  type CollectionCatalog,
  type CollectionEdit,
  type NamedCollection,
} from "./collections.ts";

export class CollectionProblem extends Error {}

export function listCollections(db: Database): NamedCollection[] {
  const rows = db.prepare(`SELECT id, parent_id AS parentId, name FROM collections ORDER BY sort_order, name COLLATE NOCASE, id`).all() as
    Omit<NamedCollection, "members">[];
  const byId = new Map(rows.map((row) => [row.id, { ...row, members: [] } as NamedCollection]));
  const members = db.prepare(`
    SELECT m.collection_id AS collectionId, m.book_id AS bookId, m.position
    FROM collection_members m JOIN books b ON b.id = m.book_id
    ORDER BY m.position IS NULL, m.position, b.title COLLATE NOCASE, m.book_id
  `).all() as { collectionId: string; bookId: string; position: number | null }[];
  for (const { collectionId, bookId, position } of members) byId.get(collectionId)?.members.push({ bookId, position });
  return [...byId.values()];
}

function catalogBooks(db: Database, reader: Reader) {
  const rows = db.prepare(`
    SELECT b.id, b.title, b.author, s.source_id AS sourceId,
      CASE WHEN s.standalone = 0 THEN s.title END AS series,
      b.series_index AS seriesIndex, b.archived,
      (sh.removed_at IS NOT NULL) AS removed
    FROM books b JOIN series s ON s.id = b.series_id JOIN sources src ON src.id = s.source_id
    LEFT JOIN shelf sh ON sh.book_id = b.id AND sh.owner_id = ?
    WHERE b.missing_since IS NULL AND s.missing_since IS NULL AND b.withdrawn_at IS NULL AND src.owner_user_id IS NULL
    ORDER BY b.title COLLATE NOCASE, b.id
  `).all(reader.id) as (SuggestionBook & { sourceId: string; archived: number; removed: number })[];
  return rows.filter((book) => canSeeBook(reader, book.id, book.sourceId));
}

function reviewKey({ destination, bookId }: { destination: string; bookId: string }): string {
  return `${destination}:${bookId}`;
}

function pendingSuggestions(db: Database, books: ReturnType<typeof catalogBooks>) {
  const reviewed = new Set((db.prepare("SELECT destination, book_id AS bookId FROM collection_reviews").all() as
    { destination: string; bookId: string }[]).map(reviewKey));
  return books.flatMap((book) => {
    if (book.sourceId !== "bookfiles" || book.archived || book.removed) return [];
    const suggestion = suggestCollection(book);
    return suggestion && !reviewed.has(reviewKey(suggestion)) ? [suggestion] : [];
  }).sort((a, b) => a.path.localeCompare(b.path) || (a.position ?? Infinity) - (b.position ?? Infinity) || a.title.localeCompare(b.title));
}

export function collectionCatalog(db: Database, reader: Reader): CollectionCatalog {
  const books = catalogBooks(db, reader);
  const visible = new Set(books.map((book) => book.id));
  const all = listCollections(db);
  const collections = reader.managed ? visibleCollections(all, visible) : all.map((collection) => ({
    ...collection,
    members: collection.members.filter((member) => visible.has(member.bookId)),
  }));
  return { collections, suggestions: pendingSuggestions(db, books) };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CollectionProblem("Choose a valid collection action.");
  return value as Record<string, unknown>;
}

function idOf(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new CollectionProblem("Choose a valid collection or book.");
  return value;
}

function boundedList(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 1000) throw new CollectionProblem("Choose up to 1,000 books at a time.");
  return value;
}

export function parseCollectionAction(input: unknown): CollectionAction {
  const data = asRecord(input);
  if (data.action === "delete") return { action: "delete", id: idOf(data.id, COLLECTION_ID) };
  if (data.action === "approve" || data.action === "dismiss") {
    const items = boundedList(data.items).map((entry) => {
      const item = asRecord(entry);
      if (typeof item.destination !== "string" || !Object.hasOwn(SEED_COLLECTIONS, item.destination)) {
        throw new CollectionProblem("Choose a valid suggestion.");
      }
      return { bookId: idOf(item.bookId, BOOK_ID), destination: item.destination };
    });
    return { action: data.action, items };
  }
  if (data.action !== "save") throw new CollectionProblem("Choose a valid collection action.");
  const edit = asRecord(data.edit);
  const name = typeof edit.name === "string" ? edit.name.trim().replace(/\s+/g, " ") : "";
  if (name.length > 80 || !normalizeText(name)) throw new CollectionProblem("Enter a collection name of up to 80 characters.");
  const members = boundedList(edit.members).map((entry) => {
    const item = asRecord(entry);
    const { position, include } = item;
    if (typeof include !== "boolean" || (position !== null && (typeof position !== "number" || !Number.isFinite(position) || position < 0.001 || position > 9999))) {
      throw new CollectionProblem("Use a positive reading position up to 9,999, or leave it blank.");
    }
    return { bookId: idOf(item.bookId, BOOK_ID), include, position };
  });
  return {
    action: "save",
    edit: {
      id: edit.id === null ? null : idOf(edit.id, COLLECTION_ID),
      parentId: edit.parentId === null ? null : idOf(edit.parentId, COLLECTION_ID),
      name,
      members,
    },
  };
}

function findName(db: Database, parentId: string | null, name: string) {
  return db.prepare("SELECT id, suggestion_key FROM collections WHERE parent_id IS ? AND name_key = ?").get(parentId, normalizeText(name)) as
    { id: string; suggestion_key: string | null } | undefined;
}

function seedCollection(db: Database, key: string): string {
  const saved = db.prepare("SELECT id FROM collections WHERE suggestion_key = ?").get(key) as { id: string } | undefined;
  if (saved) return saved.id;
  const seed = SEED_COLLECTIONS[key];
  const parentId = seed.parent ? seedCollection(db, seed.parent) : null;
  const existing = findName(db, parentId, seed.name);
  if (existing) {
    if (existing.suggestion_key) throw new CollectionProblem(`Rename “${seed.name}” before applying these suggestions.`);
    db.prepare("UPDATE collections SET suggestion_key = ? WHERE id = ?").run(key, existing.id);
    return existing.id;
  }
  const id = stableId("c", "suggested-collection", key);
  db.prepare("INSERT INTO collections (id, parent_id, name, name_key, suggestion_key, sort_order) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, parentId, seed.name, normalizeText(seed.name), key, seed.order);
  return id;
}

function saveCollection(db: Database, edit: CollectionEdit, bookIds: ReadonlySet<string>) {
  const collision = findName(db, edit.parentId, edit.name);
  if (collision && collision.id !== edit.id) throw new CollectionProblem("A collection here already has that name.");
  if (edit.parentId && !db.prepare("SELECT 1 FROM collections WHERE id = ? AND parent_id IS NULL").get(edit.parentId)) {
    throw new CollectionProblem("Choose an existing parent collection.");
  }
  const id = edit.id ?? stableId("c", "named-collection", crypto.randomUUID());
  if (edit.id) {
    const saved = db.prepare("UPDATE collections SET name = ?, name_key = ? WHERE id = ? AND parent_id IS ?")
      .run(edit.name, normalizeText(edit.name), id, edit.parentId);
    if (!saved.changes) throw new CollectionProblem("This collection is no longer available.");
  } else {
    db.prepare("INSERT INTO collections (id, parent_id, name, name_key) VALUES (?, ?, ?, ?)")
      .run(id, edit.parentId, edit.name, normalizeText(edit.name));
  }
  const save = db.prepare(`INSERT INTO collection_members (collection_id, book_id, position) VALUES (?, ?, ?)
    ON CONFLICT (collection_id, book_id) DO UPDATE SET position = excluded.position`);
  const remove = db.prepare("DELETE FROM collection_members WHERE collection_id = ? AND book_id = ?");
  for (const member of edit.members) {
    if (!bookIds.has(member.bookId)) throw new CollectionProblem("One of these books is no longer available. Reopen the collection and try again.");
    if (member.include) save.run(id, member.bookId, member.position);
    else remove.run(id, member.bookId);
  }
}

export function applyCollectionAction(db: Database, reader: Reader, action: CollectionAction): CollectionCatalog {
  return transaction(db, () => {
    if (action.action === "delete") {
      if (db.prepare("SELECT 1 FROM collections WHERE parent_id = ?").get(action.id)) {
        throw new CollectionProblem("Delete its subcollections before deleting this collection.");
      }
      db.prepare("DELETE FROM collections WHERE id = ?").run(action.id);
    } else {
      const books = catalogBooks(db, reader);
      if (action.action === "save") {
        saveCollection(db, action.edit, new Set(books.map((book) => book.id)));
      } else {
        const pending = new Map(pendingSuggestions(db, books).map((item) => [reviewKey(item), item]));
        const review = db.prepare("INSERT OR IGNORE INTO collection_reviews (destination, book_id) VALUES (?, ?)");
        const add = db.prepare("INSERT OR IGNORE INTO collection_members (collection_id, book_id, position) VALUES (?, ?, ?)");
        for (const item of action.items) {
          const current = pending.get(reviewKey(item));
          if (!current || !review.run(current.destination, current.bookId).changes) continue;
          if (action.action === "approve") add.run(seedCollection(db, current.destination), current.bookId, current.position);
        }
      }
    }
    return collectionCatalog(db, reader);
  });
}
