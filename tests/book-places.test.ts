import assert from "node:assert/strict";
import { test } from "node:test";
import { validateOperation } from "../src/lib/library/positions.ts";
import { makeAnchor, progressOf, resolveInBook, translateAnchor, withBookPlace, type Anchor, type ChapterBlocks } from "../src/lib/reader/anchor.ts";
import type { ProseBlock } from "../src/lib/text/prose.ts";

function chapter(number: number, paragraphs: string[]): ChapterBlocks {
  const blocks: ProseBlock[] = paragraphs.map((text, index) => ({ kind: "paragraph", index, spans: [{ text }], text }));
  return { number, sha256: `${number}`.padStart(64, "0"), blocks };
}

const para = (marker: string) => `${marker} the lantern burned low over the quiet harbour while the rope creaked softly`;
const context = { book: "b_0123456789abcdef0123", device: "dev_aaaaaaaa", deviceLabel: "Phone", mode: "pages" as const, now: new Date("2026-11-13T10:00:00Z") };

const editionOne = [chapter(1, [para("a0"), para("a1")]), chapter(2, [para("b0"), para("b1"), para("b2")]), chapter(3, [para("c0"), para("c1")])];
// A foreword moves every chapter one on; chapter two's paragraphs are split differently.
const editionTwo = [
  chapter(1, [para("f0")]),
  chapter(2, [para("a0"), para("a1")]),
  chapter(3, [para("b0"), `${para("b1")} ${para("b2")}`]),
  chapter(4, [para("c0"), para("c1")]),
];

function placeIn(chapters: ChapterBlocks[], number: number, paragraph: number, offset: number, rev: string): Anchor {
  return withBookPlace(makeAnchor(chapters.find((item) => item.number === number)!, paragraph, offset, context), chapters, rev);
}

test("a place in an older edition is found by its quote, even where chapters and paragraphs moved", () => {
  const old = placeIn(editionOne, 2, 2, 3, "aaaaaaaaaaaaaaaaaaaa");
  const moved = translateAnchor(old, editionTwo, "bbbbbbbbbbbbbbbbbbbb");
  assert.equal(moved.chapter, 3);
  assert.equal(moved.paragraph, 1);
  const text = (editionTwo[2].blocks[1] as { text: string }).text;
  assert.ok(text.slice(moved.offset).startsWith(old.quote));
  // Its device and time are the original's; it now belongs to the new revision.
  assert.equal(moved.updatedAt, old.updatedAt);
  assert.equal(moved.device, old.device);
  assert.equal(moved.rev, "bbbbbbbbbbbbbbbbbbbb");
});

test("the same revision, or a place without one (sample library), is left exactly as it is", () => {
  const same = placeIn(editionOne, 2, 1, 0, "aaaaaaaaaaaaaaaaaaaa");
  assert.equal(translateAnchor(same, editionOne, "aaaaaaaaaaaaaaaaaaaa"), same);
  const sampleLibrary = makeAnchor(editionOne[1], 1, 0, context);
  assert.equal(translateAnchor(sampleLibrary, editionTwo, "bbbbbbbbbbbbbbbbbbbb"), sampleLibrary);
});

test("a quote that repeats is matched nearest the old share of the book", () => {
  const repeated = [chapter(1, [para("x"), para("x")]), chapter(2, [para("y")]), chapter(3, [para("x"), para("x")])];
  const late = resolveInBook({ chapter: 3, quote: para("x").slice(0, 32), fraction: 0.6, bookFraction: 0.85 }, repeated);
  assert.equal(late.chapter, 3);
  const early = resolveInBook({ chapter: 1, quote: para("x").slice(0, 32), fraction: 0.6, bookFraction: 0.1 }, repeated);
  assert.equal(early.chapter, 1);
});

test("an empty end-of-book quote lands at the very end; a lost quote falls back to the share of the book", () => {
  const end = resolveInBook({ chapter: 3, quote: "", fraction: 1, bookFraction: 1 }, editionTwo);
  assert.deepEqual([end.chapter, end.method], [4, "end"]);
  assert.equal(end.offset, (editionTwo[3].blocks[1] as { text: string }).text.length);
  const lost = resolveInBook({ chapter: 9, quote: "words that are nowhere in this book at all", fraction: 0.5, bookFraction: 0.5 }, editionTwo);
  assert.equal(lost.method, "fraction");
  assert.ok(lost.chapter >= 2 && lost.chapter <= 3);
  // A chapter number that no longer exists, without a share of the book.
  const vanished = resolveInBook({ chapter: 12, quote: "short", fraction: 0.4 }, editionTwo);
  assert.equal(vanished.chapter, 4);
});

test("library progress uses the place's own share of the book when it is from another revision", () => {
  const old = placeIn(editionOne, 3, 1, 0, "aaaaaaaaaaaaaaaaaaaa");
  const chapters = editionTwo.map((item) => ({ number: item.number, words: 20 }));
  assert.equal(progressOf({ chapters, revision: "bbbbbbbbbbbbbbbbbbbb" }, old), old.bookFraction);
});

test("the server accepts places with or without the book-file fields, and keeps them", () => {
  const legacy = makeAnchor(editionOne[0], 0, 0, context);
  const ok = validateOperation({ operationId: "op_legacy001", kind: "position", anchor: legacy });
  assert.ok(typeof ok !== "string" && ok.kind === "position" && !("rev" in ok.anchor) && !("bookFraction" in ok.anchor));
  const file = placeIn(editionOne, 1, 0, 0, "aaaaaaaaaaaaaaaaaaaa");
  const kept = validateOperation({ operationId: "op_file00001", kind: "position", anchor: file });
  assert.ok(typeof kept !== "string" && kept.kind === "position" && kept.anchor.rev === file.rev && kept.anchor.bookFraction === file.bookFraction);
  assert.equal(validateOperation({ operationId: "op_bad000001", kind: "position", anchor: { ...file, rev: "<script>" } }), "bad_anchor");
  assert.equal(validateOperation({ operationId: "op_bad000002", kind: "position", anchor: { ...file, bookFraction: 2 } }), "bad_anchor");
});
