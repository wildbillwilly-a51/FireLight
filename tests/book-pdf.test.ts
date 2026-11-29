import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportedBook } from "../src/lib/books/chapters.ts";
import { BookError } from "../src/lib/books/errors.ts";
import { importPdf } from "../src/lib/books/pdf.ts";
import { decodeBlocks } from "../src/lib/text/blocks.ts";
import { makePdf, proseLines, type PdfPage } from "./fixtures/pdf-builder.ts";

async function refused(work: () => Promise<unknown>, code: string) {
  await assert.rejects(work, (error: unknown) => error instanceof BookError && error.code === code, `expected ${code}`);
}

const paragraphsOf = (book: ImportedBook) =>
  book.chapters.flatMap((chapter) => decodeBlocks(chapter.text)).map((block) => (block.kind === "paragraph" ? block.text : "*"));

/** Two chapters over four pages; paragraphs continue across page breaks. */
function novel(): PdfPage[] {
  const one = proseLines("a", 6);
  const two = proseLines("b", 6);
  return [
    [{ text: "Chapter One", size: 18, x: 220 }, ...one.slice(0, 14)],
    one.slice(14),
    [{ text: "Chapter Two", size: 18, x: 220 }, ...two.slice(0, 14)],
    two.slice(14),
  ];
}

test("PDF: paragraphs in order across pages; running headers and page numbers dropped; chapters from the outline", async () => {
  const pdf = makePdf({ pages: novel(), title: "The PDF Book", author: "Ada Quill", header: "THE PDF BOOK", pageNumbers: true, outline: [{ title: "One", page: 0 }, { title: "Two", page: 2 }] });
  const book = await importPdf(pdf, "x.pdf");
  assert.equal(book.metadata.title, "The PDF Book");
  assert.deepEqual(book.metadata.authors, ["Ada Quill"]);
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["One", "Two"]);
  const paragraphs = paragraphsOf(book);
  assert.deepEqual(
    paragraphs.filter((text) => /^[ab]\d/.test(text)).map((text) => text.split(" ")[0]),
    ["a0", "a1", "a2", "a3", "a4", "a5", "b0", "b1", "b2", "b3", "b4", "b5"],
  );
  // A paragraph that crossed the page break is whole.
  assert.ok(paragraphs.some((text) => text.startsWith("a3") && text.endsWith(".") && text.split(" ").length === 44));
  assert.ok(!paragraphs.some((text) => /THE PDF BOOK|^\d+$/.test(text)));
});

test("PDF without an outline: chapters from headings; names from the file", async () => {
  const book = await importPdf(makePdf({ pages: novel() }), "/books/Ada Quill/Plain/Plain - Ada Quill.pdf");
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter One", "Chapter Two"]);
  assert.equal(book.metadata.title, "Plain");
  assert.deepEqual(book.metadata.authors, ["Ada Quill"]);
});

test("PDF hyphens: a line-end hyphen goes only when the joined word is a word elsewhere", async () => {
  const pages: PdfPage[] = [[
    { text: "It was a wonderful day and the road ran on and on.", x: 90 },
    { text: "Another line that is long enough to be a full line, won-", x: 90 },
    { text: "derful again and also the long and winding well-", x: 72 },
    { text: "known path that we all took together that day.", x: 72 },
  ]];
  const text = paragraphsOf(await importPdf(makePdf({ pages }), "x.pdf")).join(" ");
  assert.match(text, /line, wonderful again/);
  assert.match(text, /winding well-known path/);
});

test("PDF: repeated words that are not in the margins stay", async () => {
  const pages: PdfPage[] = Array.from({ length: 5 }, (_, i) => [{ text: "Run!", x: 90 }, ...proseLines(`r${i}`, 2)]);
  const text = paragraphsOf(await importPdf(makePdf({ pages }), "x.pdf"));
  assert.equal(text.filter((line) => line === "Run!").length, 5);
});

test("PDF: no text, not a PDF, or a password needed are refused; permissions-only encryption is read", async () => {
  await refused(() => importPdf(makePdf({ pages: [[], []], noText: true }), "x.pdf"), "no_text");
  await refused(() => importPdf(Buffer.from("%PDF-1.4 nothing useful here at all"), "x.pdf"), "bad_book");
  await refused(() => importPdf(makePdf({ pages: novel(), encrypt: { userPassword: "secret" } }), "x.pdf"), "drm");
  const open = await importPdf(makePdf({ pages: novel(), encrypt: { userPassword: "" } }), "x.pdf");
  assert.ok(paragraphsOf(open).some((text) => text.startsWith("a0")));
});
