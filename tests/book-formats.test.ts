import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ImportedBook } from "../src/lib/books/chapters.ts";
import { importEpub } from "../src/lib/books/epub.ts";
import { BookError } from "../src/lib/books/errors.ts";
import { identityKeys, normalizeTitle } from "../src/lib/books/identity.ts";
import { assembleParts, importMobi } from "../src/lib/books/mobi.ts";
import { importRtf } from "../src/lib/books/rtf.ts";
import { decodeBlocks } from "../src/lib/text/blocks.ts";
import { makeMobi } from "./fixtures/mobi-builder.ts";

const BOOKS = path.resolve(import.meta.dirname, "fixtures/books");

function refused(work: () => unknown, code: string) {
  assert.throws(work, (error: unknown) => error instanceof BookError && error.code === code, `expected ${code}`);
}

/** Every paragraph's text, in reading order. */
function allText(book: ImportedBook): string {
  return book.chapters
    .flatMap((chapter) => decodeBlocks(chapter.text))
    .map((block) => (block.kind === "paragraph" ? block.text : "*"))
    .join("\n");
}

test("titles: the whole title identifies a book; release tags without numbers are ignored", () => {
  assert.notEqual(normalizeTitle("Diablo: The Sin War - Birthright - Book One"), normalizeTitle("Diablo®: The Kingdom of Shadow"));
  assert.notEqual(normalizeTitle("Saga: Volume 1"), normalizeTitle("Saga: Volume 2"));
  assert.notEqual(normalizeTitle("Saga (Book 1)"), normalizeTitle("Saga (Book 2)"));
  assert.equal(normalizeTitle("Tides of Darkness (retail)"), normalizeTitle("The Tides of Darkness [epub]"));
  assert.equal(normalizeTitle("Diablo®: The Kingdom of Shadow"), "diablo the kingdom of shadow");
  const keys = identityKeys({ title: "X", authors: ["A"], series: null, seriesIndex: null, language: null, identifiers: [{ value: "B00ABCDEFG", scheme: "ASIN" }] }, "");
  assert.deepEqual(keys.strong, ["asin:B00ABCDEFG"]);
});

for (const [file, format] of [["kindle-old.mobi", "mobi"], ["kindle-new.azw3", "azw3"], ["kindle-both.mobi", "azw3"]] as const) {
  test(`Kindle (${file}, made by Calibre): the complete text in order, chapters, metadata`, () => {
    const source = importEpub(readFileSync(path.join(BOOKS, "kindle-source.epub")));
    const book = importMobi(readFileSync(path.join(BOOKS, file)), file);
    assert.equal(book.format, format);
    assert.equal(book.metadata.title, "The Kindle Fixture");
    assert.deepEqual(book.metadata.authors, ["Ada Quill"]);
    assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter One", "Chapter Two", "Chapter Three", "Chapter Four", "Chapter Five"]);
    assert.equal(allText(book), allText(source));
    // Italics, bold and non-ASCII text survive.
    const last = decodeBlocks(book.chapters[4].text).find((block) => block.kind === "paragraph" && block.text.startsWith("She said"));
    assert.ok(last && last.kind === "paragraph" && last.spans.some((span) => span.text === "never" && span.em) && last.text.includes("“café”"));
  });
}

const sample = (chapters: number) =>
  `<html><head><guide></guide></head><body>${Array.from({ length: chapters }, (_, i) => `<h1>Chapter ${i + 1}</h1><p>Paragraph m${i}a with <i>care</i> and more words to make it long enough to be a chapter of its own here, with a good many more words after that so that every chapter clearly holds real text.</p><p>Second m${i}b paragraph — “quoted”.</p>`).join("<mbp:pagebreak/>")}</body></html>`;

test("MOBI 6: uncompressed and PalmDOC text, page breaks as documents, EXTH metadata", () => {
  for (const compression of [1, 2] as const) {
    const book = importMobi(makeMobi({ html: sample(3), compression, title: "Built Book", author: "Ben Ink" }), "x.mobi");
    assert.equal(book.metadata.title, "Built Book");
    assert.deepEqual(book.metadata.authors, ["Ben Ink"]);
    assert.equal(book.chapters.length, 3);
    assert.match(allText(book), /Paragraph m2a with care/);
  }
});

test("MOBI: DRM, a damaged record table, a bad back-reference and an expansion bomb are refused", () => {
  refused(() => importMobi(makeMobi({ html: sample(1), encryption: 2 }), "x.mobi"), "drm");
  refused(() => importMobi(makeMobi({ html: sample(1), badTable: true }), "x.mobi"), "bad_book");
  refused(() => importMobi(Buffer.from("not a palm database at all, sorry, not even close to one"), "x.mobi"), "bad_book");
  // PalmDOC distance pointing before the start of the output.
  refused(() => importMobi(makeMobi({ html: "x", compression: 2, textRecords: [Buffer.from([0x80, 0x48])] }), "x.mobi"), "bad_book");
  // Back-references that expand a record far beyond its 4 KB.
  const bomb = Buffer.concat([Buffer.from([0x01, 0x41]), Buffer.alloc(30_000, 0).fill(Buffer.from([0x80, 0x0a]))]);
  refused(() => importMobi(makeMobi({ html: "x", compression: 2, textRecords: [bomb] }), "x.mobi"), "zip_bomb");
});

test("HUFF/CDIC: dictionary codes, nested entries, and refusal of cycles, deep nesting and expansion bombs", () => {
  const html = sample(2);
  // Each byte is its own dictionary entry: the text comes out unchanged.
  const plain = importMobi(makeMobi({ html, compression: 17480 }), "x.azw");
  assert.match(allText(plain), /Paragraph m1a with care/);
  // Entry 1 is itself compressed: it expands to "<p>Nested words here.</p>".
  const nested = new Map([[1, { data: Buffer.from("<p>Nested words here.</p>"), done: false }]]);
  const withNested = importMobi(makeMobi({ html: "x", compression: 17480, textRecords: [Buffer.from([0x01])], huff: nested }), "x.azw");
  assert.match(allText(withNested), /Nested words here\./);
  refused(() => importMobi(makeMobi({ html: "x", compression: 17480, textRecords: [Buffer.from([0x02])], huff: new Map([[2, { data: Buffer.from([0x02]), done: false }]]) }), "x.azw"), "bad_book");
  const chain = new Map(Array.from({ length: 40 }, (_, i) => [i + 3, { data: Buffer.from([i + 4]), done: false }] as [number, { data: Buffer; done: boolean }]));
  refused(() => importMobi(makeMobi({ html: "x", compression: 17480, textRecords: [Buffer.from([0x03])], huff: chain }), "x.azw"), "zip_bomb");
  const big = new Map([[5, { data: Buffer.alloc(30_000, 0x61), done: true }]]);
  refused(() => importMobi(makeMobi({ html: "x", compression: 17480, textRecords: [Buffer.from([5, 5, 5])], huff: big }), "x.azw"), "zip_bomb");
});

test("RTF: words, paragraphs, italics and bold; Unicode, code pages and escapes; skipped destinations", () => {
  const rtf = String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0 Times;}}{\colortbl;\red0\green0\blue0;}{\info{\title The RTF Book}{\author Cy Pen}}
{\*\generator Hidden;}{\header Running head}\pard Chapter 1\par
She said {\i never} and {\b meant} it \u8212? caf\'e9 \{braces\}.\par
{\pict\wmetafile8 0123abcd}Line one\line Line two\par
\bin4 XXXXAfter binary.\par
***\par
Chapter 2\par
Last words.\par}`;
  const book = importRtf(Buffer.from(rtf, "latin1"), "/books/x/Fallback - Name.rtf");
  assert.equal(book.metadata.title, "The RTF Book");
  assert.deepEqual(book.metadata.authors, ["Cy Pen"]);
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2"]);
  const text = allText(book);
  assert.match(text, /She said never and meant it — café \{braces\}\./);
  assert.match(text, /Line one\nLine two/);
  assert.match(text, /After binary\./);
  for (const hidden of ["Times", "Hidden", "Running head", "0123abcd", "XXXX"]) assert.ok(!text.includes(hidden), hidden);
  const said = decodeBlocks(book.chapters[0].text).find((block) => block.kind === "paragraph" && block.text.startsWith("She"));
  assert.ok(said && said.kind === "paragraph" && said.spans.some((span) => span.text === "never" && span.em) && said.spans.some((span) => span.text === "meant" && span.strong));
  refused(() => importRtf(Buffer.from("plain text, not rtf"), "x.rtf"), "bad_book");
  refused(() => importRtf(Buffer.from(`{\\rtf1 ${"{".repeat(300)}x${"}".repeat(300)}}`), "x.rtf"), "too_complex");
});

test("titles in brackets: only release tags are ignored", () => {
  assert.notEqual(normalizeTitle("Saga (Book One)"), normalizeTitle("Saga (Book Two)"));
  assert.notEqual(normalizeTitle("Tides of Darkness (wow)"), normalizeTitle("Tides of Darkness"));
  assert.equal(normalizeTitle("Saga [retail] (v2.0)"), normalizeTitle("Saga"));
});

test("KF8: fragments shared by many skeletons cannot build more than the book's text limit", () => {
  const text = Buffer.alloc(9 * 1024 * 1024, 0x61);
  const skels = Array.from({ length: 80 }, () => ({ count: 1, offset: 0, length: 0 }));
  const frags = Array.from({ length: 80 }, () => ({ insert: 0, fid: 0, offset: 0, length: 8 * 1024 * 1024 }));
  refused(() => assembleParts(text, skels, frags), "too_large");
  // Within the limit, parts are built.
  assert.equal(assembleParts(text, skels.slice(0, 2), frags.slice(0, 2)).length, 2);
});

test("RTF: a Unicode escape whose fallback is an escaped symbol skips that symbol only", () => {
  const book = importRtf(Buffer.from(String.raw`{\rtf1\uc1\pard Start \u123\{hello and more words.\par}`, "latin1"), "x.rtf");
  assert.match(allText(book), /Start \{hello and more words\./);
});

test("RTF: a control word as a Unicode fallback is skipped as one character", () => {
  const book = importRtf(Buffer.from(String.raw`{\rtf1\uc1\pard Dash \u8212\emdash hello and more words.\par}`, "latin1"), "x.rtf");
  assert.match(allText(book), /Dash —hello and more words\./);
});
