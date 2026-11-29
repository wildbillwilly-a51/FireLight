import assert from "node:assert/strict";
import { test } from "node:test";
import type { Anchor } from "../src/lib/reader/anchor.ts";
import { bookmarksOf, excerpt, mergeBookmarks, otherDevicePlace, wordsBefore, type Bookmark } from "../src/lib/reader/marks.ts";

const BOOK = "b_00000000000000000001";
const CHAPTERS = [
  { number: 1, words: 2000 },
  { number: 2, words: 3000 },
  { number: 3, words: 1000 },
];

function anchor(chapter: number, fraction: number, device: string, updatedAt: string, paragraph = 0): Anchor {
  return {
    book: BOOK, chapter, chapterSha256: "a".repeat(64), paragraph, offset: 0, quote: "", fraction,
    device, deviceLabel: device === "dev_ipad" ? "iPad" : "iPhone", updatedAt, mode: "pages",
  };
}

function mark(id: string, updatedAt: string, at: Anchor, deletedAt: string | null = null): Bookmark {
  return {
    id, book: at.book, anchor: at, quote: "", label: null, device: at.device, deviceLabel: at.deviceLabel,
    createdAt: "2026-11-13T09:00:00.000Z", updatedAt, deletedAt,
  };
}

test("an excerpt starts at the place's word and ends at a word", () => {
  const text = "The tide went out early that Saturday, farther than anyone at the bait shop could remember.";
  assert.equal(excerpt(text, 6, 200), "tide went out early that Saturday, farther than anyone at the bait shop could remember.");
  assert.equal(excerpt(text, 6, 30), "tide went out early that…");
  assert.equal(excerpt("  a\n  b  ", 0), "a b");
});

test("bookmarks merge by id, newest change wins, deletes hide them, reading order", () => {
  const early = anchor(2, 0.1, "dev_phone", "2026-11-13T10:00:00.000Z", 3);
  const late = anchor(1, 0.5, "dev_phone", "2026-11-13T10:00:00.000Z", 9);
  const a = mark("bm_a", "2026-11-13T10:00:00.000Z", early);
  const b = mark("bm_b", "2026-11-13T10:00:00.000Z", late);
  const aDeleted = mark("bm_a", "2026-11-13T11:00:00.000Z", early, "2026-11-13T11:00:00.000Z");
  assert.deepEqual(bookmarksOf(mergeBookmarks([a, b], []), BOOK).map((m) => m.id), ["bm_b", "bm_a"]);
  assert.deepEqual(bookmarksOf(mergeBookmarks([a, b], [aDeleted]), BOOK).map((m) => m.id), ["bm_b"]);
  // An older copy arriving later does not bring a deleted bookmark back.
  assert.deepEqual(bookmarksOf(mergeBookmarks([aDeleted], [a]), BOOK), []);
  assert.deepEqual(bookmarksOf([b], "b_other"), []);
});

test("words before a place", () => {
  assert.equal(wordsBefore(CHAPTERS, { chapter: 1, fraction: 0 }), 0);
  assert.equal(wordsBefore(CHAPTERS, { chapter: 2, fraction: 0.5 }), 3500);
  assert.equal(wordsBefore(CHAPTERS, { chapter: 3, fraction: 1 }), 6000);
});

test("another device's place is offered only when newer, a page or more away, and not dismissed", () => {
  const mine = anchor(1, 0.5, "dev_phone", "2026-11-13T10:00:00.000Z");
  const ahead = anchor(2, 0.5, "dev_ipad", "2026-11-13T12:00:00.000Z");
  const base = { book: BOOK, chapters: CHAPTERS, mine, thisDevice: "dev_phone", dismissed: undefined };

  const offer = otherDevicePlace({ ...base, positions: [ahead, mine] });
  assert.equal(offer?.direction, "further");
  assert.equal(offer?.anchor.device, "dev_ipad");

  // Behind this device: "earlier".
  const behind = anchor(1, 0.1, "dev_ipad", "2026-11-13T12:00:00.000Z");
  assert.equal(otherDevicePlace({ ...base, positions: [behind] })?.direction, "earlier");
  // Older than this device's place, or about the same place: nothing.
  assert.equal(otherDevicePlace({ ...base, positions: [{ ...ahead, updatedAt: "2026-11-13T09:00:00.000Z" }] }), null);
  assert.equal(otherDevicePlace({ ...base, positions: [anchor(1, 0.55, "dev_ipad", "2026-11-13T12:00:00.000Z")] }), null);
  // This device's own server copy is never offered.
  assert.equal(otherDevicePlace({ ...base, positions: [{ ...ahead, device: "dev_phone" }] }), null);
  // Another book: nothing.
  assert.equal(otherDevicePlace({ ...base, positions: [{ ...ahead, book: "b_other" }] }), null);
  // "Stay here" hides it until that device moves again.
  assert.equal(otherDevicePlace({ ...base, positions: [ahead], dismissed: offer!.key }), null);
  const movedAgain = { ...ahead, updatedAt: "2026-11-13T13:00:00.000Z" };
  assert.notEqual(otherDevicePlace({ ...base, positions: [movedAgain], dismissed: offer!.key }), null);
  // Several other devices: the newest one.
  const phone2 = anchor(3, 0.5, "dev_desk", "2026-11-13T14:00:00.000Z");
  assert.equal(otherDevicePlace({ ...base, positions: [ahead, phone2] })?.anchor.device, "dev_desk");
  // No place on this device yet: the book simply opens at the newest place.
  assert.equal(otherDevicePlace({ ...base, mine: null, positions: [ahead] }), null);
});
