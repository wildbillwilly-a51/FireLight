import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256Hex } from "../src/lib/hash.ts";
import { anchorAtFraction, bookProgress, chapterSeekAnchor, isFinished, makeAnchor, resolveAnchor, type ChapterBlocks } from "../src/lib/reader/anchor.ts";
import { chapterText } from "../src/lib/sources/fixture-source.ts";
import { toBlocks, withoutDuplicateHeading } from "../src/lib/text/prose.ts";

function chapter(text: string, number = 3): ChapterBlocks {
  return { number, sha256: sha256Hex(text), blocks: toBlocks(withoutDuplicateHeading(text, `x`)) };
}

const ctx = { book: "b_1", device: "dev_a", deviceLabel: "iPhone", mode: "scroll" as const, now: new Date("2026-11-13T00:00:00Z") };

test("an anchor resolves exactly in the same chapter text", () => {
  const original = chapter(chapterText("s", "b", 3, 1));
  const anchor = makeAnchor(original, 5, 10, ctx);
  assert.equal(anchor.quote.length > 0, true);
  assert.deepEqual(resolveAnchor(anchor, original), { paragraph: 5, offset: 10, method: "exact" });
});

test("after a revision that inserts a paragraph, the quote finds the same sentence", () => {
  const before = chapter(chapterText("s", "b", 3, 1));
  const anchor = makeAnchor(before, 6, 0, ctx);
  // Version 2 of a fixture chapter inserts a paragraph near the top.
  const after = chapter(chapterText("s", "b", 3, 2));
  assert.notEqual(after.sha256, before.sha256);
  const place = resolveAnchor(anchor, after);
  assert.equal(place.method, "quote");
  const block = after.blocks.find((item) => item.index === place.paragraph);
  assert.ok(block && block.kind === "paragraph");
  assert.equal(block.text.slice(place.offset, place.offset + anchor.quote.length), anchor.quote);
  assert.equal(place.paragraph, 7);
});

test("a rewritten passage falls back to the same fraction of the chapter", () => {
  const before = chapter(["Alpha one two three four five six seven.", "Beta one two three four five six seven.", "Gamma one two three four five six seven.", "Delta one two three four five six seven."].join("\n\n"));
  const anchor = makeAnchor(before, 2, 0, ctx);
  const after = chapter(["Zulu completely different words here now.", "Yankee completely different words here now.", "Xray completely different words here now.", "Whiskey completely different words here now."].join("\n\n"));
  const place = resolveAnchor(anchor, after);
  assert.equal(place.method, "fraction");
  assert.equal(place.paragraph, 2);
});

test("an anchor past a shortened chapter lands on its last paragraph", () => {
  const anchor = { chapterSha256: "old", paragraph: 40, offset: 0, quote: "", fraction: 0.99 };
  const short = chapter("One.\n\nTwo.\n\nThree.");
  assert.equal(resolveAnchor(anchor, short).paragraph, 2);
});

test("book progress weights chapters by words", () => {
  const chapters = [
    { number: 1, words: 1000 },
    { number: 2, words: 3000 },
  ];
  assert.equal(bookProgress(chapters, null), 0);
  assert.equal(bookProgress(chapters, { chapter: 2, fraction: 0 }), 0.25);
  assert.equal(bookProgress(chapters, { chapter: 2, fraction: 0.5 }), 0.625);
  assert.equal(isFinished(chapters, { chapter: 2, fraction: 0.99 }), true);
  assert.equal(isFinished(chapters, { chapter: 1, fraction: 1 }), false);
});

test("chapter seeking advances inside a long paragraph and reaches both endpoints", () => {
  const text = chapter("A sentence with a long paragraph. ".repeat(20).trim(), 7);
  const start = chapterSeekAnchor(text, 0, ctx);
  const step = chapterSeekAnchor(text, 0.01, ctx);
  const end = chapterSeekAnchor(text, 1, ctx);
  assert.deepEqual([start.chapter, start.paragraph, start.offset], [7, 0, 0]);
  assert.equal(step.paragraph, 0);
  assert.ok(step.offset > 0 && step.fraction < 0.02);
  assert.equal(end.chapter, 7);
  assert.equal(end.fraction, 1);
  assert.equal(end.offset, text.blocks[0].kind === "paragraph" ? text.blocks[0].text.length : 0);
  assert.equal(chapterSeekAnchor(chapter("A😀B"), 0.5, ctx).offset, 1);
  assert.equal(chapterSeekAnchor({ ...text, blocks: [] }, 1, ctx).fraction, 0);
});

test("a share of a chapter lands at the start of its nearest paragraph", () => {
  const text = chapter(chapterText("s", "b", 3, 1));
  const start = anchorAtFraction(text, 0, ctx);
  assert.equal(start.offset, 0);
  assert.equal(start.paragraph, text.blocks.find((block) => block.kind === "paragraph")!.index);
  const middle = anchorAtFraction(text, 0.5, ctx);
  assert.equal(middle.offset, 0);
  assert.ok(middle.fraction > 0.3 && middle.fraction < 0.7, `fraction ${middle.fraction}`);
  assert.ok(anchorAtFraction(text, 1, ctx).fraction > middle.fraction);
});
