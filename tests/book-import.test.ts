import assert from "node:assert/strict";
import { test } from "node:test";
import { coverThumbnail } from "../src/lib/books/cover.ts";
import { importEpub, resolvePath } from "../src/lib/books/epub.ts";
import { BookError } from "../src/lib/books/errors.ts";
import { importText, namesFromFile } from "../src/lib/books/txt.ts";
import { importMobi } from "../src/lib/books/mobi.ts";
import { tokenize, decodeEntities } from "../src/lib/books/xml.ts";
import { ZipReader } from "../src/lib/books/zip.ts";
import { decodeBlocks } from "../src/lib/text/blocks.ts";
import { filler, makeEpub, makeZip } from "./fixtures/epub-builder.ts";
import { FIXTURE_COVER } from "./fixtures/cover.ts";
import { makeMobi } from "./fixtures/mobi-builder.ts";

function refused(work: () => unknown, code: string) {
  assert.throws(work, (error: unknown) => error instanceof BookError && error.code === code);
}

const chapters = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    file: `ch${index + 1}.xhtml`,
    title: `Chapter ${index + 1}`,
    body: `<h1>Chapter ${index + 1}</h1>${filler(`c${index + 1}w`, 6)}`,
  }));

test("an EPUB 3 book: metadata, chapters from the nav, text and formatting", () => {
  const book = importEpub(
    makeEpub({
      title: "The Lantern Keeper",
      authors: ["Ada Quill"],
      series: "Harbour Tales",
      seriesIndex: 2,
      identifiers: [{ value: "978-0-306-40615-7" }, { value: "urn:uuid:3f1a8c52-1b7e-4d1a-9c55-0a1b2c3d4e5f" }],
      chapters: [
        ...chapters(2),
        {
          file: "ch3.xhtml",
          title: "Chapter 3",
          body: `<h2>Chapter 3</h2><p>She said <i>never</i> and <b>meant</b> it.</p><p>* * *</p><blockquote><p>A quoted line.</p></blockquote><p>Line one<br/>Line two</p><hr/><p class="x" onclick="alert(1)">After the break &amp; &mdash; done.</p>`,
        },
      ],
    }),
  );
  assert.equal(book.metadata.title, "The Lantern Keeper");
  assert.deepEqual(book.metadata.authors, ["Ada Quill"]);
  assert.equal(book.metadata.series, "Harbour Tales");
  assert.equal(book.metadata.seriesIndex, 2);
  assert.equal(book.chapters.length, 3);
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2", "Chapter 3"]);
  const blocks = decodeBlocks(book.chapters[2].text);
  const shown = blocks.map((block) => (block.kind === "break" ? "---" : `${block.style ?? "p"}:${block.text}`));
  assert.deepEqual(shown, [
    "h2:Chapter 3",
    "p:She said never and meant it.",
    "---",
    "quote:A quoted line.",
    "line:Line one",
    "line:Line two",
    "---",
    "p:After the break & — done.",
  ]);
  const said = blocks[1];
  assert.ok(said.kind === "paragraph" && said.spans.some((span) => span.text === "never" && span.em));
  assert.ok(said.kind === "paragraph" && said.spans.some((span) => span.text === "meant" && span.strong));
  // The page's <title> and <style> never become text.
  assert.ok(!book.chapters.some((chapter) => chapter.text.includes("color:red")));
});

test("EPUB 2 with an NCX and a series from an EPUB 3 collection", () => {
  const book = importEpub(makeEpub({ title: "Two", toc: "ncx", series: "Cycle", seriesIndex: 1.5, collection: true, chapters: chapters(3) }));
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2", "Chapter 3"]);
  assert.equal(book.metadata.series, "Cycle");
  assert.equal(book.metadata.seriesIndex, 1.5);
});

test("EPUB 2, EPUB 3 and Kindle use the embedded cover declared by the book", async () => {
  for (const declaration of ["epub2", "epub3"] as const) {
    const epub = importEpub(makeEpub({ chapters: chapters(2), cover: { declaration, bytes: FIXTURE_COVER } }));
    assert.deepEqual(epub.coverImage, FIXTURE_COVER);
    assert.equal(epub.chapters.length, 2);
  }
  const mobi = importMobi(makeMobi({ html: filler("test", 6), cover: FIXTURE_COVER }), "Fixture.mobi");
  assert.deepEqual(mobi.coverImage, FIXTURE_COVER);
  const thumbnail = await coverThumbnail(mobi.coverImage);
  assert.ok(thumbnail);
  assert.deepEqual(Buffer.from(thumbnail, "base64").subarray(0, 3), Buffer.from([255, 216, 255]));
});

test("unsafe or damaged cover art leaves an EPUB readable", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/image.png"/></svg>');
  const epub = importEpub(makeEpub({ chapters: chapters(2), cover: { bytes: svg } }));
  assert.equal(epub.coverImage, undefined);
  assert.equal(epub.chapters.length, 2);
  assert.equal(await coverThumbnail(FIXTURE_COVER.subarray(0, 16)), undefined);
});

test("front matter: a cover page is dropped, real front matter kept, the book opens at its body", () => {
  const book = importEpub(
    makeEpub({
      title: "Front",
      chapters: [
        { file: "cover.xhtml", body: `<div><img src="cover.jpg" alt="cover"/></div>`, inToc: false },
        { file: "copyright.xhtml", body: `<h1>Copyright</h1>${filler("legal", 3)}`, inToc: false },
        ...chapters(2),
      ],
    }),
  );
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Copyright", "Chapter 1", "Chapter 2"]);
  assert.equal(book.startChapter, 2);
});

test("landmarks choose where a new reader starts", () => {
  const book = importEpub(makeEpub({ title: "L", chapters: chapters(3), bodymatter: "ch2.xhtml" }));
  assert.equal(book.startChapter, 2);
});

test("table-of-contents targets inside one file split it; out-of-order and duplicate targets are tidied", () => {
  const body = `<h1 id="a">One</h1>${filler("one", 3)}<h1 id="b">Two</h1>${filler("two", 3)}<h1 id="c">Three</h1>${filler("three", 3)}`;
  const book = importEpub(
    makeEpub({
      title: "Split",
      chapters: [{ file: "all.xhtml", body, inToc: false }],
      tocExtra: [
        { href: "all.xhtml#c", title: "Three" },
        { href: "all.xhtml#a", title: "One" },
        { href: "all.xhtml#b", title: "Two" },
        { href: "all.xhtml#b", title: "Two again" },
      ],
    }),
  );
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["One", "Two", "Three"]);
  // No text lost or doubled.
  const all = book.chapters.flatMap((chapter) => decodeBlocks(chapter.text)).filter((block) => block.kind === "paragraph");
  assert.equal(all.length, 12);
});

test("non-linear spine items come after the reading order", () => {
  const book = importEpub(
    makeEpub({
      title: "Notes",
      chapters: [
        { file: "notes.xhtml", title: "Notes", body: `<h1>Notes</h1>${filler("note", 3)}`, linear: false },
        ...chapters(2),
      ],
    }),
  );
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2", "Notes"]);
});

test("a book without a table of contents: one chapter per file, short files joined", () => {
  const book = importEpub(
    makeEpub({
      title: "Plain",
      toc: "none",
      chapters: [
        { file: "a.xhtml", body: `<p>Tiny.</p>` },
        { file: "b.xhtml", body: filler("bee", 4) },
        { file: "c.xhtml", body: filler("sea", 4) },
      ],
    }),
  );
  assert.equal(book.chapters.length, 2);
  assert.match(decodeBlocks(book.chapters[0].text)[0].kind === "paragraph" ? (decodeBlocks(book.chapters[0].text)[0] as { text: string }).text : "", /Tiny/);
});

test("a very long chapter is split into parts; one enormous paragraph still imports", () => {
  const long = importEpub(makeEpub({ title: "Long", chapters: [{ file: "x.xhtml", title: "Endless", body: filler("w", 450) }] }));
  assert.ok(long.chapters.length >= 2);
  assert.equal(long.chapters[1].title, "Endless (2)");
  const huge = importEpub(makeEpub({ title: "Huge", chapters: [{ file: "x.xhtml", title: "One", body: `<p>${"word ".repeat(30_000)}</p>` }] }));
  assert.equal(huge.chapters.length, 1);
  assert.ok(huge.chapters[0].words >= 30_000);
});

test("a paragraph with very many formatting changes keeps all its text", () => {
  const body = `<p>${Array.from({ length: 1500 }, (_, index) => `<i>i${index}</i> p${index} `).join("")}</p>`;
  const book = importEpub(makeEpub({ title: "Spans", chapters: [{ file: "s.xhtml", title: "S", body }] }));
  const [block] = decodeBlocks(book.chapters[0].text);
  assert.ok(block.kind === "paragraph" && block.text.includes("i1499") && block.text.endsWith("p1499"));
});

test("hostile content: scripts, styles, svg, iframes and event attributes never reach the text", () => {
  const book = importEpub(
    makeEpub({
      title: "Hostile",
      chapters: [
        {
          file: "h.xhtml",
          title: "H",
          body: `<script>window.pwned=1</script><p>Safe <span onmouseover="steal()">words</span>.</p><svg><text>svgtext</text><script>bad()</script></svg><iframe src="https://evil.example/">frame</iframe><object data="x">obj</object><p><a href="javascript:alert(1)">link text</a> <a href="https://example.com/">publisher</a></p><img src="https://evil.example/track.png" alt=""/><form><input value="x"/>formtext</form><noscript>ns</noscript><template><p>tpl</p></template>`,
        },
      ],
    }),
  );
  const text = book.chapters.map((chapter) => chapter.text).join("\n");
  for (const bad of ["pwned", "steal", "svgtext", "bad()", "frame", "obj", "javascript", "evil.example", "formtext", ">ns<", "tpl", "<"]) {
    assert.ok(!text.includes(bad), `"${bad}" leaked`);
  }
  const blocks = decodeBlocks(book.chapters[0].text);
  assert.deepEqual(
    blocks.map((block) => (block.kind === "paragraph" ? block.text : "-")),
    ["Safe words.", "link text publisher"],
  );
});

test("entity bombs and external entities are never expanded", () => {
  const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY xxe SYSTEM "file:///etc/passwd">]><html xmlns="http://www.w3.org/1999/xhtml"><body><p>&lol2; &xxe; ok</p></body></html>`;
  const book = importEpub(makeEpub({ title: "Bomb", chapters: [{ file: "b.xhtml", title: "B", body: "x" }], override: { "OEBPS/b.xhtml": bomb } }));
  const blocks = decodeBlocks(book.chapters[0].text);
  assert.equal(blocks[0].kind === "paragraph" ? blocks[0].text : "", "&lol2; &xxe; ok");
});

test("deep nesting is refused", () => {
  const deep = `${"<div>".repeat(400)}<p>deep</p>${"</div>".repeat(400)}`;
  refused(() => importEpub(makeEpub({ title: "Deep", chapters: [{ file: "d.xhtml", title: "D", body: deep }] })), "too_complex");
});

test("zip bomb: a highly compressed part over the ratio is refused", () => {
  const epub = makeEpub({
    title: "Bomb",
    chapters: [{ file: "z.xhtml", title: "Z", body: "x" }],
    override: { "OEBPS/z.xhtml": `<html><body><p>${"a".repeat(6 * 1024 * 1024)}</p></body></html>` },
  });
  refused(() => importEpub(epub), "zip_bomb");
});

test("a part larger than its header says is refused without inflating it all", () => {
  const files = [
    { name: "mimetype", data: "application/epub+zip", method: 0 },
    { name: "big.xhtml", data: "b".repeat(200_000), declaredSize: 100 },
  ];
  const zip = new ZipReader(makeZip(files));
  refused(() => zip.read("big.xhtml"), "zip_bomb");
});

test("an inflated part over the per-part limit is refused before inflating", () => {
  const zip = new ZipReader(makeZip([{ name: "a.xhtml", data: "x", declaredSize: 9 * 1024 * 1024 }]));
  refused(() => zip.read("a.xhtml"), "too_large");
});

test("damaged archives: truncated directory, disagreeing headers, unknown compression, duplicate names", () => {
  refused(() => new ZipReader(makeZip([{ name: "a", data: "x" }], { truncateCentral: true })), "bad_zip");
  refused(() => new ZipReader(makeZip([{ name: "a", data: "x", localMethod: 0 }])).read("a"), "bad_zip");
  refused(() => new ZipReader(makeZip([{ name: "a", data: "x", method: 12 }])).read("a"), "bad_zip");
  refused(() => new ZipReader(makeZip([{ name: "a", data: "x" }, { name: "a", data: "y" }])), "bad_zip");
  refused(() => new ZipReader(Buffer.from("not a zip at all, just text")), "bad_zip");
});

test("DRM: encrypted parts or an encryption.xml covering content are refused; obfuscated fonts are fine", () => {
  const encryptedEntry = makeEpub({ title: "E", chapters: chapters(1) });
  const zip = new ZipReader(makeZip([{ name: "META-INF/container.xml", data: "x", encrypted: true }]));
  refused(() => zip.text("META-INF/container.xml"), "drm");
  const drm = makeEpub({
    title: "D",
    chapters: chapters(1),
    extraFiles: [{ name: "META-INF/encryption.xml", data: `<encryption><EncryptedData><CipherData><CipherReference URI="OEBPS/ch1.xhtml"/></CipherData></EncryptedData></encryption>` }],
  });
  refused(() => importEpub(drm), "drm");
  const fonts = makeEpub({
    title: "F",
    chapters: chapters(1),
    extraFiles: [{ name: "META-INF/encryption.xml", data: `<encryption><EncryptedData><CipherData><CipherReference URI="OEBPS/fonts/a.otf"/></CipherData></EncryptedData></encryption>` }],
  });
  assert.equal(importEpub(fonts).chapters.length, 1);
  assert.ok(encryptedEntry.length > 0);
});

test("path traversal and outside links in the package are ignored, never read", () => {
  assert.equal(resolvePath("OEBPS/content.opf", "../../etc/passwd"), null);
  assert.equal(resolvePath("OEBPS/content.opf", "/etc/passwd"), null);
  assert.equal(resolvePath("OEBPS/content.opf", "file:///etc/passwd"), null);
  assert.equal(resolvePath("OEBPS/content.opf", "https://evil.example/x.xhtml"), null);
  assert.equal(resolvePath("OEBPS/content.opf", "data:text/html,hi"), null);
  assert.equal(resolvePath("OEBPS/content.opf", "..\\..\\x"), null);
  assert.equal(resolvePath("OEBPS/content.opf", "text/../ch%201.xhtml#f"), "OEBPS/ch 1.xhtml");
  const opfExtra = makeEpub({
    title: "T",
    chapters: chapters(1),
    tocExtra: [{ href: "../../../../etc/passwd", title: "Evil" }, { href: "https://evil.example/", title: "Web" }],
  });
  assert.deepEqual(importEpub(opfExtra).chapters.map((chapter) => chapter.title), ["Chapter 1"]);
});

test("missing container or text is refused plainly", () => {
  refused(() => importEpub(makeZip([{ name: "mimetype", data: "application/epub+zip" }])), "bad_book");
  refused(() => importEpub(makeEpub({ title: "Empty", chapters: [{ file: "e.xhtml", title: "E", body: "<div><img src='a.png' alt=''/></div>" }] })), "no_text");
});

test("the tokenizer decodes entities safely and survives junk", () => {
  assert.equal(decodeEntities("&amp;&lt;&#65;&#x42;&eacute;&Eacute;&nope;&#0;&#xD800;&constructor;"), "&<ABéÉ&nope;��&constructor;");
  const tokens = tokenize(`<p a=1 b='2' c="3" c="dup" d>x < y</p><!-- c --><![CDATA[<raw>]]><?pi?>`);
  assert.deepEqual(tokens[0], { type: "open", name: "p", attrs: Object.assign(Object.create(null), { a: "1", b: "2", c: "3", d: "" }), selfClosing: false });
  assert.deepEqual(tokens.slice(1).map((token) => (token.type === "text" ? token.text : token.type)), ["x < y", "close", "<raw>"]);
});

test("plain text: paragraphs, chapters from headings, names from the file", () => {
  const text = `Chapter 1\n\nThe first paragraph\nwraps here.\n\nSecond one.\n\n***\n\nAfter a break.\n\nChapter 2\n\nMore words.`;
  const book = importText(Buffer.from(text, "utf8"), "/books/Ada Quill/Persuasion/Persuasion - Ada Quill.txt");
  assert.equal(book.metadata.title, "Persuasion");
  assert.deepEqual(book.metadata.authors, ["Ada Quill"]);
  assert.deepEqual(book.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2"]);
  const first = decodeBlocks(book.chapters[0].text).map((block) => (block.kind === "paragraph" ? block.text : "-"));
  assert.deepEqual(first, ["Chapter 1", "The first paragraph wraps here.", "Second one.", "-", "After a break."]);
  assert.deepEqual(namesFromFile("Just A Title.txt"), { title: "Just A Title", author: null });
  // Windows-1252 text is read too.
  const latin = importText(Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x2e]), "x.txt");
  assert.match(latin.chapters[0].text, /Café/);
});

test("stored blocks are validated when read back: anything unexpected becomes plain text", () => {
  assert.equal(decodeBlocks("not json")[0].kind, "paragraph");
  const odd = decodeBlocks(JSON.stringify({ v: 1, b: [["script", [["x", 0]]], ["h1", [["<b>raw</b>", 99]]], ["br"], "junk", ["p", "junk"], ["p", [[5]]]] }));
  assert.deepEqual(
    odd.map((block) => (block.kind === "paragraph" ? `${block.style ?? "p"}:${block.text}` : "-")),
    ["p:x", "h1:<b>raw</b>"],
  );
});
