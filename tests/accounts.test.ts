// Readers, grants and the single-reader data (docs/multi-user-plan.md, phase A).

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/lib/accounts/cli.ts";
import {
  designateLegacyOwner,
  ensureProxyUser,
  findByIdentity,
  grantSource,
  legacyOwnerId,
  readerOf,
  resolveIdentity,
  revokeSource,
  visibleSources,
} from "../src/lib/accounts/users.ts";
import { openDatabase } from "../src/lib/db/database.ts";
import { applyOperations, listBookmarks, listPositions } from "../src/lib/library/positions.ts";
import { libraryManifest } from "../src/lib/library/queries.ts";
import { bookId, registerSource, syncLibrary } from "../src/lib/library/sync.ts";
import { FixtureSource } from "../src/lib/sources/fixture-source.ts";

const MIGRATIONS = path.resolve(import.meta.dirname, "../db/migrations");
const NOW = Date.parse("2026-11-18T12:00:00Z");
const BOOK = bookId("fixture", "fixture-salt-and-cinder", "run-original");

async function library() {
  const db = openDatabase(":memory:", MIGRATIONS);
  registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
  // A second source with nothing in it, so grants can differ.
  registerSource(db, { id: "other-sample", kind: "fixture", label: "Sample Library", config: {}, credentialRef: null });
  await syncLibrary(db, "fixture", new FixtureSource());
  return db;
}

const anchor = (updatedAt: string, device = "dev_aaaaaaaa") => ({
  book: BOOK, chapter: 2, chapterSha256: "a".repeat(64), paragraph: 1, offset: 0, quote: "a quote", fraction: 0.1,
  device, deviceLabel: "Phone", updatedAt, mode: "scroll" as const,
});

const place = (id: string, updatedAt = "2026-11-18T10:00:00.000Z") => ({ operationId: id, kind: "position", anchor: anchor(updatedAt) });

const mark = (operationId: string, markId: string) => ({
  operationId,
  kind: "bookmark",
  bookmark: {
    id: markId, book: BOOK, anchor: anchor("2026-11-18T10:00:00.000Z"), quote: "words from the book", label: null,
    device: "dev_aaaaaaaa", deviceLabel: "Phone", createdAt: "2026-11-18T10:00:00.000Z", updatedAt: "2026-11-18T10:00:00.000Z", deletedAt: null,
  },
});

const LEGACY = { id: "owner", sources: "all" } as const;

test("the named owner receives the single-reader data once and becomes an admin", async () => {
  const db = await library();
  applyOperations(db, [place("op_legacy0001"), mark("op_legacy0002", `bm_${"1".repeat(32)}`)], LEGACY, NOW);

  const first = designateLegacyOwner(db, "sampleowner");
  assert.equal(first.status, "designated");
  assert.ok(first.status === "designated" && first.moved === 4); // place, bookmark, two receipts
  const owner = findByIdentity(db, "proxy", "sampleowner");
  assert.ok(owner);
  assert.equal(owner.role, "admin");
  assert.equal(legacyOwnerId(db), owner.id);
  const reader = readerOf(db, owner);
  assert.equal(listPositions(db, reader).length, 1);
  assert.equal(listBookmarks(db, reader).length, 1);
  assert.equal(listPositions(db, LEGACY).length, 0);

  // A later start changes nothing and promotes nobody again.
  db.prepare("UPDATE users SET role = 'reader' WHERE id = ?").run(owner.id);
  const again = designateLegacyOwner(db, "sampleowner");
  assert.equal(again.status, "kept");
  assert.equal(findByIdentity(db, "proxy", "sampleowner")?.role, "reader");

  // A different setting later is reported and ignored.
  const changed = designateLegacyOwner(db, "someone-else");
  assert.deepEqual(changed, { status: "conflict", userId: owner.id, configured: "someone-else" });
  assert.equal(legacyOwnerId(db), owner.id);
  assert.equal(findByIdentity(db, "proxy", "someone-else"), null);
});

test("after a rollback and a new upgrade, overlapping places and receipts merge instead of failing", async () => {
  const db = await library();
  applyOperations(db, [place("op_first00001", "2026-11-18T10:00:00.000Z")], LEGACY, NOW);
  const first = designateLegacyOwner(db, "sampleowner");
  assert.equal(first.status, "designated");
  const owner = readerOf(db, findByIdentity(db, "proxy", "sampleowner")!);
  // The older version ran again for a while: it wrote 'owner' rows for the same book and device,
  // and re-applied an operation id the reader already has.
  applyOperations(db, [place("op_later00001", "2026-11-18T11:00:00.000Z"), place("op_first00001", "2026-11-18T10:00:00.000Z")], LEGACY, NOW);
  const again = designateLegacyOwner(db, "sampleowner");
  assert.equal(again.status, "kept");
  const places = listPositions(db, owner);
  assert.equal(places.length, 1);
  assert.equal(places[0].updatedAt, "2026-11-18T11:00:00.000Z");
  const receipts = db.prepare("SELECT operation_id FROM receipts WHERE owner_id = ? ORDER BY operation_id").all(owner.id) as Array<{ operation_id: string }>;
  assert.deepEqual(receipts.map((row) => row.operation_id), ["op_first00001", "op_later00001"]);
  assert.equal(listPositions(db, LEGACY).length, 0);

  // An older 'owner' place loses to the reader's newer one.
  applyOperations(db, [place("op_stale00001", "2026-11-18T09:00:00.000Z")], LEGACY, NOW);
  designateLegacyOwner(db, "sampleowner");
  assert.equal(listPositions(db, owner)[0].updatedAt, "2026-11-18T11:00:00.000Z");
});

test("the development sign-in is an admin; first proxy sign-ins are readers", async () => {
  const db = await library();
  assert.equal(resolveIdentity(db, { provider: "dev", subject: "dev", username: "dev" }).role, "admin");
  assert.equal(resolveIdentity(db, { provider: "proxy", subject: "someone", username: "someone" }).role, "reader");
});

test("with no owner named, the single-reader data stays unclaimed and nobody sees it", async () => {
  const db = await library();
  applyOperations(db, [place("op_legacy0001")], LEGACY, NOW);
  assert.deepEqual(designateLegacyOwner(db, undefined), { status: "unset", legacyRows: 2 });
  assert.equal(legacyOwnerId(db), null);
  const visitor = resolveIdentity(db, { provider: "proxy", subject: "visitor", username: "visitor" });
  assert.equal(listPositions(db, readerOf(db, visitor)).length, 0);
});

test("the designation is remembered even with no earlier reading data", async () => {
  const db = await library();
  assert.equal(designateLegacyOwner(db, "owner-name").status, "designated");
  assert.equal(designateLegacyOwner(db, "").status, "kept");
  assert.equal(designateLegacyOwner(db, "other").status, "conflict");
});

test("a first sign-in creates a reader who sees nothing until granted", async () => {
  const db = await library();
  const identity = { provider: "proxy", subject: "guest", username: "Guest", name: "A Guest" };
  const guest = resolveIdentity(db, identity);
  assert.equal(guest.role, "reader");
  assert.equal(guest.displayName, "A Guest");
  assert.equal(resolveIdentity(db, identity).id, guest.id);
  assert.deepEqual([...(visibleSources(db, guest) as Set<string>)], []);
  assert.equal(libraryManifest(db, { sources: visibleSources(db, guest) }).length, 0);

  grantSource(db, guest.id, "fixture");
  assert.ok(libraryManifest(db, { sources: visibleSources(db, guest) }).length > 0);
  assert.throws(() => grantSource(db, guest.id, "nowhere"), /There is no source "nowhere"/);
});

test("accounts are never linked by name: another provider with the same name gets its own reader", async () => {
  const db = await library();
  const proxy = resolveIdentity(db, { provider: "proxy", subject: "sam", username: "sam" });
  const other = resolveIdentity(db, { provider: "oidc:https://login.example", subject: "abc", username: "sam" });
  assert.notEqual(proxy.id, other.id);
  assert.equal(other.username, "sam-2");
});

test("a reader cannot write to or read places in books they may not see", async () => {
  const db = await library();
  const guest = resolveIdentity(db, { provider: "proxy", subject: "guest", username: "guest" });
  const results = applyOperations(db, [place("op_guest0001"), mark("op_guest0002", `bm_${"2".repeat(32)}`)], readerOf(db, guest), NOW);
  assert.deepEqual(results.map((result) => result.reason), ["unknown_book", "unknown_book"]);

  grantSource(db, guest.id, "fixture");
  const granted = applyOperations(db, [place("op_guest0003"), mark("op_guest0004", `bm_${"3".repeat(32)}`)], readerOf(db, guest), NOW);
  assert.deepEqual(granted.map((result) => result.status), ["applied", "applied"]);
  assert.equal(listPositions(db, readerOf(db, guest)).length, 1);

  // Once the grant is removed, the reader's own places and bookmark quotes from those books are not sent.
  revokeSource(db, guest.id, "fixture");
  assert.equal(listPositions(db, readerOf(db, guest)).length, 0);
  assert.equal(listBookmarks(db, readerOf(db, guest)).length, 0);
});

test("readers keep separate places and cannot touch each other's bookmarks", async () => {
  const db = await library();
  const a = ensureProxyUser(db, "reader-a");
  const b = ensureProxyUser(db, "reader-b");
  for (const user of [a, b]) grantSource(db, user.id, "fixture");
  const id = `bm_${"4".repeat(32)}`;
  applyOperations(db, [place("op_same00001"), mark("op_amark0001", id)], readerOf(db, a), NOW);
  // The same operation id from another reader is a different operation.
  const fromB = applyOperations(db, [place("op_same00001"), mark("op_bmark0001", id)], readerOf(db, b), NOW);
  assert.deepEqual(fromB.map((result) => result.status), ["applied", "rejected"]);
  assert.equal(fromB[1].reason, "not_yours");
  assert.equal(listBookmarks(db, readerOf(db, b)).length, 0);
  assert.equal(listBookmarks(db, readerOf(db, a)).length, 1);
});

test("the admin command grants before a first visit, revokes, and turns readers off", async () => {
  const db = await library();
  const lines: string[] = [];
  const say = (line: string) => lines.push(line);
  run(db, ["grant", "Newcomer", "fixture"], say);
  const newcomer = findByIdentity(db, "proxy", "newcomer");
  assert.ok(newcomer);
  assert.ok(libraryManifest(db, { sources: visibleSources(db, newcomer) }).length > 0);
  run(db, ["users"], say);
  assert.match(lines.at(-1) ?? "", /^Newcomer {2}\(reader\) {2}sources: fixture {2}sign-in: proxy:newcomer/);
  run(db, ["disable", "newcomer"], say);
  assert.ok(findByIdentity(db, "proxy", "newcomer")?.disabledAt);
  run(db, ["enable", "newcomer"], say);
  assert.equal(findByIdentity(db, "proxy", "newcomer")?.disabledAt, null);
  run(db, ["revoke", "newcomer", "fixture"], say);
  assert.equal(libraryManifest(db, { sources: visibleSources(db, newcomer) }).length, 0);
  assert.throws(() => run(db, ["disable", "nobody"], say), /No reader signs in as "nobody"/);
  assert.throws(() => run(db, ["role", "newcomer", "owner"], say), /admin or reader/);
  run(db, ["sources"], say);
  assert.ok(lines.includes("fixture  (Sample library)"));
});
