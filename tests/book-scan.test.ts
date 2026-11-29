import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { childImporter } from "../src/lib/books/child.ts";
import { importFile } from "../src/lib/books/import-file.ts";
import { acceptMissing, fileNotices, scanBooks, type ScanOptions } from "../src/lib/books/scan.ts";
import { openDatabase, type Database } from "../src/lib/db/database.ts";
import { applyOperations, listPositions } from "../src/lib/library/positions.ts";
import { bookCover, libraryManifest } from "../src/lib/library/queries.ts";
import { registerSource } from "../src/lib/library/sync.ts";
import { filler, makeEpub, makeZip } from "./fixtures/epub-builder.ts";
import { FIXTURE_COVER } from "./fixtures/cover.ts";

/** The single reader these tests act as, seeing every source. */
const OWNER_READER = { id: "owner", sources: "all" } as const;

const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");
const WORKER = path.resolve(import.meta.dirname, "../src/lib/books/worker.ts");

type Setup = { db: Database; dir: string; scan: (extra?: Partial<ScanOptions>) => ReturnType<typeof scanBooks> };

function setup(): Setup {
  const db = openDatabase(":memory:", MIGRATIONS);
  registerSource(db, { id: "bookfiles", kind: "bookfiles", label: "Book files" });
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-books-"));
  const importer = async (request: Parameters<typeof importFile>[0]) => importFile(request);
  return { db, dir, scan: (extra = {}) => scanBooks(db, "bookfiles", { dir, settleMs: 0, missingDays: 30, importer, ...extra }) };
}

function book(title: string, author: string, marker: string, extra: Partial<Parameters<typeof makeEpub>[0]> = {}): Buffer {
  return makeEpub({
    title,
    authors: [author],
    identifiers: [],
    chapters: [1, 2].map((n) => ({ file: `c${n}.xhtml`, title: `Chapter ${n}`, body: `<h1>Chapter ${n}</h1>${filler(`${marker}${n}w`, 4)}` })),
    ...extra,
  });
}

/** Writes a book file; by default as if written a minute ago (imported on the next scan). */
function put(dir: string, rel: string, data: Buffer, ageMs = 60_000) {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), data);
  const time = new Date(Date.now() - ageMs);
  utimesSync(path.join(dir, rel), time, time);
}

const books = (db: Database) => libraryManifest(db).flatMap((series) => series.books.map((item) => ({ ...item, series: series.title })));
const fileRow = (db: Database, rel: string) =>
  db.prepare("SELECT state, error_code, error, edition_id, missing_since FROM book_files WHERE path = ?").get(rel) as
    | { state: string; error_code: string | null; error: string | null; edition_id: string | null; missing_since: string | null }
    | undefined;

test("a new file is imported once it has stayed the same since the previous scan", async () => {
  const { db, dir, scan } = setup();
  put(dir, "Ada Quill/Lantern/Lantern - Ada Quill.epub", book("The Lantern", "Ada Quill", "l"));
  const first = await scan();
  assert.equal(first.imported, 0);
  assert.equal(first.again, true);
  assert.equal(books(db).length, 0);
  const second = await scan();
  assert.equal(second.imported, 1);
  assert.equal(second.again, false);
  const [item] = books(db);
  assert.equal(item.title, "The Lantern");
  assert.match(item.id, /^b_[0-9a-f]{20}$/);
  assert.equal(item.chapters.length, 2);
  const series = libraryManifest(db)[0];
  assert.equal(series.standalone, true);
  assert.equal(series.downloadUnit, "book");
  assert.equal(item.author, "Ada Quill");
  assert.ok(item.bytes > 0);
  // An app version from before book files is never sent them.
  assert.equal(libraryManifest(db, { formats: ["prose"] }).length, 0);
});

test("a file untouched for a long time is imported on first sight", async () => {
  const { db, dir, scan } = setup();
  put(dir, "old/Old - A.epub", book("Old", "A", "o"), 3_600_000);
  assert.equal((await scan({ settleMs: 120_000 })).imported, 1);
  assert.equal(books(db).length, 1);
});

test("embedded covers are backfilled without changing book or chapter revisions", async () => {
  const { db, dir, scan } = setup();
  put(dir, "Cover.epub", book("Cover", "Ada Quill", "cover", { cover: { bytes: FIXTURE_COVER } }), 3_600_000);
  await scan();
  const [complete] = books(db);
  assert.ok(complete.coverSha256);
  assert.ok(bookCover(db, complete.id, complete.coverSha256, "all"));
  assert.equal(bookCover(db, complete.id, complete.coverSha256, new Set()), undefined);

  // Simulate an existing installation where the edition predates cover art.
  db.prepare("DELETE FROM edition_covers").run();
  assert.equal(books(db)[0].coverSha256, undefined);
  assert.equal((await scan()).imported, 0);
  assert.deepEqual(books(db)[0], complete);
});

test("a file still being written (recent, or changing between scans) waits", async () => {
  const { db, dir, scan } = setup();
  const rel = "a/Book - X.epub";
  put(dir, rel, book("Growing", "X", "g"));
  await scan({ settleMs: 0 });
  // Rewritten (copy in progress): size or time changes, so it settles again.
  writeFileSync(path.join(dir, rel), book("Growing", "X", "g2", { title: "Growing", authors: ["X"] }));
  const again = await scan({ settleMs: 120_000 });
  assert.equal(again.imported, 0);
  assert.equal(again.pending, 1);
  assert.equal(books(db).length, 0);
});

test("identical files are one book; partial downloads, hidden files and other files are ignored", async () => {
  const { db, dir, scan } = setup();
  const data = book("Twin", "Ada Quill", "t");
  put(dir, "one/Twin - Ada Quill.epub", data);
  put(dir, "two/Twin copy.epub", data);
  put(dir, "three/Twin.epub.part", data);
  put(dir, "three/.hidden.epub", data);
  put(dir, "three/cover.jpg", Buffer.from("jpg"));
  await scan();
  await scan();
  assert.equal(books(db).length, 1);
  const states = [fileRow(db, "one/Twin - Ada Quill.epub")?.state, fileRow(db, "two/Twin copy.epub")?.state].sort();
  assert.deepEqual(states, ["duplicate", "imported"]);
  assert.equal(fileRow(db, "three/Twin.epub.part"), undefined);
});

test("series metadata groups books; standalone books stay alone", async () => {
  const { db, dir, scan } = setup();
  put(dir, "s/2.epub", book("Second Tale", "Ada Quill", "b", { series: "Harbour Tales", seriesIndex: 2 }));
  put(dir, "s/1.epub", book("First Tale", "Ada Quill", "a", { series: "Harbour Tales", seriesIndex: 1 }));
  put(dir, "x/alone.epub", book("Alone", "Ben Ink", "x"));
  put(dir, "x/other.epub", book("Other", "Ben Ink", "o"));
  await scan();
  await scan();
  const manifest = libraryManifest(db);
  const harbour = manifest.find((series) => series.title === "Harbour Tales");
  assert.deepEqual(harbour?.books.map((item) => item.title), ["First Tale", "Second Tale"]);
  assert.equal(harbour?.standalone, false);
  assert.equal(manifest.filter((series) => series.standalone).length, 2);
});

test("an upgrade (old file replaced by a different one) keeps the book, its id and its places", async () => {
  const { db, dir, scan } = setup();
  put(dir, "Ada/Keeper/Keeper - Ada Quill.cbr", Buffer.from("Rar!"));
  put(dir, "Ada/Keeper/Keeper - Ada Quill.epub", book("Keeper", "Ada Quill", "old"));
  await scan();
  await scan();
  const [before] = books(db);
  assert.equal(fileRow(db, "Ada/Keeper/Keeper - Ada Quill.cbr")?.state, "unsupported");
  const anchor = {
    book: before.id, chapter: 1, chapterSha256: before.chapters[0].sha256, paragraph: 1, offset: 0, quote: "old1w1 lantern", fraction: 0.2,
    device: "dev_aaaaaaaa", deviceLabel: "Phone", updatedAt: "2026-11-13T10:00:00.000Z", mode: "pages", rev: before.revision, bookFraction: 0.1,
  };
  assert.equal(applyOperations(db, [{ operationId: "op_upgrade01", kind: "position", anchor }], OWNER_READER, Date.parse("2026-11-13T10:00:00Z"))[0].status, "applied");

  rmSync(path.join(dir, "Ada/Keeper/Keeper - Ada Quill.epub"));
  put(dir, "Ada/Keeper (2020)/Keeper - Ada Quill.epub", book("Keeper", "Ada Quill", "new"));
  await scan();
  await scan();
  const [after] = books(db);
  assert.equal(after.id, before.id);
  assert.notEqual(after.revision, before.revision);
  assert.ok(after.editionChangedAt);
  assert.match(after.chapters[0].versionId, /^e_/);
  assert.equal(listPositions(db, OWNER_READER).length, 1);
  assert.equal(listPositions(db, OWNER_READER)[0].rev, before.revision);
});

test("two different copies present at once: the book keeps the edition it has", async () => {
  const { db, dir, scan } = setup();
  put(dir, "k/a.epub", book("Keeper", "Ada Quill", "first"));
  await scan();
  await scan();
  const [before] = books(db);
  put(dir, "k/b.epub", book("Keeper", "Ada Quill", "second"));
  await scan();
  await scan();
  const [after] = books(db);
  assert.equal(books(db).length, 1);
  assert.equal(after.revision, before.revision);
  assert.equal(fileRow(db, "k/b.epub")?.state, "imported");
  // Then the first copy goes: the second takes over.
  rmSync(path.join(dir, "k/a.epub"));
  await scan();
  const [switched] = books(db);
  assert.equal(switched.id, before.id);
  assert.notEqual(switched.revision, before.revision);
});

test("a missing file keeps the book listed, then hidden after the grace; it returns with its id", async () => {
  const { db, dir, scan } = setup();
  put(dir, "m/Gone - Ada.epub", book("Gone", "Ada", "g"));
  put(dir, "m/Stay - Ada.epub", book("Stay", "Ada", "s"));
  await scan();
  await scan();
  const id = books(db).find((item) => item.title === "Gone")?.id;
  renameSync(path.join(dir, "m/Gone - Ada.epub"), path.join(tmpdir(), `gone-${process.pid}.epub`));
  await scan();
  const listed = books(db).find((item) => item.title === "Gone");
  assert.ok(listed?.fileMissingSince);
  const later = Date.now() + 31 * 86_400_000;
  await scan({ now: () => later });
  assert.equal(books(db).find((item) => item.title === "Gone"), undefined);
  // Nothing was deleted.
  assert.ok(db.prepare("SELECT 1 FROM books WHERE id = ?").get(id as string));
  renameSync(path.join(tmpdir(), `gone-${process.pid}.epub`), path.join(dir, "m/Gone - Ada.epub"));
  await scan();
  const back = books(db).find((item) => item.title === "Gone");
  assert.equal(back?.id, id);
  assert.equal(back?.fileMissingSince, null);
});

test("an unreadable or missing folder is an error, not an empty library", async () => {
  const { db, dir, scan } = setup();
  put(dir, "a/One - A.epub", book("One", "A", "o"));
  await scan();
  await scan();
  const report = await scan({ dir: path.join(dir, "not-here") });
  assert.match(report.errors.join(), /missing or cannot be read/);
  assert.equal(books(db).length, 1);
  assert.equal(books(db)[0].fileMissingSince, null);
  const status = db.prepare("SELECT last_sync_error FROM sources WHERE id = 'bookfiles'").get() as { last_sync_error: string };
  assert.match(status.last_sync_error, /books folder/);
});

test("a folder that suddenly looks empty (unmounted) holds every book until the owner confirms", async () => {
  const { db, dir, scan } = setup();
  for (const name of ["a", "b", "c"]) put(dir, `${name}/${name}.epub`, book(`Title ${name}`, "A", name));
  await scan();
  await scan();
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  const report = await scan();
  assert.equal(report.held, 3);
  assert.match(report.errors.join(), /looks unmounted/);
  assert.ok(books(db).every((item) => item.fileMissingSince === null));
  // Still held on later scans, however long.
  await scan({ now: () => Date.now() + 10 * 86_400_000 });
  assert.ok(books(db).every((item) => item.fileMissingSince === null));
  assert.equal(acceptMissing(db, "bookfiles"), 3);
  assert.ok(books(db).every((item) => item.fileMissingSince !== null));
});

test("many files vanishing at once is held; a few is normal", async () => {
  const { db, dir, scan } = setup();
  for (let index = 0; index < 8; index += 1) put(dir, `f/${index}.epub`, book(`Book ${index}`, "A", `m${index}`));
  await scan();
  await scan();
  rmSync(path.join(dir, "f/0.epub"));
  assert.equal((await scan()).missing, 1);
  for (let index = 1; index < 6; index += 1) rmSync(path.join(dir, `f/${index}.epub`));
  const report = await scan();
  assert.equal(report.held, 5);
  assert.equal(books(db).filter((item) => item.fileMissingSince).length, 1);
});

test("an incomplete walk (a limit hit) never marks files missing", async () => {
  const { db, dir, scan } = setup();
  put(dir, "deep/er/One.epub", book("One", "A", "o"));
  await scan();
  await scan();
  const report = await scan({ maxDepth: 1 });
  assert.match(report.errors.join(), /nested too deeply/);
  assert.equal(books(db)[0].fileMissingSince, null);
});

test("conflicting identity never merges two books", async () => {
  const { db, dir, scan } = setup();
  put(dir, "a/Alpha.epub", book("Alpha", "Ada", "a", { identifiers: [{ value: "9780306406157" }] }));
  await scan();
  await scan();
  // Same ISBN, different title and author: a template or wrong identifier.
  put(dir, "b/Beta.epub", book("Beta", "Ben", "b", { identifiers: [{ value: "978-0-306-40615-7" }] }));
  await scan();
  await scan();
  assert.deepEqual(books(db).map((item) => item.title).sort(), ["Alpha", "Beta"]);
  assert.match(fileRow(db, "b/Beta.epub")?.error ?? "", /separate book/);
  // That ISBN now points at two books, so even a file agreeing with Alpha stays apart.
  put(dir, "c/Alpha2.epub", book("Alpha: A Novel", "Ada", "c", { identifiers: [{ value: "0306406152" }] }));
  await scan();
  await scan();
  assert.equal(books(db).length, 3);
  // Without identifiers, the same title and author is an edition of the same book.
  put(dir, "d/Gamma.epub", book("Gamma", "Cy", "g1"));
  put(dir, "e/Gamma.epub", book("Gamma", "Cy", "g2"));
  await scan();
  await scan();
  assert.equal(books(db).filter((item) => item.title === "Gamma").length, 1);
});

test("a hostile or broken file fails with a reason and is not retried; others still import", async () => {
  const { db, dir, scan } = setup();
  put(dir, "bad/Bomb.epub", makeEpub({ title: "Bomb", chapters: [{ file: "z.xhtml", title: "Z", body: "x" }], override: { "OEBPS/z.xhtml": `<p>${"a".repeat(6 * 1024 * 1024)}</p>` } }));
  put(dir, "bad/Junk.epub", Buffer.from("this is not a zip"));
  put(dir, "bad/Drm.epub", makeZip([{ name: "META-INF/container.xml", data: "x", encrypted: true }]));
  put(dir, "good/Good.epub", book("Good", "A", "g"));
  await scan();
  const report = await scan();
  assert.equal(report.imported, 1);
  assert.equal(report.failed, 3);
  assert.equal(fileRow(db, "bad/Bomb.epub")?.error_code, "zip_bomb");
  assert.equal(fileRow(db, "bad/Junk.epub")?.error_code, "bad_zip");
  assert.equal(fileRow(db, "bad/Drm.epub")?.error_code, "drm");
  assert.equal(report.errors.length, 0);
  const third = await scan();
  assert.equal(third.imported, 0);
  assert.equal(books(db).length, 1);
  // The owner is told which files are not in the library, and why.
  const notices = fileNotices(db, "bookfiles");
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^3 books could not be read: Bomb\.epub, Drm\.epub, Junk\.epub\.$/);
});

test("a file an older importer refused is tried again by a newer one", async () => {
  const { db, dir, scan } = setup();
  put(dir, "a/One - A.epub", book("One", "A", "o"));
  await scan();
  await scan();
  // As if version 1 had refused it (e.g. over the old size limit).
  db.prepare("UPDATE book_files SET state = 'failed', error_code = 'too_large', failed_importer = 1").run();
  db.prepare("DELETE FROM chapters").run();
  const again = await scan();
  assert.equal(fileRow(db, "a/One - A.epub")?.state, "imported");
  assert.equal(again.failed, 0);
});

test("unsupported formats are listed for the owner, never silently dropped", async () => {
  const { db, dir, scan } = setup();
  put(dir, "k/Comic - A.cbr", Buffer.from("Rar!"));
  put(dir, "k/Other - A.docx", Buffer.from("x"));
  await scan();
  const [notice] = fileNotices(db, "bookfiles");
  assert.match(notice, /^2 files are in a format FireLight can’t read yet \((CBR, DOCX|DOCX, CBR)\): Comic - A\.cbr, Other - A\.docx\.$/);
});

test("a file too large to be a book is refused before it is read", async () => {
  const { db, dir, scan } = setup();
  put(dir, "big/Huge - A.txt", Buffer.from("x"));
  truncateSync(path.join(dir, "big/Huge - A.txt"), 21 * 1024 * 1024);
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(path.join(dir, "big/Huge - A.txt"), old, old);
  await scan();
  const row = fileRow(db, "big/Huge - A.txt");
  assert.deepEqual([row?.state, row?.error_code], ["failed", "too_large"]);
});

test("plain-text books import with names from the file", async () => {
  const { db, dir, scan } = setup();
  put(dir, "Ada Quill/Notes/Notes - Ada Quill.txt", Buffer.from("Chapter 1\n\nHello there.\n\nChapter 2\n\nGoodbye."));
  await scan();
  await scan();
  const [item] = books(db);
  assert.equal(item.title, "Notes");
  assert.equal(item.author, "Ada Quill");
  assert.equal(item.chapters.length, 2);
});

test("the importer child: a real import, a crash, a hang and too much output", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-child-"));
  const file = path.join(dir, "One.epub");
  writeFileSync(file, book("One", "A", "o"));
  const { statSync, realpathSync } = await import("node:fs");
  const stat = statSync(file, { bigint: true });
  const request = {
    path: file, root: realpathSync.native(dir), format: "epub" as const, size: Number(stat.size), mtimeMs: Number(stat.mtimeMs), dev: String(stat.dev), ino: String(stat.ino),
  };
  const ok = await childImporter(WORKER)(request);
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.book.chapters.length, 2);
  const changed = await childImporter(WORKER)({ ...request, size: request.size + 1 });
  assert.equal(!changed.ok && changed.code, "changed");

  const scripts = mkdtempSync(path.join(tmpdir(), "firelight-scripts-"));
  writeFileSync(path.join(scripts, "crash.mjs"), "process.exit(3);");
  writeFileSync(path.join(scripts, "hang.mjs"), "setInterval(() => {}, 1000);");
  writeFileSync(path.join(scripts, "flood.mjs"), "process.stdout.write('x'.repeat(4096));");
  const crash = await childImporter(path.join(scripts, "crash.mjs"))(request);
  assert.deepEqual(!crash.ok && [crash.code, crash.transient], ["crashed", true]);
  const hang = await childImporter(path.join(scripts, "hang.mjs"), { timeoutMs: 500, heapMb: 64, maxOutputBytes: 1024 })(request);
  assert.deepEqual(!hang.ok && [hang.code, hang.transient], ["timeout", true]);
  const flood = await childImporter(path.join(scripts, "flood.mjs"), { timeoutMs: 5000, heapMb: 64, maxOutputBytes: 1024 })(request);
  assert.deepEqual(!flood.ok && [flood.code, flood.transient], ["too_large", false]);
});

test("repair: a book wrongly merged by the old title keys becomes its own book again; places stay put", async () => {
  const { db, dir, scan } = setup();
  put(dir, "k/Kingdom.epub", book("Diablo: The Kingdom of Shadow", "Richard A. Knaak", "ks"), 3_600_000);
  put(dir, "k/Birthright.epub", book("Diablo: The Sin War - Birthright - Book One", "Richard A. Knaak", "bi"), 3_600_000);
  await scan();
  // Simulate the old keys: file Birthright's edition under the Kingdom book.
  const kingdom = books(db).find((item) => item.title.includes("Kingdom"))!;
  const birthright = books(db).find((item) => item.title.includes("Birthright"))!;
  const edition = (db.prepare("SELECT edition_id FROM books WHERE id = ?").get(birthright.id) as { edition_id: string }).edition_id;
  db.prepare("UPDATE editions SET book_id = ? WHERE id = ?").run(kingdom.id, edition);
  db.prepare("DELETE FROM book_keys WHERE book_id = ?").run(birthright.id);
  db.prepare("UPDATE books SET missing_since = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(birthright.id);
  db.prepare("DELETE FROM chapters WHERE book_id = ?").run(birthright.id);
  db.prepare("UPDATE sources SET state_json = '{\"identityVersion\":1}' WHERE id = 'bookfiles'").run();
  assert.equal(books(db).length, 1);
  await scan();
  await scan();
  const titles = books(db).map((item) => item.title).sort();
  assert.deepEqual(titles, ["Diablo: The Kingdom of Shadow", "Diablo: The Sin War - Birthright - Book One"]);
  assert.equal(books(db).find((item) => item.title.includes("Kingdom"))?.id, kingdom.id);
});

test("a better format replaces the current copy only while the book is unstarted", async () => {
  const { db, dir, scan } = setup();
  const { readFileSync } = await import("node:fs");
  const kindle = readFileSync(path.resolve(import.meta.dirname, "fixtures/books/kindle-old.mobi"));
  const epub = readFileSync(path.resolve(import.meta.dirname, "fixtures/books/kindle-source.epub"));
  put(dir, "a/Fixture.mobi", kindle, 7_200_000);
  await scan();
  const [first] = books(db);
  assert.match(first.chapters[0].versionId, /^e_/);
  assert.equal((db.prepare("SELECT e.format FROM books b JOIN editions e ON e.id = b.edition_id").get() as { format: string }).format, "mobi");
  put(dir, "a/Fixture.epub", epub, 3_600_000);
  await scan();
  assert.equal(books(db).length, 1);
  assert.equal((db.prepare("SELECT e.format FROM books b JOIN editions e ON e.id = b.edition_id").get() as { format: string }).format, "epub");

  // Started (a place exists): a better copy no longer switches it.
  const { db: db2, dir: dir2, scan: scan2 } = setup();
  put(dir2, "a/Fixture.mobi", kindle, 7_200_000);
  await scan2();
  const [started] = books(db2);
  db2.prepare("INSERT INTO positions (owner_id, book_id, device_id, device_label, anchor_json, updated_at) VALUES ('owner', ?, 'dev_aaaaaaaa', 'Phone', '{}', '2026-11-14T00:00:00.000Z')").run(started.id);
  put(dir2, "a/Fixture.epub", epub, 3_600_000);
  await scan2();
  assert.equal((db2.prepare("SELECT e.format FROM books b JOIN editions e ON e.id = b.edition_id").get() as { format: string }).format, "mobi");
});

test("a copy that names the series puts a standalone book into it", async () => {
  const { db, dir, scan } = setup();
  put(dir, "a/Tale.txt", Buffer.from("Chapter 1\n\nWords here.\n\nChapter 2\n\nMore words."), 7_200_000);
  // Same title and author, as EPUB with series metadata; the book is started, so the text copy stays current.
  await scan();
  const [tale] = books(db);
  db.prepare("INSERT INTO positions (owner_id, book_id, device_id, device_label, anchor_json, updated_at) VALUES ('owner', ?, 'dev_aaaaaaaa', 'Phone', '{}', '2026-11-14T00:00:00.000Z')").run(tale.id);
  db.prepare("UPDATE books SET author = 'Ada Quill' WHERE id = ?").run(tale.id);
  db.prepare("INSERT OR IGNORE INTO book_keys (key, book_id) VALUES ('ta:tale|ada quill', ?)").run(tale.id);
  put(dir, "b/Tale.epub", book("Tale", "Ada Quill", "t", { series: "Harbour Tales", seriesIndex: 3 }), 3_600_000);
  await scan();
  const series = libraryManifest(db).find((item) => item.title === "Harbour Tales");
  assert.deepEqual(series?.books.map((item) => item.id), [tale.id]);
  assert.equal(series?.standalone, false);
});

test("files of a newly readable format are picked up; still-unsupported ones stay listed", async () => {
  const { db, dir, scan } = setup();
  const { readFileSync } = await import("node:fs");
  put(dir, "a/Fixture.mobi", readFileSync(path.resolve(import.meta.dirname, "fixtures/books/kindle-old.mobi")), 3_600_000);
  put(dir, "a/Comic.cbr", Buffer.from("Rar!"), 3_600_000);
  await scan();
  // As if an older FireLight had listed the MOBI as unsupported.
  db.prepare("UPDATE book_files SET state = 'unsupported', edition_id = NULL, error = 'MOBI books are not supported yet.' WHERE path = 'a/Fixture.mobi'").run();
  db.prepare("DELETE FROM chapters").run();
  db.prepare("DELETE FROM editions").run();
  await scan();
  assert.equal(fileRow(db, "a/Fixture.mobi")?.state, "imported");
  assert.equal(fileRow(db, "a/Comic.cbr")?.state, "unsupported");
});

test("repair keeps a file-name identity: a replaced copy of an untitled book stays the same book, with its place", async () => {
  const { db, dir, scan } = setup();
  const untitled = (marker: string) =>
    makeEpub({ authors: ["Ada Quill"], identifiers: [], chapters: [1, 2].map((n) => ({ file: `c${n}.xhtml`, title: `Chapter ${n}`, body: `<h1>Chapter ${n}</h1>${filler(`${marker}${n}w`, 4)}` })) });
  put(dir, "u/Nameless Tale - Ada Quill.epub", untitled("v1"), 3_600_000);
  await scan();
  const [before] = books(db);
  assert.equal(before.title, "Nameless Tale");
  db.prepare("INSERT INTO positions (owner_id, book_id, device_id, device_label, anchor_json, updated_at) VALUES ('owner', ?, 'dev_aaaaaaaa', 'Phone', '{}', '2026-11-14T00:00:00.000Z')").run(before.id);
  db.prepare("UPDATE sources SET state_json = '{\"identityVersion\":1}' WHERE id = 'bookfiles'").run();
  await scan();
  // The downloader replaces the file with updated bytes under the same name.
  rmSync(path.join(dir, "u/Nameless Tale - Ada Quill.epub"));
  put(dir, "u2/Nameless Tale - Ada Quill.epub", untitled("v2"), 3_600_000);
  await scan();
  const after = books(db);
  assert.equal(after.length, 1);
  assert.equal(after[0].id, before.id);
  assert.equal((db.prepare("SELECT count(*) AS n FROM positions WHERE book_id = ?").get(before.id) as { n: number }).n, 1);
});

test("books imported before dates were read get their date and sort name filled in, nothing else changes", async () => {
  const { db, dir } = setup();
  let reads = 0;
  const importer = async (request: Parameters<typeof importFile>[0]) => {
    reads += 1;
    return importFile(request);
  };
  const scan = (extra: Partial<ScanOptions> = {}) => scanBooks(db, "bookfiles", { dir, settleMs: 0, missingDays: 30, importer, ...extra });
  put(
    dir,
    "d/Dated - Ursula K. Le Guin.epub",
    book("Dated", "Ursula K. Le Guin", "dt", {
      creatorAttributes: 'opf:file-as="Le Guin, Ursula K."',
      metadataExtra: '<dc:date opf:event="publication">1968-11-01</dc:date>',
    }),
    3_600_000,
  );
  put(dir, "t/Plain - Ada Quill.txt", Buffer.from(`Chapter 1\n\n${"word ".repeat(400)}\n\nChapter 2\n\n${"more ".repeat(400)}`), 3_600_000);
  await scan();
  const fresh = books(db).find((item) => item.title === "Dated");
  assert.equal(fresh?.published, "1968-11-01");
  assert.equal(fresh?.authorSort, "Le Guin, Ursula K.");
  assert.match(fresh?.addedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);

  // As if imported by an older FireLight: no date fields at all.
  db.prepare("UPDATE editions SET metadata_json = json_remove(metadata_json, '$.published', '$.authorSort')").run();
  const before = books(db);
  assert.equal(before.find((item) => item.title === "Dated")?.published, null);
  reads = 0;
  const report = await scan();
  assert.equal(report.again, false);
  const after = books(db);
  const dated = after.find((item) => item.title === "Dated");
  assert.equal(dated?.published, "1968-11-01");
  assert.equal(dated?.authorSort, "Le Guin, Ursula K.");
  // Same books, chapters and revisions; the text file was not read again (it states no date).
  assert.deepEqual(
    after.map((item) => [item.id, item.revision, item.chapters.map((chapter) => chapter.sha256)]),
    before.map((item) => [item.id, item.revision, item.chapters.map((chapter) => chapter.sha256)]),
  );
  assert.equal(reads, 1);
  assert.equal(after.find((item) => item.title === "Plain")?.published, null);
  // Done once: a later scan reads nothing.
  reads = 0;
  await scan();
  assert.equal(reads, 0);
});

test("filling in dates waits for the budget and skips a file whose content changed", async () => {
  const { db, dir } = setup();
  let reads = 0;
  let clock = Date.now();
  const importer = async (request: Parameters<typeof importFile>[0]) => {
    reads += 1;
    clock += 30_000;
    return importFile(request);
  };
  const scan = () => scanBooks(db, "bookfiles", { dir, settleMs: 0, missingDays: 30, importer, now: () => clock, budgetMs: 20_000 });
  for (const name of ["One", "Two"]) put(dir, `b/${name} - A.epub`, book(name, "A", name.toLowerCase(), { metadataExtra: "<dc:date>2001</dc:date>" }), 3_600_000);
  await scan();
  await scan();
  assert.equal(books(db).length, 2);
  db.prepare("UPDATE editions SET metadata_json = json_remove(metadata_json, '$.published')").run();
  reads = 0;
  const first = await scan();
  // One read used the whole budget: the other waits for the next scan.
  assert.equal(reads, 1);
  assert.equal(first.again, true);
  const second = await scan();
  assert.equal(second.again, false);
  assert.deepEqual(books(db).map((item) => item.published), ["2001", "2001"]);
});

test("a file whose date can't be read gives up after a few tries and never holds up the others", async () => {
  const { db, dir } = setup();
  let broken = false;
  const importer = async (request: Parameters<typeof importFile>[0]) =>
    broken && request.path.includes("Stuck")
      ? { ok: false as const, code: "timeout" as const, message: "The book took too long to read.", transient: true }
      : importFile(request);
  const scan = () => scanBooks(db, "bookfiles", { dir, settleMs: 0, missingDays: 30, importer });
  put(dir, "s/Stuck - A.epub", book("Stuck", "A", "st", { metadataExtra: "<dc:date>2001</dc:date>" }), 3_600_000);
  put(dir, "s/Fine - A.epub", book("Fine", "A", "fi", { metadataExtra: "<dc:date>2002</dc:date>" }), 3_600_000);
  await scan();
  db.prepare("UPDATE editions SET metadata_json = json_remove(metadata_json, '$.published')").run();
  broken = true;
  const first = await scan();
  assert.equal(first.again, true);
  assert.equal(books(db).find((item) => item.title === "Fine")?.published, "2002");
  await scan();
  const third = await scan();
  // Third failure: no date, and the scan no longer asks to come back soon.
  assert.equal(third.again, false);
  assert.equal(books(db).find((item) => item.title === "Stuck")?.published, null);
  assert.equal(
    (db.prepare("SELECT json_type(metadata_json, '$.published') AS t FROM editions e JOIN books b ON b.edition_id = e.id WHERE b.title = 'Stuck'").get() as { t: string }).t,
    "null",
  );
  assert.equal((db.prepare("SELECT state_json FROM sources WHERE id = 'bookfiles'").get() as { state_json: string }).state_json.includes("fillTries"), false);
});
