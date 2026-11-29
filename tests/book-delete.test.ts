import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  deletableBooks,
  deleteBookFile,
  DeleteRefused,
  listDeleted,
  purgeDeleted,
  restoreBookFile,
  TRASH,
  writableFolders,
} from "../src/lib/books/delete-file.ts";
import { importFile } from "../src/lib/books/import-file.ts";
import { scanBooks } from "../src/lib/books/scan.ts";
import { openDatabase, type Database } from "../src/lib/db/database.ts";
import { applyOperations, listPositions } from "../src/lib/library/positions.ts";
import { libraryManifest } from "../src/lib/library/queries.ts";
import { registerSource } from "../src/lib/library/sync.ts";
import { filler, makeEpub } from "./fixtures/epub-builder.ts";

const OWNER_READER = { id: "owner", sources: "all" } as const;
const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");
const WRITABLE = ["_Usenet"];

function setup() {
  const db = openDatabase(":memory:", MIGRATIONS);
  registerSource(db, { id: "bookfiles", kind: "bookfiles", label: "Book files" });
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-delete-"));
  const importer = async (request: Parameters<typeof importFile>[0]) => importFile(request);
  const scan = () => scanBooks(db, "bookfiles", { dir, settleMs: 0, missingDays: 30, importer });
  return { db, dir, scan };
}

function book(title: string, author: string, marker: string): Buffer {
  return makeEpub({
    title,
    authors: [author],
    identifiers: [],
    chapters: [1, 2].map((n) => ({ file: `c${n}.xhtml`, title: `Chapter ${n}`, body: `<h1>Chapter ${n}</h1>${filler(`${marker}${n}w`, 4)}` })),
  });
}

function put(dir: string, rel: string, data: Buffer | string) {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), data);
  const time = new Date(Date.now() - 3_600_000);
  utimesSync(path.join(dir, rel), time, time);
}

const listed = (db: Database) => libraryManifest(db).flatMap((series) => series.books);
const idOf = (db: Database, title: string) => {
  const found = listed(db).find((item) => item.title === title);
  assert.ok(found, `${title} is in the library`);
  return found.id;
};

function place(bookId: string) {
  return {
    operationId: "op_place1",
    kind: "position",
    anchor: {
      book: bookId, chapter: 2, chapterSha256: "a".repeat(64), paragraph: 1, offset: 0, quote: "x",
      fraction: 0.5, device: "device_phone", deviceLabel: "iPhone", updatedAt: "2026-11-13T10:00:00.000Z", mode: "scroll",
    },
  };
}

test("writable folders are plain relative folder names", () => {
  assert.deepEqual(writableFolders(" _Usenet/ , ,../etc, /abs/, .hidden, a/./b"), ["_Usenet", "abs"]);
  assert.deepEqual(writableFolders(undefined), []);
});

test("deleting a downloaded book moves its whole download folder aside, and it can be put back", async () => {
  const { db, dir, scan } = setup();
  put(dir, "_Usenet/The.Lantern.Ada.Quill.EPUB/The Lantern.epub", book("The Lantern", "Ada Quill", "l"));
  put(dir, "_Usenet/The.Lantern.Ada.Quill.EPUB/info.nfo", "release notes");
  put(dir, "Bindery/Other/Other - B.epub", book("Other", "B", "o"));
  await scan();
  const lantern = idOf(db, "The Lantern");
  applyOperations(db, [place(lantern)], OWNER_READER);

  assert.deepEqual([...deletableBooks(db, "bookfiles", WRITABLE)], [lantern]);
  const deleted = await deleteBookFile(db, "bookfiles", lantern, { dir, writable: WRITABLE, by: "u_admin" });
  assert.equal(deleted.title, "The Lantern");
  assert.equal(Date.parse(deleted.purgeAt) - Date.parse(deleted.deletedAt), 30 * 86_400_000);
  // The whole download folder (with its notes file) left the books folder.
  assert.ok(!existsSync(path.join(dir, "_Usenet/The.Lantern.Ada.Quill.EPUB")));
  assert.ok(existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}/The.Lantern.Ada.Quill.EPUB/info.nfo`)));
  assert.deepEqual(listed(db).map((item) => item.title), ["Other"]);
  assert.equal(listDeleted(db, "bookfiles").length, 1);

  // A scan neither brings it back nor finds the hidden folder.
  const report = await scan();
  assert.equal(report.held, 0);
  assert.deepEqual(listed(db).map((item) => item.title), ["Other"]);

  // Put back: the same book, with the reader's place.
  const restored = await restoreBookFile(db, "bookfiles", deleted.id, { dir });
  assert.equal(restored.bookId, lantern);
  assert.ok(existsSync(path.join(dir, "_Usenet/The.Lantern.Ada.Quill.EPUB/The Lantern.epub")));
  assert.ok(!existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}`)));
  assert.equal(idOf(db, "The Lantern"), lantern);
  assert.equal(listPositions(db, OWNER_READER)[0].book, lantern);
  await scan();
  assert.equal(idOf(db, "The Lantern"), lantern);
  assert.equal(listDeleted(db, "bookfiles").length, 0);
  await assert.rejects(restoreBookFile(db, "bookfiles", deleted.id, { dir }), (error: unknown) => (error as DeleteRefused).code === "unknown_deletion");
});

test("a folder that also holds another book is left in place; only the book's file moves", async () => {
  const { db, dir, scan } = setup();
  put(dir, "_Usenet/Mixed/First - A.epub", book("First", "A", "f"));
  put(dir, "_Usenet/Mixed/Second - B.epub", book("Second", "B", "s"));
  await scan();
  const deleted = await deleteBookFile(db, "bookfiles", idOf(db, "First"), { dir, writable: WRITABLE, by: "u_admin" });
  assert.deepEqual(readdirSync(path.join(dir, "_Usenet/Mixed")), ["Second - B.epub"]);
  assert.ok(existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}/Mixed/First - A.epub`)));
  assert.deepEqual(listed(db).map((item) => item.title), ["Second"]);
});

test("a download folder holding anything else (an archive, an audiobook) stays; only the book's file moves", async () => {
  const { db, dir, scan } = setup();
  put(dir, "_Usenet/Bundle/Bundle - C.epub", book("Bundle", "C", "b"));
  put(dir, "_Usenet/Bundle/Bundle.nfo", "notes");
  put(dir, "_Usenet/Bundle/Bundle - C.m4b", "an audiobook FireLight does not read");
  await scan();
  const deleted = await deleteBookFile(db, "bookfiles", idOf(db, "Bundle"), { dir, writable: WRITABLE, by: "u_admin" });
  assert.deepEqual(readdirSync(path.join(dir, "_Usenet/Bundle")).sort(), ["Bundle - C.m4b", "Bundle.nfo"]);
  assert.ok(existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}/Bundle/Bundle - C.epub`)));
});

test("a book whose file is outside the writable folders cannot be deleted, and nothing moves", async () => {
  const { db, dir, scan } = setup();
  put(dir, "Bindery/Kept/Kept - K.epub", book("Kept", "K", "k"));
  await scan();
  const kept = idOf(db, "Kept");
  assert.equal(deletableBooks(db, "bookfiles", WRITABLE).size, 0);
  await assert.rejects(
    deleteBookFile(db, "bookfiles", kept, { dir, writable: WRITABLE, by: "u_admin" }),
    (error: unknown) => error instanceof DeleteRefused && error.code === "not_writable",
  );
  assert.ok(existsSync(path.join(dir, "Bindery/Kept/Kept - K.epub")));
  assert.deepEqual(listed(db).map((item) => item.title), ["Kept"]);
});

test("putting back is refused when something new took the book's place", async () => {
  const { db, dir, scan } = setup();
  put(dir, "_Usenet/Job/Lost - L.epub", book("Lost", "L", "x"));
  await scan();
  const deleted = await deleteBookFile(db, "bookfiles", idOf(db, "Lost"), { dir, writable: WRITABLE, by: "u_admin" });
  put(dir, "_Usenet/Job/new.txt", "a new download with the same folder name");
  await assert.rejects(restoreBookFile(db, "bookfiles", deleted.id, { dir }), (error: unknown) => (error as DeleteRefused).code === "in_the_way");
  assert.ok(existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}/Job/Lost - L.epub`)));
});

test("after 30 days the deleted files are gone for good", async () => {
  const { db, dir, scan } = setup();
  put(dir, "_Usenet/Old/Old - O.epub", book("Old", "O", "q"));
  await scan();
  const start = Date.parse("2026-11-01T00:00:00Z");
  const deleted = await deleteBookFile(db, "bookfiles", idOf(db, "Old"), { dir, writable: WRITABLE, by: "u_admin", now: () => start });
  const later = { dir, writable: WRITABLE, now: () => start + 30 * 86_400_000 };
  assert.equal(await purgeDeleted(db, "bookfiles", { ...later, now: () => start + 29 * 86_400_000 }), 0);
  assert.ok(existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}`)));
  // A folder no longer writable, or not there (unmounted), is not purged and stays recorded.
  assert.equal(await purgeDeleted(db, "bookfiles", { ...later, writable: [] }), 0);
  assert.equal(await purgeDeleted(db, "bookfiles", { ...later, dir: path.join(dir, "elsewhere") }), 0);
  assert.equal(listDeleted(db, "bookfiles").length, 1);
  assert.equal(await purgeDeleted(db, "bookfiles", later), 1);
  assert.ok(!existsSync(path.join(dir, `_Usenet/${TRASH}/${deleted.id}`)));
  assert.equal(listDeleted(db, "bookfiles").length, 0);
});
