import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { DELIVERY_SOURCE_PREFIX, FAMILY_SOURCE, managedDefaults } from "../src/lib/accounts/reader-profile.ts";
import { canSee, grantSource, managedReader, readerOf, saveManagedReader, setRole } from "../src/lib/accounts/users.ts";
import { addLocalUser } from "../src/lib/auth/local.ts";
import { SHARED_UPLOADS_ID } from "../src/lib/books/destination.ts";
import { nowIso, openDatabase } from "../src/lib/db/database.ts";

const migrations = path.join(import.meta.dirname, "../db/migrations");

test("managed readers get the Family shelf and individual deliveries, without inheriting other grants", () => {
  const db = openDatabase(":memory:", migrations);
  try {
    const addSource = db.prepare("INSERT INTO sources (id, kind, label, created_at, owner_user_id) VALUES (?, 'upload', 'Sample', ?, ?)");
    addSource.run(SHARED_UPLOADS_ID, nowIso(), null);
    const adult = addLocalUser(db, "adult", "fixture-only", "admin")!;
    const teen = addLocalUser(db, "teen", "fixture-only", "reader", false, "teen")!;
    const second = addLocalUser(db, "second", "fixture-only", "reader", false, "child")!;
    const regular = addLocalUser(db, "regular", "fixture-only", "reader")!;
    const has = (person: typeof teen, source: string) => canSee(readerOf(db, person).sources, source);
    const originalPrivate = "uploads_" + teen.id;
    const delivery = DELIVERY_SOURCE_PREFIX + "edition-approved";
    addSource.run(originalPrivate, nowIso(), teen.id);
    addSource.run(delivery, nowIso(), teen.id);
    assert.deepEqual(readerOf(db, teen).sources, new Set([FAMILY_SOURCE]));
    assert.equal(db.prepare("SELECT 1 FROM source_grants WHERE user_id = ? AND source_id = ?").get(teen.id, SHARED_UPLOADS_ID), undefined);
    assert.equal(has(regular, SHARED_UPLOADS_ID), true);
    assert.throws(() => setRole(db, teen.id, "admin"), /managed profile/);

    grantSource(db, teen.id, SHARED_UPLOADS_ID);
    assert.equal(has(teen, SHARED_UPLOADS_ID), false);
    assert.equal(has(teen, originalPrivate), false);
    assert.equal(has(teen, delivery), false);
    db.prepare(`INSERT INTO book_requests (id, reader_id, title, status, created_at, updated_at, delivery_source_id)
      VALUES ('req-1', ?, 'A reviewed book', 'available', ?, ?, ?)`).run(teen.id, nowIso(), nowIso(), delivery);
    assert.equal(has(teen, delivery), true);
    assert.equal(has(second, delivery), false);
    assert.equal(has(adult, delivery), false);

    saveManagedReader(db, teen.id, { ...managedDefaults("teen"), library: false });
    assert.equal(managedReader(db, teen.id)!.requests, true);
    assert.deepEqual(readerOf(db, teen).sources, new Set());
    saveManagedReader(db, teen.id, managedDefaults("teen"));
    assert.equal(has(teen, delivery), true);
    db.prepare("UPDATE book_requests SET status = 'revoked' WHERE id = 'req-1'").run();
    assert.equal(has(teen, delivery), false);
  } finally {
    db.close();
  }
});
