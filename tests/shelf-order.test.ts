import assert from "node:assert/strict";
import { test } from "node:test";
import { publicationDate } from "../src/lib/books/chapters.ts";
import { importEpub } from "../src/lib/books/epub.ts";
import { importMobi } from "../src/lib/books/mobi.ts";
import {
  authorKey,
  DEFAULT_SORT,
  formatSort,
  matchesSearch,
  parseSort,
  sortShelf,
  titleKey,
  type SortFields,
} from "../src/lib/library/shelf-order.ts";
import { filler, makeEpub } from "./fixtures/epub-builder.ts";
import { makeMobi } from "./fixtures/mobi-builder.ts";

const item = (order: number, fields: Partial<SortFields> = {}): SortFields => ({
  order,
  title: `Book ${order}`,
  author: null,
  authorSort: null,
  read: null,
  added: null,
  released: null,
  ...fields,
});

const titles = (items: SortFields[]) => items.map((entry) => entry.title);

test("sort choices: stored values round-trip, unknown ones fall back", () => {
  assert.deepEqual(parseSort(null), DEFAULT_SORT);
  assert.deepEqual(parseSort("nonsense:desc"), DEFAULT_SORT);
  assert.deepEqual(parseSort("title"), { key: "title", direction: "asc" });
  assert.deepEqual(parseSort("read"), { key: "read", direction: "desc" });
  assert.deepEqual(parseSort(formatSort({ key: "author", direction: "desc" })), { key: "author", direction: "desc" });
});

test("titles sort without leading articles, accents or case; numbers in order", () => {
  assert.equal(titleKey("The Hobbit"), "hobbit");
  assert.equal(titleKey("A Wizard of Earthsea"), "wizard of earthsea");
  assert.equal(titleKey("The"), "the");
  const items = [item(0, { title: "The Way of Kings" }), item(1, { title: "Book 10" }), item(2, { title: "Éclair" }), item(3, { title: "Book 9" })];
  assert.deepEqual(titles(sortShelf(items, (entry) => entry, { key: "title", direction: "asc" })), ["Book 9", "Book 10", "Éclair", "The Way of Kings"]);
  assert.deepEqual(titles(sortShelf(items, (entry) => entry, { key: "title", direction: "desc" })), ["The Way of Kings", "Éclair", "Book 10", "Book 9"]);
});

test("authors sort by surname: the file's own sort name first, then a guess", () => {
  assert.equal(authorKey("Ursula K. Le Guin", "Le Guin, Ursula K."), "le guin ursula k.");
  assert.equal(authorKey("Brandon Sanderson", null), "sanderson brandon");
  assert.equal(authorKey("Martin Luther King Jr.", null), "king martin luther");
  assert.equal(authorKey("Sanderson, Brandon", null), "sanderson brandon");
  assert.equal(authorKey("Homer", null), "homer");
  assert.equal(authorKey(null, null), null);
  const items = [
    item(0, { title: "S", author: "Brandon Sanderson" }),
    item(1, { title: "none" }),
    item(2, { title: "L", author: "Ursula K. Le Guin", authorSort: "Le Guin, Ursula K." }),
    item(3, { title: "A", author: "Isaac Asimov" }),
  ];
  // A book with no author goes last in both directions.
  assert.deepEqual(titles(sortShelf(items, (entry) => entry, { key: "author", direction: "asc" })), ["A", "L", "S", "none"]);
  assert.deepEqual(titles(sortShelf(items, (entry) => entry, { key: "author", direction: "desc" })), ["S", "L", "A", "none"]);
});

test("dates: newest or oldest first, unknown always last, ties keep the library order", () => {
  const items = [
    item(0, { title: "never", read: null }),
    item(1, { title: "old", read: "2026-01-01T00:00:00.000Z" }),
    item(2, { title: "new", read: "2026-11-01T00:00:00.000Z" }),
    item(3, { title: "old too", read: "2026-01-01T00:00:00.000Z" }),
  ];
  assert.deepEqual(titles(sortShelf(items, (entry) => entry, { key: "read", direction: "desc" })), ["new", "old", "old too", "never"]);
  assert.deepEqual(titles(sortShelf(items, (entry) => entry, { key: "read", direction: "asc" })), ["old", "old too", "new", "never"]);
  // Release dates of different precision still order by year first.
  const released = [item(0, { title: "2011", released: "2011" }), item(1, { title: "1999-05", released: "1999-05" }), item(2, { title: "2011-08-04", released: "2011-08-04" })];
  assert.deepEqual(titles(sortShelf(released, (entry) => entry, { key: "released", direction: "asc" })), ["1999-05", "2011", "2011-08-04"]);
  // The default keeps the server's order and never reorders.
  assert.deepEqual(titles(sortShelf([...items].reverse(), (entry) => entry, DEFAULT_SORT)), ["never", "old", "new", "old too"]);
});

test("search: every word somewhere in title, author or series, ignoring case and accents", () => {
  const book = ["The Lantern Road", "Ada Quíll", "Sea Breeze Cove"];
  assert.equal(matchesSearch("", book), true);
  assert.equal(matchesSearch("lantern", book), true);
  assert.equal(matchesSearch("QUILL lantern", book), true);
  assert.equal(matchesSearch("breeze", book), true);
  assert.equal(matchesSearch("lantern orchard", book), false);
  assert.equal(matchesSearch("  road  ", book), true);
});

test("publication dates: whole, month or year; placeholders and nonsense refused", () => {
  const now = new Date("2026-11-16T00:00:00Z");
  assert.equal(publicationDate("2011-08-04T00:00:00+00:00", now), "2011-08-04");
  assert.equal(publicationDate("2011-08", now), "2011-08");
  assert.equal(publicationDate("1954", now), "1954");
  assert.equal(publicationDate("2011-13-40", now), "2011");
  assert.equal(publicationDate("2011-02-00", now), "2011-02");
  assert.equal(publicationDate("0101-01-01T00:00:00+00:00", now), null);
  assert.equal(publicationDate("3000-01-01", now), null);
  assert.equal(publicationDate("August 2011", now), null);
  assert.equal(publicationDate(null, now), null);
});

const chapters = [1, 2].map((n) => ({ file: `c${n}.xhtml`, title: `Chapter ${n}`, body: `<h1>Chapter ${n}</h1>${filler(`d${n}w`, 4)}` }));

test("EPUB: the publication date and the author's file-as name are read", () => {
  // EPUB 2: an original-publication event wins over the edition's publication and a modification.
  const epub2 = importEpub(
    makeEpub({
      title: "Dated",
      authors: ["Ursula K. Le Guin"],
      creatorAttributes: 'opf:file-as="Le Guin, Ursula K."',
      metadataExtra:
        '<dc:date opf:event="modification">2020-05-05</dc:date><dc:date opf:event="publication">2012-09-11</dc:date><dc:date opf:event="original-publication">1968</dc:date>',
      chapters,
    }),
  );
  assert.equal(epub2.metadata.published, "1968");
  assert.equal(epub2.metadata.authorSort, "Le Guin, Ursula K.");
  // EPUB 3: a plain date, and the file-as name as a refinement.
  const epub3 = importEpub(
    makeEpub({
      title: "Dated 3",
      authors: ["Brandon Sanderson"],
      creatorAttributes: 'id="cre"',
      metadataExtra: '<dc:date>2010-08-31T04:00:00+00:00</dc:date><meta refines="#cre" property="file-as">Sanderson, Brandon</meta>',
      chapters,
    }),
  );
  assert.equal(epub3.metadata.published, "2010-08-31");
  assert.equal(epub3.metadata.authorSort, "Sanderson, Brandon");
  // EPUB 3's dcterms:issued when there is no dc:date.
  const issued = importEpub(makeEpub({ title: "Issued", metadataExtra: '<meta property="dcterms:issued">1999-04</meta>', chapters }));
  assert.equal(issued.metadata.published, "1999-04");
  // Calibre's "unknown" placeholder is no date.
  const unknown = importEpub(makeEpub({ title: "Undated", metadataExtra: "<dc:date>0101-01-01T00:00:00+00:00</dc:date>", chapters }));
  assert.equal(unknown.metadata.published, null);
  assert.equal(unknown.metadata.authorSort, null);
});

test("Kindle: the publishing date (EXTH 106) is read", () => {
  const html = `<html><body><h1>One</h1>${filler("k", 3)}<mbp:pagebreak/><h1>Two</h1>${filler("m", 3)}</body></html>`;
  assert.equal(importMobi(makeMobi({ html, published: "2005-03-01T08:00:00+00:00" }), "x.mobi").metadata.published, "2005-03-01");
  assert.equal(importMobi(makeMobi({ html }), "x.mobi").metadata.published, null);
});
