import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/lib/db/database.ts";
import { applyMyReadsBatch, myReadsSnapshot } from "../src/lib/library/my-reads.ts";
import { bookId, registerSource, syncLibrary } from "../src/lib/library/sync.ts";
import { currentReading, finishedReadings, myReadsId, readingFields } from "../src/lib/my-reads.ts";
import { FixtureSource } from "../src/lib/sources/fixture-source.ts";

const migrations = path.resolve(import.meta.dirname, "../db/migrations");
const book = bookId("fixture", "fixture-salt-and-cinder", "run-original");
const at = "2026-12-10T18:00:00.000Z";
const now = Date.parse(at);
const owner = { id: "owner", sources: "all" } as const;
const other = { id: "other", sources: new Set<string>() };

async function setup() {
  const db = openDatabase(":memory:", migrations);
  registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
  await syncLibrary(db, "fixture", new FixtureSource());
  const insertUser = db.prepare("INSERT INTO users (id, username, created_at, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?)");
  for (const user of [owner, other]) insertUser.run(user.id, user.id, at, at, at);
  return db;
}

const op = <T>(payload: T) => ({ id: myReadsId(), at, ...payload });

test("automatic starts converge and do not reopen a completed or removed book", async () => {
  const db = await setup();
  const first = op({ kind: "auto", bookId: book, startedOn: null });
  const second = op({ kind: "auto", bookId: book, startedOn: "2026-12-10" });
  applyMyReadsBatch(db, owner, [first, second, first], now);
  const [{ id: entryId, readings }] = myReadsSnapshot(db, owner).entries;
  assert.equal(readings.length, 1);
  assert.equal(readings[0].startedOn, null);
  const readingId = readings[0].id;
  const finish = op({ kind: "edit", entryId, readingId, fields: { read: true, finishedOn: "2026-12-10" } });
  applyMyReadsBatch(db, owner, [finish, op({ kind: "auto", bookId: book, startedOn: null })], now);
  assert.equal(myReadsSnapshot(db, owner).entries[0].readings[0].read, true);
  applyMyReadsBatch(db, owner, [op({ kind: "remove", entryId }), op({ kind: "auto", bookId: book, startedOn: null })], now);
  assert.equal(myReadsSnapshot(db, owner).entries[0].removed, true);
  db.close();
});

test("linking requires confirmation and redirects a queued edit without losing either history", async () => {
  const db = await setup();
  const entryId = myReadsId();
  const paper = op({ kind: "add", entryId, title: "Salt and Cinder", author: "", reading: { id: myReadsId(), ...readingFields(null, true), stars: 5 } });
  applyMyReadsBatch(db, owner, [paper, op({ kind: "auto", bookId: book, startedOn: null })], now);
  const ebook = myReadsSnapshot(db, owner).entries.find((entry) => entry.bookId === book)!;
  const unconfirmed = applyMyReadsBatch(db, owner, [op({ kind: "link", entryId, bookId: book, combineWith: null })], now);
  assert.match(unconfirmed.results[0].error ?? "", /before combining/);
  const link = op({ kind: "link", entryId, bookId: book, combineWith: ebook.id });
  const edit = op({ kind: "edit", entryId: ebook.id, readingId: ebook.readings[0].id, fields: { review: "From my other device" } });
  const combined = applyMyReadsBatch(db, owner, [link, edit, link], now).entries.find((entry) => entry.id === entryId)!;
  assert.equal(combined.bookId, book);
  assert.equal(combined.readings.length, 2);
  assert.equal(combined.readings[0].review, "From my other device");
  assert.equal(combined.readings[1].stars, 5);
  assert.equal(currentReading(combined)?.id, ebook.readings[0].id);
  assert.equal(myReadsSnapshot(db, owner).entries.find((entry) => entry.id === ebook.id)?.mergedInto, entryId);
  db.close();
});

test("a fast device can save an authored review and retry it", async () => {
  const db = await setup();
  const entryId = myReadsId();
  const change = { ...op({ kind: "add", entryId, title: "A paper book", author: "",
    reading: { id: myReadsId(), ...readingFields(null, true), review: "Keep this review" } }), at: "2026-12-11T01:00:00.000Z" };
  const first = applyMyReadsBatch(db, owner, [change], now);
  assert.deepEqual(first.results, [{ id: change.id }]);
  assert.equal(first.entries[0].changedAt, at);
  assert.equal(first.entries[0].readings[0].review, "Keep this review");
  assert.deepEqual(applyMyReadsBatch(db, owner, [change], now).entries, first.entries);
  db.close();
});

test("book grants constrain linking without owning the reader’s notes", async () => {
  const db = await setup();
  const entryId = myReadsId();
  const readingId = myReadsId();
  const add = op({ kind: "add", entryId, title: "My paperback", author: "", reading: { id: readingId, ...readingFields(null) } });
  const link = op({ kind: "link", entryId, bookId: book, combineWith: null });
  assert.deepEqual(applyMyReadsBatch(db, owner, [add, link], now).results, [{ id: add.id }, { id: link.id }]);
  const denied = applyMyReadsBatch(db, other, [op({ kind: "auto", bookId: book, startedOn: null })], now);
  assert.match(denied.results[0].error ?? "", /unavailable/);
  assert.deepEqual(myReadsSnapshot(db, other).entries, []);
  const ownerAfterRevocation = { ...other, id: owner.id };
  const edit = op({ kind: "edit", entryId, readingId, fields: { review: "Kept after removal" } });
  const [entry] = applyMyReadsBatch(db, ownerAfterRevocation, [edit], now).entries;
  assert.equal(entry.title, "My paperback");
  assert.equal(entry.readings[0].review, "Kept after removal");
  db.close();
});
test("audiobooks start once, share an explicitly linked ebook entry, and respect account grants", async () => {
  const db = await setup();
  const authorized = (id: string) => id === "ab_linked" ? { bookId: book } : id === "ab_solo" ? { bookId: null } : undefined;
  const audio = op({ kind: "auto-audio", audiobookId: "ab_linked", bookId: book, startedOn: null });
  const standalone = op({ kind: "auto-audio", audiobookId: "ab_solo", bookId: null, startedOn: "2026-12-10" });
  assert.match(applyMyReadsBatch(db, other, [audio], now).results[0].error ?? "", /unavailable/);
  const first = applyMyReadsBatch(db, owner, [audio, standalone, audio,
    op({ kind: "auto", bookId: book, startedOn: null })], now, authorized);
  assert.equal(first.entries.length, 2);
  const linked = first.entries.find((item) => item.bookId === book)!;
  assert.equal(linked.audiobookId, "ab_linked");
  assert.equal(linked.readings[0].format, "audio");
  const solo = first.entries.find((item) => item.audiobookId === "ab_solo")!;
  assert.equal(solo.title, "");
  assert.equal(solo.bookId, null);
  const finished = op({ kind: "edit", entryId: solo.id, readingId: solo.readings[0].id, fields: { read: true } });
  const removed = op({ kind: "remove", entryId: solo.id });
  const retry = op({ kind: "auto-audio", audiobookId: "ab_solo", bookId: null, startedOn: null });
  const final = applyMyReadsBatch(db, owner, [finished, removed, retry], now, authorized);
  const entry = final.entries.find(({ id }) => id === solo.id)!;
  assert.equal(entry.removed, true);
  assert.equal(entry.readings.length, 1);
  assert.equal(entry.readings[0].read, true);
  assert.equal(final.entries.length, 2);
  db.close();
});


test("a wanted ebook starts in the same entry and accepts edits queued under its automatic ID", async () => {
  const db = await setup();
  const { title } = db.prepare("SELECT title FROM books WHERE id = ?").get(book) as { title: string };
  const author = "Ada Quill";
  db.prepare("UPDATE books SET author = ? WHERE id = ?").run(author, book);
  const entryId = myReadsId();
  const plan = op({ kind: "plan", entryId, title, author, catalogId: 21 });
  assert.deepEqual(applyMyReadsBatch(db, owner, [plan, plan], now).entries[0].readings, []);
  const automatic = "auto_" + book;
  const start = op({ kind: "auto", bookId: book, startedOn: "2026-12-10" });
  const edit = op({ kind: "edit", entryId: automatic, readingId: automatic, fields: { read: true, finishedOn: "2026-12-10" } });
  const promoted = applyMyReadsBatch(db, owner, [start, edit, start], now);
  assert.deepEqual(promoted.results, [start, edit, start].map(({ id }) => ({ id })));
  const [entry] = promoted.entries.filter((item) => !item.removed);
  assert.equal(entry.id, entryId);
  assert.equal(entry.catalogId, 21);
  assert.equal(entry.bookId, book);
  assert.equal(finishedReadings(entry, 2026, "2026-12-11").length, 1);
  assert.equal(finishedReadings(entry, 2026, "2026-12-09").length, 0);
  db.close();
});

test("two devices planning by Hardcover ID converge and annual goals stay account scoped", async () => {
  const db = await setup();
  const first = op({ kind: "plan", entryId: myReadsId(), title: "Paper title", author: "Ada Quill", catalogId: 12 });
  const repeat = op({ ...first, id: myReadsId(), entryId: myReadsId() });
  const add = op({ kind: "add", entryId: myReadsId(), title: first.title, author: first.author, catalogId: 12,
    reading: { id: myReadsId(), ...readingFields(null, true), finishedOn: "2026-01-01" } });
  const goal = op({ kind: "goal", year: 2026, target: 12 });
  const snapshot = applyMyReadsBatch(db, owner, [first, repeat, add, goal, goal], now);
  assert.equal(snapshot.entries.length, 1);
  assert.equal(snapshot.entries[0].id, first.entryId);
  assert.equal(snapshot.entries[0].readings[0].id, add.reading.id);
  assert.deepEqual(snapshot.goals, { 2026: 12 });
  assert.deepEqual(myReadsSnapshot(db, other).goals, {});
  const clear = op({ kind: "goal", year: 2026, target: null });
  const invalid = op({ kind: "goal", year: 2025, target: 1.5 });
  const result = applyMyReadsBatch(db, owner, [clear, invalid], now);
  assert.deepEqual(result.goals, {});
  assert.ok(result.results[1].error);
  db.close();
});


test("starting the same planned paperback on two devices records one reading", async () => {
  const db = await setup();
  const entryId = myReadsId();
  const plan = op({ kind: "plan", entryId, title: "Paperback to start", author: "Ada Quill" });
  const start = () => op({ kind: "start", entryId, reading: { id: myReadsId(), ...readingFields("2026-12-10") } });
  const one = start();
  const two = start();
  const result = applyMyReadsBatch(db, owner, [plan, one, two], now);
  assert.deepEqual(result.results, [plan, one, two].map(({ id }) => ({ id })));
  assert.deepEqual(result.entries[0].readings, [one.reading]);
  db.close();
});
