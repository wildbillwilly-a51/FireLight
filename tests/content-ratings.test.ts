import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { labelMask, permitsEdition, ratingAge } from "../src/lib/accounts/content-ratings.ts";
import { DELIVERY_SOURCE_PREFIX, FAMILY_SOURCE, managedDefaults } from "../src/lib/accounts/reader-profile.ts";
import { canSeeBook, readerOf, revokeSource, saveManagedReader } from "../src/lib/accounts/users.ts";
import { addLocalUser } from "../src/lib/auth/local.ts";
import { nowIso, openDatabase, type Database } from "../src/lib/db/database.ts";
import { libraryManifest } from "../src/lib/library/queries.ts";

const migrations = path.join(import.meta.dirname, "../db/migrations");
const now = nowIso();

function book(db: Database, source: string, id: string, sha: string) {
  db.prepare("INSERT INTO series (id, source_id, external_id, title, source_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)")
    .run("s_" + id, source, id, id, now, now);
  db.prepare("INSERT INTO books (id, series_id, external_id, title, source_order, edition_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)")
    .run(id, "s_" + id, id, id, "e_" + id, now, now);
  db.prepare(`INSERT INTO editions (id, book_id, source_id, sha256, format, metadata_json, importer_version, chapter_count, imported_at)
    VALUES (?, ?, ?, ?, 'txt', '{}', 1, 1, ?)`).run("e_" + id, id, source, sha, now);
}

test("managed ratings follow exact file bytes and never grant source access", () => {
  const db = openDatabase(":memory:", migrations);
  try {
    const teen = addLocalUser(db, "teen", "fixture-only", "reader", false, "teen")!;
    const sibling = addLocalUser(db, "sibling", "fixture-only", "reader", false, "teen")!;
    const delivery = DELIVERY_SOURCE_PREFIX + "only-teen";
    db.prepare("INSERT INTO sources (id, kind, label, created_at, owner_user_id) VALUES (?, 'upload', 'Delivery', ?, ?)")
      .run(delivery, now, teen.id);
    book(db, FAMILY_SOURCE, "younger", "one");
    book(db, FAMILY_SOURCE, "restricted", "two");
    book(db, FAMILY_SOURCE, "unreviewed", "three");
    book(db, delivery, "delivered", "two");
    db.prepare(`INSERT INTO book_requests (id, reader_id, title, status, created_at, updated_at, delivery_source_id, delivered_book_id)
      VALUES ('req', ?, 'Restricted', 'available', ?, ?, ?, 'delivered')`).run(teen.id, now, now, delivery);
    db.exec("INSERT INTO content_ratings (sha256, minimum_age, labels) VALUES ('one', 14, 0), ('two', 16, 2)");
    const visible = (person: typeof teen, id: string, source = FAMILY_SOURCE) => canSeeBook(readerOf(db, person), id, source);
    assert.equal(visible(teen, "younger"), true);
    assert.equal(visible(teen, "restricted"), false);
    assert.equal(visible(teen, "unreviewed"), false);
    assert.equal(visible(teen, "delivered", delivery), false);
    const managed = readerOf(db, teen);
    assert.deepEqual(libraryManifest(db, { sources: managed.sources, bookIds: managed.ratedBooks }).flatMap((series) => series.books.map((entry) => entry.id)), ["younger"]);
    db.prepare("UPDATE managed_readers SET max_age = 17, blocked_content = 2 WHERE user_id = ?").run(teen.id);
    assert.equal(permitsEdition(db, teen.id, "two"), false);
    db.prepare("INSERT INTO content_exceptions (reader_id, sha256) VALUES (?, 'two')").run(teen.id);
    assert.equal(visible(teen, "restricted"), true);
    assert.equal(visible(sibling, "restricted"), false);
    assert.equal(visible(teen, "delivered", delivery), true);
    assert.equal(visible(sibling, "delivered", delivery), false);
    saveManagedReader(db, teen.id, { ...managedDefaults("teen"), library: false });
    assert.equal(visible(teen, "delivered", delivery), false);
    assert.equal(readerOf(db, teen).ratedBooks?.has("younger"), true); // catalogue rule
    assert.equal((db.prepare("SELECT max_age FROM managed_readers WHERE user_id = ?").get(teen.id) as { max_age: number }).max_age, 17);
    saveManagedReader(db, teen.id, managedDefaults("child"));
    const profile = db.prepare("SELECT max_age, blocked_content FROM managed_readers WHERE user_id = ?").get(teen.id) as
      { max_age: number; blocked_content: number };
    assert.equal(profile.max_age, 10);
    assert.equal(profile.blocked_content, 2);
    assert.equal(visible(teen, "younger"), false);
    assert.equal(visible(teen, "restricted"), true);
    revokeSource(db, teen.id, FAMILY_SOURCE);
    assert.equal(visible(teen, "restricted"), false);
    assert.equal(visible(teen, "delivered", delivery), true);
    db.exec("DELETE FROM content_ratings WHERE sha256 = 'two'");
    assert.equal(visible(teen, "delivered", delivery), false);
    assert.equal(db.prepare("SELECT 1 FROM content_exceptions").get(), undefined);
  } finally {
    db.close();
  }
});

test("rating limits and persisted label numbers remain stable", () => {
  assert.deepEqual(["violence", "language", "sexual", "substances", "frightening"].map((label) => labelMask([label])), [1, 2, 4, 8, 16]);
  assert.equal(labelMask(["constructor"]), null);
  assert.equal(labelMask([]), 0);
  assert.equal(ratingAge(0), true);
  assert.equal(ratingAge(18), true);
  for (const age of [-1, 19, 14.5, "14", null]) assert.equal(ratingAge(age), false);
});
