import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/lib/db/database.ts";
import { getChapter, listLibrary } from "../src/lib/library/queries.ts";
import { bookId, registerSource, syncLibrary } from "../src/lib/library/sync.ts";
import { FixtureSource } from "../src/lib/sources/fixture-source.ts";
import { sha256Hex } from "../src/lib/hash.ts";

const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");

function setup() {
  const db = openDatabase(":memory:", MIGRATIONS);
  registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
  return db;
}

test("fixture library loads into the database in started order", async () => {
  const db = setup();
  const source = new FixtureSource();
  const report = await syncLibrary(db, "fixture", source);
  assert.deepEqual(report.errors, []);
  assert.equal(report.series, 3);
  assert.equal(report.books, 5);
  assert.equal(report.chaptersFetched, 12 + 7 + 30 + 5 + 3);

  const library = listLibrary(db);
  assert.deepEqual(
    library.map((series) => series.title),
    ["The Lantern Road", "Salt and Cinder", "The Glass Orchard"],
  );
  assert.deepEqual(
    library[0].books.map((book) => book.title),
    ["The Lantern Road", "The Lantern Road: Second Telling"],
  );
  // The archived run is hidden unless asked for.
  assert.equal(library[2].books.length, 1);
  assert.equal(listLibrary(db, { includeArchived: true })[2].books.length, 2);
  assert.equal(library[1].books[0].chapters, 30);
});

test("stored chapters match their source hash", async () => {
  const db = setup();
  await syncLibrary(db, "fixture", new FixtureSource());
  const id = bookId("fixture", "fixture-salt-and-cinder", "run-original");
  const chapter = getChapter(db, id, 7);
  assert.ok(chapter);
  assert.equal(sha256Hex(chapter.text), chapter.sha256);
  assert.match(chapter.text, /^# Chapter 7: /);
});

test("a second sync with no changes fetches nothing", async () => {
  const db = setup();
  await syncLibrary(db, "fixture", new FixtureSource());
  const source = new FixtureSource();
  const report = await syncLibrary(db, "fixture", source);
  assert.equal(report.booksChecked, 0);
  assert.equal(source.reads, 0);
});

test("a revised chapter and a new chapter are the only ones fetched", async () => {
  const db = setup();
  await syncLibrary(db, "fixture", new FixtureSource({ stage: 1 }));
  const id = bookId("fixture", "fixture-salt-and-cinder", "run-original");
  const before = getChapter(db, id, 3);

  const source = new FixtureSource({ stage: 2 });
  const report = await syncLibrary(db, "fixture", source);
  assert.deepEqual(report.errors, []);
  assert.equal(report.booksChecked, 2);
  assert.equal(source.reads, 2);

  const after = getChapter(db, id, 3);
  assert.ok(before && after);
  assert.notEqual(after.versionId, before.versionId);
  assert.match(after.text, /\(Revised\.\)/);
  const second = bookId("fixture", "fixture-lantern-road", "run-second-telling");
  assert.ok(getChapter(db, second, 8));
});

test("ids stay stable across syncs, so places and bookmarks keep pointing at the book", async () => {
  const db = setup();
  await syncLibrary(db, "fixture", new FixtureSource());
  const first = listLibrary(db).flatMap((series) => series.books.map((book) => book.id));
  await syncLibrary(db, "fixture", new FixtureSource({ stage: 2 }));
  const second = listLibrary(db).flatMap((series) => series.books.map((book) => book.id));
  assert.deepEqual(second, first);
});

test("migrations are recorded and not re-applied", () => {
  const db = setup();
  const rows = db.prepare("SELECT name FROM schema_migrations").all() as Array<{ name: string }>;
  assert.deepEqual(rows.map((row) => row.name), ["0001_initial.sql", "0002_book_files.sql", "0003_retry_failed_books.sql", "0004_accounts.sql", "0005_library_management.sql", "0006_edition_covers.sql", "0007_collections.sql", "0008_discover_saved.sql", "0009_local_accounts.sql", "0010_book_destinations.sql", "0011_managed_uploads.sql", "0012_book_downloads.sql", "0013_managed_linked_books.sql", "0014_managed_readers.sql", "0015_content_ratings.sql", "0016_managed_book_withdrawal.sql", "0017_discover_book_requests.sql", "0018_request_destinations.sql", "0019_my_reads.sql", "0020_audiobook_positions.sql", "0021_audiobook_downloads.sql", "0022_my_reads_planning.sql"]);
});
