import assert from "node:assert/strict";
import { test } from "node:test";
import { hydraDownloadId, hydraDownloadUrl, parseHydraReleases, sabQueueStatus } from "../src/lib/usenet.ts";

const hydra = new URL("http://nzbhydra2:5076/hydra/");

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
  ];
  const result = parseHydraReleases({ channel: { response: {}, item: rows } }, hydra);
  assert.deepEqual(result, [
    { title: "Title (EPUB)", format: "EPUB", size: 2_000_000, downloadId: "2" },
    { title: "Title (EPUB)", format: "EPUB", size: 4_000_000, downloadId: "4" },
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
