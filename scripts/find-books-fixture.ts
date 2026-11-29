// Local Newznab and SABnzbd fixtures. No live provider is used by browser tests.
import { once } from "node:events";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { hardcoverFixture } from "./hardcover-fixture.ts";
import { makeEpub } from "../tests/fixtures/epub-builder.ts";

export async function findBooksFixture() {
  const queued: string[] = [];
  let base = "";
  let stalledCatalog = false;
  let catalogRetryAt = 0;
  const work = mkdtempSync(path.join(tmpdir(), "firelight-book-search-"));
  const downloads = path.join(work, "downloads");
  mkdirSync(path.join(downloads, "jobs"), { recursive: true });
  mkdirSync(path.join(downloads, "inbox"));
  function complete(kind: "jobs" | "inbox", folder: string, title: string) {
    const dir = path.join(downloads, kind, folder);
    mkdirSync(dir);
    const file = path.join(dir, title + ".epub");
    writeFileSync(file, makeEpub({ title, identifiers: [], chapters: [{
      file: "ch1.xhtml", title: "First chapter", body: "<p>The reader found the book waiting on the shelf.</p>",
    }] }));
    const stamp = new Date(Date.now() - 180_000);
    utimesSync(file, stamp, stamp);
    utimesSync(dir, stamp, stamp);
  }
  complete("inbox", "Direct Hydra release", "A Download from Hydra");
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    const reply = (data: unknown, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (req.method === "GET" && url.pathname === "/hydra/api" &&
        url.searchParams.get("apikey") === "fixture-hydra" && url.searchParams.get("cat") === "7020,8010") {
      const query = url.searchParams.get("q");
      if (query === "Unavailable") return reply({ error: "private upstream response" }, 503);
      const rows = [
        ["Lantern Tales (MOBI)", "no-space", 890_000],
        ["Lantern Tales (EPUB)", "success", 1_430_000],
        ["Lantern Tales (EPUB)", "duplicate", 1_430_000],
        ["Lantern Tales Audiobook", "discard", 8_200_000],
      ] as const;
      const matches = query === "Lantern" ? rows
        : query === "The Lantern Sequel Ada Quill" ? [["The Lantern Sequel (EPUB)", "sequel", 800_000]] as const
        : query === "A Quiet Harbour Ada Quill" ? [["A Quiet Harbour (EPUB)", "similar", 800_000]] as const
        : query === "The Midnight Orchard Ada Quill" ? [["The Midnight Orchard (EPUB)", "recent", 900_000]] as const
        : query === "Destination Private" ? [["Destination Private (EPUB)", "routing-private", 900_000]] as const
        : query === "Destination Shared" ? [["Destination Shared (EPUB)", "routing-shared", 900_000]] as const
        : [];
      const item = matches.map(([title, id, size]) => ({
        title,
        link: `https://host-from-hydra.invalid/hydra/getnzb/api/${id}?apikey=untrusted`,
        attr: [{ attributes: { name: "size", value: String(size) } }],
      }));
      return reply({ channel: { response: { attributes: { total: String(item.length) } }, item } });
    }
    if (req.method === "POST" && url.pathname === "/hardcover") {
      if (req.headers.authorization !== "Bearer fixture-catalog") return reply({ error: "Unrecognized fixture token" }, 401);
      let body = "";
      for await (const part of req) body += part;
      const request = JSON.parse(body);
      if (request.variables?.text === "Stalled catalog" && !stalledCatalog) {
        stalledCatalog = true;
        return;
      }
      if (request.variables?.text === "Busy catalog") {
        catalogRetryAt ||= Date.now() + 1_000;
        if (Date.now() < catalogRetryAt) return res.writeHead(429, { "Retry-After": "1" }).end();
      }
      return reply(hardcoverFixture(request));
    }
    if (req.method === "POST" && url.pathname === "/sab/api") {
      let body = "";
      for await (const part of req) body += part;
      const form = new URLSearchParams(body);
      if (form.get("mode") === "auth") {
        const key = form.get("key");
        return reply({ auth: key === "fixture-sab" ? "nzbkey" : key === "fixture-full-sab" ? "apikey" : "badkey" });
      }
      if (form.get("apikey") !== "fixture-sab" || form.get("mode") !== "addurl" ||
          form.get("cat") !== "firelight" || form.has("priority")) return reply({ status: false });
      const folder = form.get("nzbname");
      if (!folder || !/^firelight-[a-f0-9-]{36}$/.test(folder)) return reply({ status: false });
      const release = new URL(form.get("name") ?? "/", base);
      if (release.origin !== new URL(base).origin || release.searchParams.toString() !== "apikey=fixture-hydra") {
        return reply({ status: false });
      }
      const id = release.pathname.match(/^\/hydra\/getnzb\/api\/([a-z-]+)$/)?.[1];
      if (!id) return reply({ status: false });
      queued.push(id);
      if (id.startsWith("routing-")) {
        complete("jobs", folder + ".1", "A Routed Book");
        return reply({ status: true, nzo_ids: ["SABnzbd_demo_" + id] });
      }
      return reply(id === "success" || id === "recent" ? { status: true, nzo_ids: ["SABnzbd_nzo_test"] } : { status: false });
    }
    reply({ error: "not found" }, 404);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Book search fixture needs a TCP address");
  base = `http://127.0.0.1:${address.port}`;
  const hydra = path.join(work, "hydra-key");
  const sab = path.join(work, "sab-key");
  const hardcover = path.join(work, "hardcover-token");
  writeFileSync(hydra, "fixture-hydra");
  writeFileSync(sab, "fixture-sab");
  writeFileSync(hardcover, "fixture-catalog");
  return {
    env: {
      FIRELIGHT_BOOK_SEARCH_HYDRA_URL: base + "/hydra/",
      FIRELIGHT_BOOK_SEARCH_SAB_URL: base + "/sab/",
      FIRELIGHT_BOOK_SEARCH_HYDRA_KEY_FILE: hydra,
      FIRELIGHT_BOOK_SEARCH_SAB_NZB_KEY_FILE: sab,
      FIRELIGHT_BOOK_DOWNLOADS_DIR: downloads,
      FIRELIGHT_HARDCOVER_TOKEN_FILE: hardcover,
      FIRELIGHT_HARDCOVER_FIXTURE_URL: base + "/hardcover",
    },
    queued,
  };
}
