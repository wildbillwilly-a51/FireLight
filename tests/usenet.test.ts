import assert from "node:assert/strict";
import { test } from "node:test";
import { bookReleaseQueries, hydraDownloadId, hydraDownloadUrl, MAX_QUERY, parseHydraReleases, sabQueueStatus } from "../src/lib/usenet.ts";

const hydra = new URL("http://nzbhydra2:5076/hydra/");

test("automatic book queries clean punctuation and retry with the title alone", () => {
  assert.deepEqual(bookReleaseQueries("I,Robot", "Isaac Asimov"), ["I Robot Isaac Asimov", "I Robot"]);
  assert.deepEqual(bookReleaseQueries("The Summer I Turned Pretty", "Jenny Han"), [
    "The Summer I Turned Pretty Jenny Han",
    "The Summer I Turned Pretty",
  ]);
  assert.deepEqual(bookReleaseQueries("The Summer I Turned Pretty: Amazon Exclusive Edition", "Jenny Han"), [
    "The Summer I Turned Pretty Amazon Exclusive Edition Jenny Han",
    "The Summer I Turned Pretty",
  ]);
  assert.deepEqual(bookReleaseQueries("Frankenstein (Illustrated Edition)", ""), [
    "Frankenstein Illustrated Edition", "Frankenstein",
  ]);
  assert.deepEqual(bookReleaseQueries("Star Wars: Thrawn", "Timothy Zahn"), ["Star Wars Thrawn Timothy Zahn", "Star Wars Thrawn"]);
  assert.deepEqual(bookReleaseQueries("  L’Étranger — Édition spéciale ", " "), ["LÉtranger Édition spéciale"]);
  assert.deepEqual(bookReleaseQueries("Ender's Game", "Orson Scott Card"), ["Enders Game Orson Scott Card", "Enders Game"]);
  assert.deepEqual(bookReleaseQueries("...", "Isaac Asimov"), []);
  const longTitle = "Long ".repeat(30);
  const [query, fallback] = bookReleaseQueries(longTitle, "Isaac Asimov");
  assert.equal(query, "Long ".repeat(24).trim());
  assert.ok(query.length <= MAX_QUERY);
  assert.equal(fallback, undefined);
});

test("the NZB link supplies an ID, and only the configured Hydra host and key reach SABnzbd", () => {
  const id = hydraDownloadId("https://different.example/hydra/getnzb/api/-013?a=other", hydra);
  assert.equal(id, "-013");
  assert.equal(hydraDownloadUrl(hydra, id!, "configured").href, "http://nzbhydra2:5076/hydra/getnzb/api/-013?apikey=configured");
  for (const link of [
    "https://different.example/getnzb/api/123",
    "https://different.example/hydra/getnzb/api/a%2Fb",
    "https://different.example/hydra/getnzb/api/..",
    "https://different.example/hydra/getnzb/api/a/../../api/123",
    "ftp://different.example/hydra/getnzb/api/123",
  ]) assert.equal(hydraDownloadId(link, hydra), null);
});

test("Newznab results favor EPUB, merge identical releases and retain different editions", () => {
  const row = (title: string, id: string, size: string) => ({
    title,
    link: `http://nzbhydra2:5076/hydra/getnzb/api/${id}?apikey=private`,
    attr: [{ attributes: { name: "size", value: size } }],
  });
  const rows = [
    row("Title (MOBI)", "1", "2500000"),
    row("Title (EPUB)", "2", "2000000"),
    row("Title (EPUB)", "3", "2000000"),
    row("Title (EPUB)", "4", "4000000"),
    row("Title audiobook", "5", "16000000"),
    row("Title.cbz", "6", "16000000"),
    row("Title by Author", "7", "oops"),
    row("Title.S01E01.1080p", "8", "1200000000"),
    row("Title_S01E01E02", "9", "1200000000"),
    row("Title.S01.1080p.WEB-DL", "10", "1200000000"),
    row("Title.2004.1080p.BluRay.x264", "11", "1200000000"),
    row("Title 1080p (EPUB)", "12", "1000000"),
  ];
  const result = parseHydraReleases({ channel: { response: {}, item: rows } }, hydra);
  assert.deepEqual(result, [
    { title: "Title (EPUB)", format: "EPUB", size: 2_000_000, downloadId: "2" },
    { title: "Title (EPUB)", format: "EPUB", size: 4_000_000, downloadId: "4" },
    { title: "Title 1080p (EPUB)", format: "EPUB", size: 1_000_000, downloadId: "12" },
    { title: "Title (MOBI)", format: "MOBI", size: 2_500_000, downloadId: "1" },
    { title: "Title by Author", format: null, size: null, downloadId: "7" },
  ]);
  assert.deepEqual(parseHydraReleases({ channel: { response: {} } }, hydra), []);
  assert.throws(() => parseHydraReleases({ error: {} }, hydra));
  assert.throws(() => parseHydraReleases({ channel: { response: {}, item: [{ title: "Book", link: "/wrong/path" }] } }, hydra));
});

test("only a positive SABnzbd queue receipt is sent", () => {
  assert.equal(sabQueueStatus({ status: true, nzo_ids: ["job"] }), "sent");
  assert.equal(sabQueueStatus({ status: false }), "rejected");
  assert.equal(sabQueueStatus({ status: true, nzo_ids: [] }), "unknown");
  assert.equal(sabQueueStatus(null), "unknown");
});

test("M4B releases use audiobook results and size limits without affecting ebook search", () => {
  const rows = ["A Book Audiobook (M4B)", "A Book (MP3)", "A Book (M4B + FLAC)", "A Book (EPUB)", "Large (M4B)"]
    .map((title, index) => ({
      title, link: "https://indexer.invalid/hydra/getnzb/api/file-" + index,
      attr: [{ attributes: { name: "size", value: index === 4 ? "8000000000" : "1000000" } }],
    }));
  const result = { channel: { response: {}, item: rows } };
  assert.deepEqual(parseHydraReleases(result, hydra, "audiobook").map(row => row.format), ["M4B"]);
  assert.deepEqual(parseHydraReleases(result, hydra).map(row => row.format), ["EPUB"]);
});
