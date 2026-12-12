import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { migrate, openDatabase } from "../src/lib/db/database.ts";
import { applyOperations, listBookmarks, listPositions } from "../src/lib/library/positions.ts";
import { bookId, registerSource, syncLibrary } from "../src/lib/library/sync.ts";
import { FixtureSource } from "../src/lib/sources/fixture-source.ts";

/** The single reader these tests act as, seeing every source. */
const OWNER_READER = { id: "owner", sources: "all" } as const;

const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");

/** A folder with only the phase 1-4 migration, so a populated database can be upgraded. */
function onlyFirst(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-migrations-"));
  copyFileSync(path.join(MIGRATIONS, "0001_initial.sql"), path.join(dir, "0001_initial.sql"));
  for (const [name, sql] of Object.entries(extra)) writeFileSync(path.join(dir, name), sql);
  return dir;
}

async function populated(file: string) {
  const db = openDatabase(file, onlyFirst());
  registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
  await syncLibrary(db, "fixture", new FixtureSource());
  const book = bookId("fixture", "fixture-lantern-road", "run-original");
  const anchor = {
    book, chapter: 2, chapterSha256: "a".repeat(64), paragraph: 3, offset: 4, quote: "a quote of some length here", fraction: 0.3,
    device: "dev_aaaaaaaa", deviceLabel: "Phone", updatedAt: "2026-11-13T10:00:00.000Z", mode: "pages" as const,
  };
  const now = Date.parse("2026-11-13T10:00:00Z");
  applyOperations(db, [
    { operationId: "op_place0001", kind: "position", anchor },
    {
      operationId: "op_mark00001", kind: "bookmark",
      bookmark: { id: `bm_${"1".repeat(32)}`, book, anchor, quote: "q", label: null, device: "dev_aaaaaaaa", deviceLabel: "Phone", createdAt: anchor.updatedAt, updatedAt: anchor.updatedAt, deletedAt: null },
    },
  ], OWNER_READER, now);
  return { db, book, anchor, now };
}

test("edition scoping keeps an imported book, file and cover linked during upgrade", async () => {
  const previous = onlyFirst();
  for (const migration of readdirSync(MIGRATIONS).filter((name) => /^000[2-9]_/.test(name))) {
    copyFileSync(path.join(MIGRATIONS, migration), path.join(previous, migration));
  }
  const db = openDatabase(":memory:", previous);
  try {
    registerSource(db, { id: "bookfiles", kind: "bookfiles", label: "Books" });
    await syncLibrary(db, "bookfiles", new FixtureSource());
    const book = db.prepare("SELECT id FROM books ORDER BY id LIMIT 1").get() as { id: string };
    const edition = "e_previous";
    const stamp = "2026-11-28T00:00:00Z";
    db.prepare(`
      INSERT INTO editions (id, book_id, sha256, format, metadata_json, importer_version, chapter_count, imported_at)
      VALUES (?, ?, 'imported-hash', 'epub', '{}', 3, 1, ?)
    `).run(edition, book.id, stamp);
    db.prepare("UPDATE books SET edition_id = ? WHERE id = ?").run(edition, book.id);
    db.prepare(`
      INSERT INTO book_files (source_id, path, format, size, mtime_ms, state, edition_id, first_seen_at, last_seen_at)
      VALUES ('bookfiles', 'existing.epub', 'epub', 100, 1, 'imported', ?, ?, ?)
    `).run(edition, stamp, stamp);
    db.prepare("INSERT INTO edition_covers (edition_id, sha256, jpeg) VALUES (?, 'cover-hash', X'12')").run(edition);

    assert.deepEqual(migrate(db, MIGRATIONS), ["0010_book_destinations.sql", "0011_managed_uploads.sql", "0012_book_downloads.sql", "0013_managed_linked_books.sql", "0014_managed_readers.sql", "0015_content_ratings.sql", "0016_managed_book_withdrawal.sql", "0017_discover_book_requests.sql", "0018_request_destinations.sql", "0019_my_reads.sql", "0020_audiobook_positions.sql", "0021_audiobook_downloads.sql", "0022_my_reads_planning.sql"]);
    const kept = db.prepare(`
      SELECT e.id, e.source_id, f.path, c.sha256 FROM editions e
      JOIN book_files f ON f.edition_id = e.id JOIN edition_covers c ON c.edition_id = e.id
      WHERE e.book_id = ?
    `).get(book.id);
    assert.equal(kept?.id, edition);
    assert.equal(kept?.source_id, "bookfiles");
    assert.equal(kept?.path, "existing.epub");
    assert.equal(kept?.sha256, "cover-hash");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("0002 upgrades a populated database without losing places, bookmarks or the library", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "firelight-db-")), "f.sqlite3");
  const { db, anchor, now } = await populated(file);
  const counts = () => ["series", "books", "chapters", "positions", "bookmarks", "receipts"].map(
    (table) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n,
  );
  const before = counts();
  assert.deepEqual(migrate(db, MIGRATIONS), ["0002_book_files.sql", "0003_retry_failed_books.sql", "0004_accounts.sql", "0005_library_management.sql", "0006_edition_covers.sql", "0007_collections.sql", "0008_discover_saved.sql", "0009_local_accounts.sql", "0010_book_destinations.sql", "0011_managed_uploads.sql", "0012_book_downloads.sql", "0013_managed_linked_books.sql", "0014_managed_readers.sql", "0015_content_ratings.sql", "0016_managed_book_withdrawal.sql", "0017_discover_book_requests.sql", "0018_request_destinations.sql", "0019_my_reads.sql", "0020_audiobook_positions.sql", "0021_audiobook_downloads.sql", "0022_my_reads_planning.sql"]);
  assert.deepEqual(counts(), before);
  assert.equal((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  // Cascades still point at the rebuilt sources table.
  assert.match((db.prepare("SELECT sql FROM sqlite_master WHERE name = 'series'").get() as { sql: string }).sql, /REFERENCES sources/);
  registerSource(db, { id: "bookfiles", kind: "bookfiles", label: "Book files" });
  assert.equal(listPositions(db, OWNER_READER).length, 1);
  assert.equal(listBookmarks(db, OWNER_READER).length, 1);
  // A retried legacy upload still matches its receipt.
  const retry = applyOperations(db, [{ operationId: "op_place0001", kind: "position", anchor }], OWNER_READER, now);
  assert.equal(retry[0].status, "duplicate");
  // Running again applies nothing.
  assert.deepEqual(migrate(db, MIGRATIONS), []);
  db.close();
});

test("a rebuild migration that would break references rolls back and leaves foreign keys on", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "firelight-db-")), "f.sqlite3");
  const { db } = await populated(file);
  const broken = onlyFirst({
    "0002_broken.sql": "-- firelight:foreign-keys-off\nCREATE TABLE s2 (id TEXT PRIMARY KEY);\nDROP TABLE sources;\nALTER TABLE s2 RENAME TO sources;\n",
  });
  assert.throws(() => migrate(db, broken), /broken references/);
  assert.equal((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  assert.ok((db.prepare("SELECT count(*) AS n FROM sources").get() as { n: number }).n >= 1);
  assert.deepEqual((db.prepare("SELECT name FROM schema_migrations").all() as Array<{ name: string }>).map((row) => row.name), ["0001_initial.sql"]);
  const failing = onlyFirst({ "0002_bad.sql": "-- firelight:foreign-keys-off\nCREATE TABLE x (id TEXT);\nTHIS IS NOT SQL;\n" });
  assert.throws(() => migrate(db, failing));
  assert.equal((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'x'").get(), undefined);
  db.close();
});

test("household and withdrawal upgrades preserve data in either release order", async (t) => {
  const household = ["0014_managed_readers.sql", "0015_content_ratings.sql"];
  const withdrawal = "0016_managed_book_withdrawal.sql";
  const all = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));
  const schemas: string[] = [];

  for (const alreadyApplied of [household, [withdrawal]]) {
    const dir = mkdtempSync(path.join(tmpdir(), "firelight-upgrade-"));
    const missing = [...household, withdrawal, "0017_discover_book_requests.sql", "0018_request_destinations.sql", "0019_my_reads.sql", "0020_audiobook_positions.sql", "0021_audiobook_downloads.sql", "0022_my_reads_planning.sql"].filter((name) => !alreadyApplied.includes(name));
    const names = all.filter((name) => !missing.includes(name));
    for (const name of names) copyFileSync(path.join(MIGRATIONS, name), path.join(dir, name));
    t.after(() => {
      for (const name of names) unlinkSync(path.join(dir, name));
      rmdirSync(dir);
    });
    const db = openDatabase(":memory:", dir);
    try {
      registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
      await syncLibrary(db, "fixture", new FixtureSource());
      const book = bookId("fixture", "fixture-lantern-road", "run-original");
      const withdrawnAt = alreadyApplied.includes(withdrawal) ? "2026-11-30T18:00:00Z" : null;
      if (withdrawnAt) db.prepare("UPDATE books SET withdrawn_at = ? WHERE id = ?").run(withdrawnAt, book);
      else db.prepare("INSERT INTO content_ratings VALUES ('reviewed-edition', 14, 1)").run();

      assert.deepEqual(migrate(db, MIGRATIONS), missing);
      assert.equal(db.prepare("SELECT withdrawn_at FROM books WHERE id = ?").get(book)?.withdrawn_at, withdrawnAt);
      assert.equal(db.prepare("SELECT minimum_age FROM content_ratings WHERE sha256 = 'reviewed-edition'").get()?.minimum_age,
        withdrawnAt ? undefined : 14);
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      assert.deepEqual(migrate(db, MIGRATIONS), []);
      schemas.push(JSON.stringify(db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all()));
    } finally {
      db.close();
    }
  }
  assert.equal(schemas[0], schemas[1]);
});


test("My Reads planning keeps each reader's existing Discover saves", () => {
  const db = new DatabaseSync(":memory:");
  const previous = mkdtempSync(path.join(tmpdir(), "firelight-my-reads-migration-"));
  try {
    for (const file of readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql") && !file.startsWith("0022_"))) {
      copyFileSync(path.join(MIGRATIONS, file), path.join(previous, file));
    }
    migrate(db, previous);
    for (const reader of ["owner", "other"]) {
      const at = "2026-12-10T00:00:00.000Z";
      db.prepare("INSERT INTO users (id, username, created_at, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?)").run(reader, reader, at, at, at);
      db.prepare("INSERT INTO discover_saved (user_id, hardcover_id, snapshot, saved_at) VALUES (?, ?, ?, ?)")
        .run(reader, 21, JSON.stringify({ title: "Named book", author: "Ada Quill" }), at);
    }
    assert.deepEqual(migrate(db, MIGRATIONS), ["0022_my_reads_planning.sql"]);
    const added = db.prepare("SELECT user_id, id, entry_json FROM my_reads_entries ORDER BY user_id").all();
    assert.deepEqual(added.map((row) => row.user_id), ["other", "owner"]);
    for (const row of added) {
      const entry = JSON.parse(String(row.entry_json));
      assert.equal(entry.id, row.id);
      assert.equal(entry.catalogId, 21);
      assert.deepEqual(entry.readings, []);
      assert.equal(entry.title, "Named book");
      assert.equal(entry.removed, false);
    }
    assert.equal(db.prepare("SELECT count(*) n FROM discover_saved").get()?.n, 2);
  } finally {
    db.close();
    rmSync(previous, { recursive: true, force: true });
  }
});
