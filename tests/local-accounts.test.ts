import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { addLocalUser, localLogin, localSessionUser, needsLocalSetup, newLocalSession, passwordHash, resetLocalPassword } from "../src/lib/auth/local.ts";
import { grantSource, visibleSources } from "../src/lib/accounts/users.ts";
import { openDatabase } from "../src/lib/db/database.ts";

test("local setup cannot repeat and resetting a password revokes sessions", async () => {
  const db = openDatabase(":memory:", path.join(process.cwd(), "db", "migrations"));
  try {
    const original = "the original test password";
    const replacement = "the new test password";
    const hash = await passwordHash(original);
    assert.equal(needsLocalSetup(db), true);
    const admin = addLocalUser(db, "first-admin", hash, "admin", true);
    assert.ok(admin);
    assert.equal(needsLocalSetup(db), false);
    assert.equal(addLocalUser(db, "second-admin", hash, "admin", true), null);
    assert.equal((await localLogin(db, "first-admin", original))?.id, admin.id);
    const token = newLocalSession(db, admin);
    assert.equal(localSessionUser(db, token)?.id, admin.id);
    assert.equal(resetLocalPassword(db, admin.id, await passwordHash(replacement)), true);
    assert.equal(localSessionUser(db, token), null);
    assert.equal(await localLogin(db, "first-admin", original), null);
    assert.equal((await localLogin(db, "first-admin", replacement))?.id, admin.id);
  } finally {
    db.close();
  }
});

test("private sources stay with their reader even when another reader is an admin", () => {
  const db = openDatabase(":memory:", path.join(process.cwd(), "db", "migrations"));
  try {
    const admin = addLocalUser(db, "first-admin", "fixture", "admin", true);
    const reader = addLocalUser(db, "reader-one", "fixture", "reader");
    assert.ok(admin && reader);
    const insert = db.prepare("INSERT INTO sources (id, kind, label, created_at, owner_user_id) VALUES (?, 'upload', ?, ?, ?)");
    insert.run("private-reader", "Private library", new Date().toISOString(), reader.id);
    insert.run("shared-library", "Shared library", new Date().toISOString(), null);
    assert.deepEqual(visibleSources(db, admin), new Set(["shared-library"]));
    assert.deepEqual(visibleSources(db, reader), new Set(["private-reader"]));
    assert.throws(() => grantSource(db, admin.id, "private-reader"), /no source/);
    grantSource(db, reader.id, "shared-library");
    assert.deepEqual(visibleSources(db, reader), new Set(["private-reader", "shared-library"]));
  } finally {
    db.close();
  }
});
