import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/lib/db/database.ts";
import { applyOperations, listBookmarks, listPositions, listShelf } from "../src/lib/library/positions.ts";
import { libraryManifest } from "../src/lib/library/queries.ts";
import { bookId, registerSource, syncLibrary } from "../src/lib/library/sync.ts";
import { FixtureSource } from "../src/lib/sources/fixture-source.ts";

/** The single reader these tests act as, seeing every source. */
const OWNER_READER = { id: "owner", sources: "all" } as const;

const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");
const NOW = Date.parse("2026-11-14T00:00:00Z");
const BOOK = bookId("fixture", "fixture-salt-and-cinder", "run-original");

async function setup() {
  const db = openDatabase(":memory:", MIGRATIONS);
  registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
  await syncLibrary(db, "fixture", new FixtureSource());
  return db;
}

function op(id: string, updatedAt: string, paragraph = 4, device = "device_phone") {
  return {
    operationId: id,
    kind: "position",
    anchor: {
      book: BOOK, chapter: 3, chapterSha256: "a".repeat(64), paragraph, offset: 0, quote: "Mara watched",
      fraction: 0.2, device, deviceLabel: "iPhone", updatedAt, mode: "scroll",
    },
  };
}

test("a position is applied once, and a retry is recognised as a duplicate", async () => {
  const db = await setup();
  const first = applyOperations(db, [op("op_000001", "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW);
  assert.deepEqual(first, [{ operationId: "op_000001", status: "applied" }]);
  const retry = applyOperations(db, [op("op_000001", "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW);
  assert.deepEqual(retry, [{ operationId: "op_000001", status: "duplicate" }]);
  assert.equal(listPositions(db, OWNER_READER).length, 1);
});

test("an older place from the same device does not overwrite a newer one", async () => {
  const db = await setup();
  applyOperations(db, [op("op_000002", "2026-11-13T11:00:00.000Z", 9)], OWNER_READER, NOW);
  const late = applyOperations(db, [op("op_000003", "2026-11-13T10:00:00.000Z", 2)], OWNER_READER, NOW);
  assert.equal(late[0].status, "unchanged");
  assert.equal(listPositions(db, OWNER_READER)[0].paragraph, 9);
});

test("each device keeps its own place, newest first", async () => {
  const db = await setup();
  applyOperations(db, [
    op("op_000004", "2026-11-13T10:00:00.000Z", 1, "device_phone"),
    op("op_000005", "2026-11-13T12:00:00.000Z", 7, "device_ipad"),
  ], OWNER_READER, NOW);
  const positions = listPositions(db, OWNER_READER);
  assert.deepEqual(positions.map((p) => [p.device, p.paragraph]), [["device_ipad", 7], ["device_phone", 1]]);
});

test("bad, reused or future-dated operations are refused", async () => {
  const db = await setup();
  applyOperations(db, [op("op_000006", "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW);
  const results = applyOperations(
    db,
    [
      op("op_000006", "2026-11-13T10:05:00.000Z"),
      { operationId: "op_000007", kind: "position", anchor: { book: BOOK } },
      { ...op("op_000008", "2026-11-13T10:00:00.000Z"), anchor: { ...op("x", "2026-11-13T10:00:00.000Z").anchor, book: "b_missing00" } },
      op("op_000009", "2099-01-01T00:00:00.000Z"),
      "nonsense",
    ],
    OWNER_READER,
    NOW,
  );
  assert.deepEqual(results.map((r) => r.reason), ["operation_id_reused", "bad_anchor", "unknown_book", "clock_ahead", "not_an_object"]);
});

test("the manifest lists chapters with hashes but no text", async () => {
  const db = await setup();
  const manifest = libraryManifest(db);
  assert.equal(manifest.length, 3);
  const chapter = manifest[1].books[0].chapters[0];
  assert.deepEqual(Object.keys(chapter).sort(), ["number", "sha256", "title", "versionId", "words"]);
  assert.equal(manifest[2].books.length, 2); // archived books are included, flagged
  assert.equal(manifest[2].books[1].archived, true);
});

function mark(operationId: string, id: string, updatedAt: string, deletedAt: string | null = null, device = "device_phone") {
  const anchor = op("x", updatedAt, 4, device).anchor;
  return {
    operationId,
    kind: "bookmark",
    bookmark: {
      id, book: BOOK, anchor, quote: "Mara watched the harbour", label: null, device, deviceLabel: "iPhone",
      createdAt: "2026-11-13T09:00:00.000Z", updatedAt, deletedAt,
    },
  };
}

const MARK = `bm_${"1".repeat(32)}`;

test("bookmarks: added once, deleted as a tombstone, and an older change never wins", async () => {
  const db = await setup();
  assert.equal(applyOperations(db, [mark("op_100001", MARK, "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW)[0].status, "applied");
  assert.equal(applyOperations(db, [mark("op_100001", MARK, "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW)[0].status, "duplicate");
  assert.equal(listBookmarks(db, OWNER_READER).length, 1);
  assert.equal(listBookmarks(db, OWNER_READER)[0].quote, "Mara watched the harbour");
  // Deleted on the iPad later; an earlier edit arriving afterwards does not undo it.
  applyOperations(db, [mark("op_100002", MARK, "2026-11-13T12:00:00.000Z", "2026-11-13T12:00:00.000Z", "device_ipad")], OWNER_READER, NOW);
  const late = applyOperations(db, [mark("op_100003", MARK, "2026-11-13T11:00:00.000Z")], OWNER_READER, NOW);
  assert.equal(late[0].status, "unchanged");
  const [stored] = listBookmarks(db, OWNER_READER);
  assert.equal(stored.deletedAt, "2026-11-13T12:00:00.000Z");
  assert.equal(stored.device, "device_phone"); // the device that made it
  assert.equal(stored.anchor.paragraph, 4);
});

test("bad bookmarks are refused", async () => {
  const db = await setup();
  const good = mark("op_100010", MARK, "2026-11-13T10:00:00.000Z");
  const results = applyOperations(
    db,
    [
      { ...good, operationId: "op_100011", bookmark: { ...good.bookmark, id: "bm_short" } },
      { ...good, operationId: "op_100012", bookmark: { ...good.bookmark, book: "b_other00000" } },
      { ...good, operationId: "op_100013", bookmark: { ...good.bookmark, quote: "x".repeat(301) } },
      { ...good, operationId: "op_100014", bookmark: { ...good.bookmark, deletedAt: "yesterday" } },
      { ...good, operationId: "op_100015", kind: "highlight" },
    ],
    OWNER_READER,
    NOW,
  );
  assert.deepEqual(results.map((r) => r.reason), ["bad_bookmark", "bad_bookmark", "bad_bookmark", "bad_bookmark", "unknown_kind"]);
  assert.equal(listBookmarks(db, OWNER_READER).length, 0);
});

function shelfOp(id: string, removedAt: string | null, updatedAt: string, book = BOOK) {
  return { operationId: id, kind: "shelf", shelf: { book, removedAt, device: "device_phone", updatedAt } };
}

test("removing a book from the library and bringing it back syncs, last change winning", async () => {
  const db = await setup();
  const removed = applyOperations(db, [shelfOp("op_shelf01", "2026-11-13T10:00:00.000Z", "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW);
  assert.equal(removed[0].status, "applied");
  assert.deepEqual(listShelf(db, OWNER_READER), [
    { book: BOOK, removedAt: "2026-11-13T10:00:00.000Z", device: "device_phone", updatedAt: "2026-11-13T10:00:00.000Z" },
  ]);
  // An older change from another device does not undo a newer one.
  const stale = applyOperations(db, [shelfOp("op_shelf02", null, "2026-11-13T09:00:00.000Z")], OWNER_READER, NOW);
  assert.equal(stale[0].status, "unchanged");
  const back = applyOperations(db, [shelfOp("op_shelf03", null, "2026-11-13T11:00:00.000Z")], OWNER_READER, NOW);
  assert.equal(back[0].status, "applied");
  assert.equal(listShelf(db, OWNER_READER)[0].removedAt, null);
  // The library itself is the same for everyone: nothing was taken out of it.
  assert.ok(libraryManifest(db).some((series) => series.books.some((book) => book.id === BOOK)));
});

test("a reader's removals are their own, and only for books they may see", async () => {
  const db = await setup();
  applyOperations(db, [shelfOp("op_shelf04", "2026-11-13T10:00:00.000Z", "2026-11-13T10:00:00.000Z")], OWNER_READER, NOW);
  assert.deepEqual(listShelf(db, { id: "u_other", sources: "all" }), []);
  const unseen = { id: "u_other", sources: new Set<string>() };
  const refused = applyOperations(db, [shelfOp("op_shelf05", "2026-11-13T10:00:00.000Z", "2026-11-13T10:00:00.000Z")], unseen, NOW);
  assert.deepEqual(refused, [{ operationId: "op_shelf05", status: "rejected", reason: "unknown_book" }]);
  const bad = applyOperations(db, [{ operationId: "op_shelf06", kind: "shelf", shelf: { book: BOOK, removedAt: "yesterday", device: "device_phone", updatedAt: "2026-11-13T10:00:00.000Z" } }], OWNER_READER, NOW);
  assert.equal(bad[0].reason, "bad_shelf");
});
