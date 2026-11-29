import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { openDatabase, type Database } from "../src/lib/db/database.ts";
import { stableId } from "../src/lib/hash.ts";
import { applyCollectionAction, collectionCatalog, listCollections, parseCollectionAction } from "../src/lib/library/collection-store.ts";
import { collectionBooks, visibleCollections, type CollectionAction } from "../src/lib/library/collections.ts";
import { registerSource } from "../src/lib/library/sync.ts";

const OWNER = { id: "owner", sources: "all" } as const;
const TIME = "2026-11-24T00:00:00.000Z";

function setup() {
  const db = openDatabase(":memory:", path.resolve(import.meta.dirname, "../db/migrations"));
  registerSource(db, { id: "bookfiles", kind: "bookfiles", label: "Book files" });
  return db;
}

function insertBook(db: Database, title: string, author: string) {
  const id = stableId("b", title);
  const series = stableId("s", title);
  db.prepare(`INSERT INTO series (id, source_id, external_id, title, source_order, created_at, updated_at, standalone)
    VALUES (?, 'bookfiles', ?, ?, 0, ?, ?, 1)`).run(series, series, title, TIME, TIME);
  db.prepare(`INSERT INTO books (id, series_id, external_id, title, author, source_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?)`).run(id, series, id, title, author, TIME, TIME);
  return id;
}

test("local suggestions preserve order, exclude lookalikes, and remember review per book", () => {
  const db = setup();
  const volume = insertBook(db, "World of Warcraft: Dawn of the Aspects: Part III", "Knaak, Richard A.");
  const war = insertBook(db, "War Crimes", "Christie Golden");
  const sixth = insertBook(db, "Assassins (Left Behind, Book 6)", "LaHaye, Tim");
  const prequel = insertBook(db, "The Regime: Evil Advances / Before They Were Left Behind", "Tim LaHaye");
  const kids = insertBook(db, "Nicolae High", "Jerry B. Jenkins");
  insertBook(db, "The Valley of Dry Bones", "Jerry B. Jenkins");
  insertBook(db, "The Shattering", "Different Author");
  const suggestions = collectionCatalog(db, OWNER).suggestions;
  assert.deepEqual(suggestions.map(({ destination, bookId, position }) => [destination, bookId, position]), [
    ["main", sixth, 6], ["prequels", prequel, 2], ["kids", kids, null], ["warcraft", war, null], ["dawn", volume, 3],
  ]);
  const approve: CollectionAction = { action: "approve", items: suggestions.filter(({ bookId }) => bookId !== war) };
  applyCollectionAction(db, OWNER, approve);
  applyCollectionAction(db, OWNER, approve);
  applyCollectionAction(db, OWNER, { action: "dismiss", items: [{ destination: "warcraft", bookId: war }] });
  const state = collectionCatalog(db, OWNER);
  assert.equal(state.suggestions.length, 0);
  assert.deepEqual(state.collections.find((collection) => collection.name === "Dawn of the Aspects")?.members, [{ bookId: volume, position: 3 }]);
  assert.equal(state.collections.find((collection) => collection.name === "Warcraft")?.members.length, 0);
  const newer = insertBook(db, "World of Warcraft: Wolfheart", "Richard A. Knaak");
  assert.deepEqual(collectionCatalog(db, OWNER).suggestions.map(({ bookId }) => bookId), [newer]);
  assert.deepEqual(collectionCatalog(db, { id: "restricted", sources: new Set() }).suggestions, []);
  assert.equal(db.prepare("SELECT DISTINCT series_id FROM books WHERE id = ?").get(volume)?.series_id, stableId("s", "World of Warcraft: Dawn of the Aspects: Part III"));
  db.close();
});

test("manual editing is atomic, one level deep and projected through visible books", () => {
  const db = setup();
  const a = insertBook(db, "First", "Ada Quill");
  const b = insertBook(db, "Second", "Ada Quill");
  const create = (name: string, parentId: string | null, ...ids: string[]) => applyCollectionAction(db, OWNER, {
    action: "save",
    edit: { id: null, parentId, name, members: ids.map((bookId, index) => ({ bookId, include: true, position: index + 1 })) },
  }).collections.find((collection) => collection.name === name)!;
  const parent = create("Fantasy", null, a, b);
  const child = create("Favorites", parent.id, a);
  assert.throws(() => create("Too deep", child.id), /existing parent/);
  assert.throws(() => create(" FANTASY ".trim(), null), /already has/);
  assert.throws(() => create("Rolled back", null, a, stableId("b", "missing")), /no longer available/);
  assert.throws(() => applyCollectionAction(db, OWNER, { action: "delete", id: parent.id }), /Delete its subcollections/);
  assert.throws(() => parseCollectionAction({ action: "approve", items: [{ bookId: a, destination: "constructor" }] }), /valid suggestion/);
  assert.equal(listCollections(db).length, 2);
  assert.deepEqual(collectionBooks(parent, [child]).map(({ bookId }) => bookId), [a, b]);
  assert.deepEqual(visibleCollections(listCollections(db), new Set([b])).map(({ name }) => name), ["Fantasy"]);
  assert.deepEqual(visibleCollections(listCollections(db), new Set()).map(({ name }) => name), []);
  db.close();
});
