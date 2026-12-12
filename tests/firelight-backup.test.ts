import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { addLocalUser, localLogin, localSessionUser, newLocalSession, passwordHash } from "../src/lib/auth/local.ts";
import { DELIVERY_SOURCE_PREFIX, FAMILY_SOURCE } from "../src/lib/accounts/reader-profile.ts";
import { canSeeBook, readerOf } from "../src/lib/accounts/users.ts";
import { SHARED_UPLOADS_ID, uploadSourceId } from "../src/lib/books/destination.ts";
import { importEpub } from "../src/lib/books/epub.ts";
import { recordImport } from "../src/lib/books/scan.ts";
import { openDatabase } from "../src/lib/db/database.ts";
import { applyOperations, listBookmarks, listPositions } from "../src/lib/library/positions.ts";
import { bookSourceId, getChapter, libraryManifest } from "../src/lib/library/queries.ts";
import { managedBookAccess, setBookWithdrawal } from "../src/lib/library/withdrawal.ts";
import { makeEpub } from "./fixtures/epub-builder.ts";

const FILE = "firelight.sqlite3";
const SCRIPT = path.resolve(import.meta.dirname, "../scripts/firelight-backup.mjs");
const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");
const AT = "2026-11-28T12:00:00.000Z";
const TITLE = "The Lantern";
const PASSAGE = "The lantern was still shining in the window.";
const PASSWORD = "a fixture password for restore";
const EPUB = makeEpub({ title: TITLE, chapters: [{ file: "first.xhtml", title: "First chapter", body: "<p>" + PASSAGE + "</p>" }] });
const sha = (contents: Buffer) => createHash("sha256").update(contents).digest("hex");

function cli(command: "backup" | "restore", from: string, to: string, error?: RegExp) {
  const result = spawnSync(process.execPath, [SCRIPT, command, from, to], { encoding: "utf8", timeout: 15_000 });
  assert.ifError(result.error);
  if (error) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
  } else {
    assert.equal(result.status, 0, result.stderr);
  }
  return result.stdout;
}

function workspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), "firelight-backup-test-"));
  const data = path.join(root, "app data");
  const backup = path.join(root, "backup copy");
  const restored = path.join(root, "new volume");
  mkdirSync(data);
  mkdirSync(restored);
  return { root, data, backup, restored, remove: () => rmSync(root, { recursive: true, force: true }) };
}

test("recording delivery can roll back a new Shared edition and its upload receipt", async (t) => {
  const { db, reader } = await fixture(t);
  const other = makeEpub({ title: "Unpublished copy", chapters: [
    { file: "first.xhtml", title: "First chapter", body: "<p>" + PASSAGE + "</p>" },
  ] });
  const uploadId = randomUUID();
  const filename = "unpublished.epub";
  db.prepare("INSERT INTO managed_uploads (id, user_id, source_id, name, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(uploadId, reader.id, SHARED_UPLOADS_ID, filename, other.length, Date.parse(AT));
  const relative = "files/" + uploadId + "/" + filename;
  assert.throws(() => recordImport(db, SHARED_UPLOADS_ID, relative, sha(other), importEpub(other), null, AT, {
    uploadId, size: other.length, mtimeMs: 0,
    onRecorded: (bookId) => {
      assert.equal(bookSourceId(db, bookId), SHARED_UPLOADS_ID);
      throw new Error("Request changed before delivery");
    },
  }), /Request changed before delivery/);
  assert.equal(db.prepare("SELECT book_id FROM managed_uploads WHERE id = ?").get(uploadId)?.book_id, null);
  assert.equal(db.prepare("SELECT 1 FROM editions WHERE source_id = ? AND sha256 = ?").get(SHARED_UPLOADS_ID, sha(other)), undefined);
  assert.equal(db.prepare("SELECT 1 FROM book_files WHERE source_id = ? AND path = ?").get(SHARED_UPLOADS_ID, relative), undefined);
});

async function fixture(t: TestContext) {
  const dirs = workspace();
  const db = openDatabase(path.join(dirs.data, FILE), MIGRATIONS);
  t.after(() => {
    db.close();
    dirs.remove();
  });
  const insertSource = db.prepare("INSERT INTO sources (id, kind, label, created_at, owner_user_id) VALUES (?, ?, ?, ?, ?)");
  insertSource.run(SHARED_UPLOADS_ID, "upload", "Shared library", AT, null);
  insertSource.run("bookfiles", "bookfiles", "Linked library", AT, null);
  db.prepare("INSERT INTO book_files (source_id, path, format, size, mtime_ms, state, first_seen_at, last_seen_at) VALUES (?, ?, 'epub', 10, 0, 'seen', ?, ?)")
    .run("bookfiles", "elsewhere.epub", AT, AT);
  const hash = await passwordHash(PASSWORD);
  const admin = addLocalUser(db, "backup-admin", hash, "admin", true);
  const reader = addLocalUser(db, "backup-reader", hash, "reader");
  assert.ok(admin && reader);
  const session = newLocalSession(db, reader);
  const privateSource = uploadSourceId(reader.id, "private");
  insertSource.run(privateSource, "upload", "Private library", AT, reader.id);

  const imported = importEpub(EPUB);
  const copies = [privateSource, SHARED_UPLOADS_ID].map(source => {
    const uploadId = randomUUID();
    const relative = "files/" + uploadId + "/The Lantern.epub";
    const file = path.join("managed-books", source, relative);
    const absolute = path.join(dirs.data, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, EPUB);
    db.prepare("INSERT INTO managed_uploads (id, user_id, source_id, name, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(uploadId, reader.id, source, "The Lantern.epub", EPUB.length, Date.parse(AT));
    const id = recordImport(db, source, relative, sha(EPUB), imported, null, AT, { uploadId, size: EPUB.length, mtimeMs: 0 });
    return { id, file, relative, source };
  });
  const pendingId = randomUUID();
  db.prepare("INSERT INTO managed_uploads (id, user_id, source_id, name, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(pendingId, reader.id, privateSource, "uncommitted.epub", EPUB.length, Date.parse(AT));
  const incomplete = [
    path.join("managed-books", ".incoming", pendingId, "unfinished.epub"),
    path.join("managed-books", privateSource, "files", pendingId, "uncommitted.epub"),
  ];
  for (const file of incomplete) {
    const absolute = path.join(dirs.data, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, EPUB);
  }
  writeFileSync(path.join(dirs.data, "hardcover-catalog.enc"), "fixture credential");
  return { ...dirs, db, admin, reader, session, copies, incomplete };
}

test("a live WAL backup restores both originals, reader access, and reading state", async t => {
  const { data, backup, restored, db, admin, reader, session, copies, incomplete } = await fixture(t);
  const [personal, shared] = copies;
  const anchor = { book: personal.id, chapter: 1, chapterSha256: "a".repeat(64), paragraph: 0, offset: 0,
    quote: PASSAGE, fraction: 0.2, device: "restore_test", deviceLabel: "Fixture", updatedAt: AT, mode: "scroll" };
  const bookmark = { id: "bm_" + "3".repeat(32), book: personal.id, anchor, quote: PASSAGE, label: null,
    device: anchor.device, deviceLabel: anchor.deviceLabel, createdAt: AT, updatedAt: AT, deletedAt: null };
  const sourceReader = readerOf(db, reader);
  const operations = [{ operationId: "backup_position", kind: "position", anchor },
    { operationId: "backup_bookmark", kind: "bookmark", bookmark }];
  assert.deepEqual(applyOperations(db, operations, sourceReader, Date.parse(AT)).map(result => result.status), ["applied", "applied"]);
  const positions = listPositions(db, sourceReader);
  const bookmarks = listBookmarks(db, sourceReader);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("INSERT INTO app_state VALUES ('uncommitted', 'not in the snapshot', 'test')");
    assert.match(cli("backup", data, backup), /2 book originals/);
  } finally {
    db.exec("ROLLBACK");
  }
  assert.equal(localSessionUser(db, session)?.id, reader.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM managed_uploads").get()?.total, 3);
  assert.deepEqual(readdirSync(backup).sort(), [FILE, "firelight-backup.json", "managed-books"].sort());

  assert.match(cli("restore", backup, restored), /2 book originals/);
  for (const copy of copies) assert.deepEqual(readFileSync(path.join(restored, copy.file)), EPUB);
  for (const file of incomplete) {
    assert.equal(existsSync(path.join(backup, file)), false);
    assert.equal(existsSync(path.join(restored, file)), false);
  }
  if (process.platform !== "win32") {
    assert.equal(statSync(backup).mode & 0o777, 0o700);
    for (const file of [FILE, copies[0].file]) {
      assert.equal(statSync(path.join(backup, file)).mode & 0o777, 0o600);
      assert.equal(statSync(path.join(restored, file)).mode & 0o777, 0o600);
    }
  }

  const recovered = openDatabase(path.join(restored, FILE), MIGRATIONS);
  try {
    assert.equal((await localLogin(recovered, reader.username, PASSWORD))?.id, reader.id);
    assert.equal(localSessionUser(recovered, session), null);
    assert.equal(recovered.prepare("SELECT COUNT(*) AS total FROM managed_uploads").get()?.total, 0);
    assert.equal(recovered.prepare("SELECT value FROM app_state WHERE key = 'uncommitted'").get(), undefined);
    const recoveredReader = readerOf(recovered, reader);
    const ids = (user: typeof recoveredReader) => libraryManifest(recovered, { sources: user.sources }).flatMap(s => s.books.map(b => b.id));
    assert.deepEqual(ids(readerOf(recovered, admin)), [shared.id]);
    assert.deepEqual(ids(recoveredReader).sort(), [personal.id, shared.id].sort());
    assert.deepEqual(listPositions(recovered, recoveredReader), positions);
    assert.deepEqual(listBookmarks(recovered, recoveredReader), bookmarks);
    assert.match(getChapter(recovered, personal.id, 1)?.text ?? "", /lantern was still shining/);
  } finally {
    recovered.close();
  }
});

test("withdrawal preserves originals and identities through backup without republishing books", async t => {
  const { db, data, backup, restored, copies, reader, admin } = await fixture(t);
  const [personal, shared] = copies;
  const owner = readerOf(db, reader);
  const librarian = readerOf(db, admin);
  assert.equal(setBookWithdrawal(db, personal.id, librarian, true, true), false);
  assert.equal(setBookWithdrawal(db, shared.id, owner, false, true), false);
  assert.equal(setBookWithdrawal(db, personal.id, owner, false, true), true);
  assert.equal(setBookWithdrawal(db, personal.id, owner, false, true), true);
  assert.equal(bookSourceId(db, personal.id), null);
  assert.equal(bookSourceId(db, shared.id), shared.source);
  assert.deepEqual(managedBookAccess(db, librarian, true).withdrawn, []);
  assert.deepEqual(managedBookAccess(db, owner, false).restorable.map(book => book.id), [personal.id]);
  cli("backup", data, backup);
  cli("restore", backup, restored);
  assert.deepEqual(readFileSync(path.join(restored, personal.file)), EPUB);
  const recovered = openDatabase(path.join(restored, FILE), MIGRATIONS);
  try {
    assert.equal(bookSourceId(recovered, personal.id), null);
    assert.deepEqual(libraryManifest(recovered, { sources: owner.sources }).flatMap(s => s.books.map(b => b.id)), [shared.id]);
    assert.equal(setBookWithdrawal(recovered, personal.id, owner, false, false), true);
    assert.equal(setBookWithdrawal(recovered, personal.id, owner, false, false), true);
    assert.equal(bookSourceId(recovered, personal.id), personal.source);
    assert.match(getChapter(recovered, personal.id, 1)?.text ?? "", /lantern was still shining/);
  } finally {
    recovered.close();
  }
});

test("backup restores Family and request-delivered originals and their reader access", async t => {
  const { root, data, backup, restored, db, admin, copies } = await fixture(t);
  const teen = addLocalUser(db, "backup-teen", "fixture-only", "reader", false, "teen");
  assert.ok(teen);
  const request = randomUUID();
  const original = db.prepare("SELECT edition_id FROM books WHERE id = ?").get(copies[1].id)?.edition_id;
  assert.equal(typeof original, "string");
  const delivery = DELIVERY_SOURCE_PREFIX + request + "_" + original;
  const addSource = db.prepare("INSERT INTO sources (id, kind, label, created_at, owner_user_id) VALUES (?, 'upload', ?, ?, ?)");
  addSource.run(delivery, "Delivered books", AT, teen.id);
  const digest = sha(EPUB);

  function importCopy(source: string) {
    const uploadId = randomUUID();
    const relative = "files/" + uploadId + "/The Lantern.epub";
    const file = path.join("managed-books", source, relative);
    const absolute = path.join(data, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, EPUB);
    const id = recordImport(db, source, relative, digest, importEpub(EPUB), null, AT,
      { uploadId, size: EPUB.length, mtimeMs: 0 });
    return { id, file, source };
  }

  const family = importCopy(FAMILY_SOURCE);
  const sent = importCopy(delivery);
  db.prepare(`INSERT INTO book_requests (id, reader_id, title, status, created_at, updated_at, decided_by, delivery_source_id, delivered_book_id)
    VALUES (?, ?, ?, 'available', ?, ?, ?, ?, ?)`).run(request, teen.id, TITLE, AT, AT, admin.id, delivery, sent.id);
  db.prepare("INSERT INTO content_ratings (sha256, minimum_age, labels) VALUES (?, 16, 0)").run(digest);
  db.prepare("INSERT INTO content_exceptions (reader_id, sha256) VALUES (?, ?)").run(teen.id, digest);

  assert.match(cli("backup", data, backup), /4 book originals/);
  assert.match(cli("restore", backup, restored), /4 book originals/);
  const recovered = openDatabase(path.join(restored, FILE), MIGRATIONS);
  try {
    for (const copy of [family, sent]) {
      assert.deepEqual(readFileSync(path.join(restored, copy.file)), EPUB);
      assert.ok(canSeeBook(readerOf(recovered, teen), copy.id, copy.source));
    }
    assert.equal(canSeeBook(readerOf(recovered, admin), sent.id, sent.source), false);
  } finally {
    recovered.close();
  }

  const malformed = DELIVERY_SOURCE_PREFIX + request + "_e_wrong";
  addSource.run(malformed, "Malformed source", AT, teen.id);
  importCopy(malformed);
  cli("backup", data, path.join(root, "malformed backup"), /invalid managed book path/);
});

test("linked adoption keeps edition identity, deduplicates copies and backs up alternate editions", async t => {
  const { root, data, backup, restored, db, reader, admin } = await fixture(t);
  const source = "bookfiles";
  const linked = path.join(root, "linked files");
  mkdirSync(linked);
  db.prepare("DELETE FROM book_files WHERE source_id = ?").run(source);
  db.prepare("INSERT INTO source_grants (user_id, source_id, created_at) VALUES (?, ?, ?)").run(reader.id, source, AT);
  const older = makeEpub({ title: TITLE, chapters: [{ file: "draft.xhtml", title: "Draft", body: "<p>An earlier edition.</p>" }] });
  const copies = [["first.epub", EPUB], ["copy.epub", EPUB], ["draft.epub", older]] as const;
  let bookId: string | null = null;
  for (const [name, bytes] of copies) {
    writeFileSync(path.join(linked, name), bytes);
    db.prepare(`INSERT INTO book_files (source_id, path, format, size, mtime_ms, state, first_seen_at, last_seen_at)
      VALUES (?, ?, 'epub', ?, 0, 'seen', ?, ?)`).run(source, name, bytes.length, AT, AT);
    bookId = recordImport(db, source, name, sha(bytes), importEpub(bytes), bookId, AT);
  }
  assert.ok(bookId);
  const ids = () => db.prepare("SELECT id, book_id, sha256 FROM editions ORDER BY id").all();
  const before = ids();
  const linkedOriginal = (bytes: Buffer) => path.join("managed-books", "linked", source, sha(bytes) + ".epub");
  const adopt = (...flags: string[]) => spawnSync(process.execPath, [SCRIPT, "adopt-linked", data, linked, source, ...flags],
    { encoding: "utf8", timeout: 15_000 });
  const parse = (result: ReturnType<typeof adopt>) => {
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const dryRun = parse(adopt());
  assert.equal(dryRun.originals, 2);
  assert.equal(dryRun.books, 1);
  assert.equal(existsSync(path.join(data, linkedOriginal(EPUB))), false);
  writeFileSync(path.join(linked, "copy.epub"), Buffer.from(EPUB).fill(0, 0, 1));
  const rejected = adopt("--apply");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /does not match its catalogue/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM managed_linked_originals").get()?.n, 0);
  writeFileSync(path.join(linked, "copy.epub"), EPUB);
  // Emulate a stopped first attempt after publishing one file but before committing SQLite.
  const interrupted = path.join(data, linkedOriginal(EPUB));
  mkdirSync(path.dirname(interrupted), { recursive: true });
  writeFileSync(interrupted, EPUB, { mode: 0o600 });
  assert.equal(parse(adopt("--apply")).originals, 2);
  assert.equal(parse(adopt("--apply")).alreadyManaged, true);
  assert.deepEqual(ids(), before);
  const currentChapter = getChapter(db, bookId, 1)?.text;
  assert.ok(currentChapter);

  assert.match(cli("backup", data, backup), /4 book originals/);
  assert.match(cli("restore", backup, restored), /4 book originals/);
  assert.deepEqual(readFileSync(path.join(restored, linkedOriginal(EPUB))), EPUB);
  assert.deepEqual(readFileSync(path.join(restored, linkedOriginal(older))), older);
  const recovered = openDatabase(path.join(restored, FILE), MIGRATIONS);
  try {
    assert.equal(getChapter(recovered, bookId, 1)?.text, currentChapter);
    for (const user of [admin, reader]) {
      assert.deepEqual(readerOf(recovered, user).sources, readerOf(db, user).sources);
    }
  } finally {
    recovered.close();
  }
  const corrupted = path.join(data, linkedOriginal(EPUB));
  writeFileSync(corrupted, Buffer.from(EPUB).fill(0, 0, 1));
  cli("backup", data, path.join(root, "corrupt original"), /checksum mismatch/);
});

test("restore refuses corrupt or incomplete backups and a populated destination", async t => {
  const { root, data, backup, restored, copies } = await fixture(t);
  cli("backup", data, backup);
  const corrupt = path.join(root, "damaged backup");
  cpSync(backup, corrupt, { recursive: true });
  const book = path.join(corrupt, copies[0].file);
  const altered = Buffer.from(EPUB);
  altered[0] ^= 1;
  writeFileSync(book, altered);
  cli("restore", corrupt, restored, /checksum mismatch/);
  rmSync(book);
  cli("restore", corrupt, restored, /Missing file/);
  writeFileSync(book, EPUB);
  const database = path.join(corrupt, FILE);
  writeFileSync(database, "bad database");
  cli("restore", corrupt, restored, /Database checksum mismatch/);
  rmSync(path.join(corrupt, "firelight-backup.json"));
  cli("restore", corrupt, restored, /Missing file/);
  assert.deepEqual(readdirSync(restored), []);

  writeFileSync(path.join(restored, FILE), "existing file");
  cli("restore", backup, restored, /requires an empty/);
  assert.equal(readFileSync(path.join(restored, FILE), "utf8"), "existing file");
});

test("backup refuses a missing original and unsafe catalog paths without publishing", async t => {
  const { root, data, backup, db, copies } = await fixture(t);
  const [copy] = copies;
  rmSync(path.join(data, copy.file));
  cli("backup", data, backup, /Missing file/);
  assert.deepEqual(readdirSync(root).sort(), ["app data", "new volume"]);
  db.prepare("UPDATE book_files SET path = ? WHERE source_id = ? AND path = ?")
    .run("../elsewhere.epub", copy.source, copy.relative);
  cli("backup", data, backup, /invalid managed book path/);
  assert.deepEqual(readdirSync(root).sort(), ["app data", "new volume"]);
});

test("backup recovers committed WAL data even when the shared-memory file is gone", t => {
  const { root, data, backup, restored, remove } = workspace();
  t.after(remove);
  const db = openDatabase(path.join(data, FILE), MIGRATIONS);
  const stopped = path.join(root, "stopped volume");
  mkdirSync(stopped);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint = 0");
    db.prepare("INSERT INTO app_state VALUES (?, ?, ?)").run("checkpoint-test", "committed", AT);
    for (const filename of [FILE, FILE + "-wal"]) {
      copyFileSync(path.join(data, filename), path.join(stopped, filename));
    }
  } finally {
    db.close();
  }
  assert.equal(existsSync(path.join(stopped, FILE + "-shm")), false);
  cli("backup", stopped, backup);
  cli("restore", backup, restored);
  const recovered = new DatabaseSync(path.join(restored, FILE), { readOnly: true });
  try {
    assert.equal(recovered.prepare("SELECT value FROM app_state WHERE key = 'checkpoint-test'").get()?.value, "committed");
  } finally {
    recovered.close();
  }
});

test("an older database is backed up without migrations and restores for upgrade", t => {
  const { root, data, backup, restored, remove } = workspace();
  t.after(remove);
  const oldMigrations = path.join(root, "old-migrations");
  mkdirSync(oldMigrations);
  const initial = "0001_initial.sql";
  writeFileSync(path.join(oldMigrations, initial), readFileSync(path.join(MIGRATIONS, initial)));
  openDatabase(path.join(data, FILE), oldMigrations).close();
  assert.match(cli("backup", data, backup), /0 book originals/);
  assert.match(cli("restore", backup, restored), /0 book originals/);
  for (const folder of [data, restored]) {
    const db = new DatabaseSync(path.join(folder, FILE), { readOnly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM schema_migrations").get()?.total, 1);
    db.close();
  }
  const upgraded = openDatabase(path.join(restored, FILE), MIGRATIONS);
  assert.ok(upgraded.prepare("SELECT 1 FROM schema_migrations WHERE name = '0011_managed_uploads.sql'").get());
  upgraded.close();
});

test("restore refuses a newer schema and backup refuses a linked original", async t => {
  const { db, data, backup, restored, copies } = await fixture(t);
  db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)")
    .run("9999_future.sql", AT);
  cli("backup", data, backup);
  cli("restore", backup, restored, /same or a newer release/);
  assert.deepEqual(readdirSync(restored), []);
  if (process.platform !== "win32") {
    const { symlinkSync } = await import("node:fs");
    const [target, source] = copies;
    rmSync(path.join(data, target.file));
    symlinkSync(path.join(data, source.file), path.join(data, target.file));
    cli("backup", data, backup + "-links", /regular file without links/);
    assert.equal(existsSync(backup + "-links"), false);
  }
});

test("backup and restore verify acquired audiobook originals and their stable identity", async t => {
  const fx = await fixture(t);
  const contents = Buffer.from("audio backup fixture");
  const digest = sha(contents);
  const id = "ab_dl_" + "c".repeat(32);
  const relative = path.join("managed-books", "audiobooks", digest + ".m4b");
  mkdirSync(path.dirname(path.join(fx.data, relative)), { recursive: true });
  writeFileSync(path.join(fx.data, relative), contents);
  fx.db.prepare(`
    INSERT INTO managed_audiobooks (id, user_id, sha256, size, duration, chapters_json, title)
    VALUES (?, ?, ?, ?, 60, '[{"start":0,"title":"Start"}]', 'Backup audio')
  `).run(id, fx.reader.id, digest, contents.length);
  cli("backup", fx.data, fx.backup);
  assert.deepEqual(readFileSync(path.join(fx.backup, relative)), contents);
  cli("restore", fx.backup, fx.restored);
  assert.deepEqual(readFileSync(path.join(fx.restored, relative)), contents);
  const restored = openDatabase(path.join(fx.restored, FILE), MIGRATIONS);
  try {
    assert.equal(restored.prepare("SELECT sha256 FROM managed_audiobooks WHERE id = ?").get(id)?.sha256, digest);
  } finally { restored.close(); }
});
