// End-to-end test server: the built app on :3100 behind a small proxy on :3200
// that does what a trusted authentication proxy do in production (drop any client-sent
// Remote-* headers, then add the signed-in user). A control port (:3201)
// lets tests take the server "offline" and advance the sample library.
//   POST /offline   every request to :3200 now fails at the connection
//   POST /online    back to normal
//   POST /auth/expire or /auth/restore   require or restore sign-in
//   POST /stage/1   reset the sample library
//   POST /stage/2   the sample library gains a chapter and revises one
//   POST /user/<name>   the proxy signs requests in as <name> (empty: nobody)
//   POST /grant/<user>/<source>, /revoke/<user>/<source>, /disable/<user>,
//        /enable/<user>   the admin command (src/lib/accounts/cli.ts)
//
// With E2E_BOOKS=1 (Playwright's second server: app :3300, proxy :3400,
// control :3401) the book-files source is on too, with fixture books:
//   POST /books/upgrade   the downloader replaces The Lantern Keeper with a new edition
//   POST /books/remove    the downloader deletes "Alone"
//   GET /books/exists/<path>   204 if that file or folder is in the books folder, else 404
// Its "_Usenet" folder is writable: an admin may delete book files there.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { run as admin } from "../src/lib/accounts/cli.ts";
import { openDatabase } from "../src/lib/db/database.ts";
import { removeAlone, upgradeKeeper, writeBookFixtures, writeCollectionFixtures } from "./book-fixtures.ts";
import { findBooksFixture } from "./find-books-fixture.ts";
import { startStandalone, waitForHealth } from "./standalone.ts";

const BOOKS = process.env.E2E_BOOKS === "1";
const APP = BOOKS ? 3300 : 3100;
const PROXY = Number(process.env.E2E_PORT ?? (BOOKS ? 3400 : 3200));
const CONTROL = PROXY + 1;
const bookSearch = await findBooksFixture();
const { server, stageFile, booksDir, work } = startStandalone(APP, {
  FIRELIGHT_REFRESH_FLOOR_SECONDS: "0",
  FIRELIGHT_HARDCOVER_FIXTURE_URL: bookSearch.env.FIRELIGHT_HARDCOVER_FIXTURE_URL,
  ...(BOOKS
    ? {
        FIRELIGHT_SOURCES: "fixture,bookfiles",
        FIRELIGHT_ALLOWED_USERS: "test-owner,reader-two,catalog-request-reader,another-catalog-reader",
        FIRELIGHT_BOOKS_SETTLE_SECONDS: "0",
        // A removed file's book leaves the library at once, to test devices keeping it.
        FIRELIGHT_BOOKS_MISSING_DAYS: "0",
        FIRELIGHT_BOOKS_WRITABLE: "_Usenet",
        ...bookSearch.env,
      }
    : {}),
});
if (BOOKS) writeBookFixtures(booksDir);
let offline = false;
let signInExpired = false;
let user = "test-owner";

await waitForHealth(`http://127.0.0.1:${APP}`);

http
  .createServer((req, res) => {
    if (offline) {
      req.socket.destroy();
      return;
    }
    if (signInExpired) {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/" && url.searchParams.has("sign-in")) {
        // The test portal completes sign-in for an explicit navigation.
        signInExpired = false;
      } else if (url.pathname === "/" || url.pathname.startsWith("/api/")) {
        res.writeHead(303, { Location: "/fixture-sign-in" }).end();
        return;
      }
    }
    const headers = { ...req.headers };
    for (const name of Object.keys(headers)) if (name.toLowerCase().startsWith("remote-")) delete headers[name];
    if (user) headers["remote-user"] = user;
    const upstream = http.request(
      { host: "127.0.0.1", port: APP, method: req.method, path: req.url, headers },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(502).end();
    });
    req.pipe(upstream);
  })
  .listen(PROXY, "127.0.0.1");

http
  .createServer((req, res) => {
    if (req.method === "POST" && req.url === "/offline") offline = true;
    else if (req.method === "POST" && req.url === "/online") offline = false;
    else if (req.method === "POST" && req.url === "/auth/expire") signInExpired = true;
    else if (req.method === "POST" && req.url === "/auth/restore") signInExpired = false;
    else if (req.method === "POST" && (req.url === "/stage/1" || req.url === "/stage/2")) writeFileSync(stageFile, req.url.at(-1)!);
    else if (BOOKS && req.method === "POST" && req.url === "/books/upgrade") upgradeKeeper(booksDir);
    else if (BOOKS && req.method === "POST" && req.url === "/books/remove") removeAlone(booksDir);
    else if (BOOKS && req.method === "POST" && req.url === "/books/collections") writeCollectionFixtures(booksDir);
    else if (BOOKS && req.method === "GET" && req.url === "/books/queued") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(bookSearch.queued));
      return;
    }
    else if (BOOKS && req.method === "GET" && req.url === "/audiobooks/queued") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(bookSearch.queuedAudio));
      return;
    }
    else if (BOOKS && req.method === "GET" && req.url === "/books/queries") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(bookSearch.queries));
      return;
    }
    else if (!BOOKS && req.method === "GET" && req.url === "/book-search/fixture") {
      const { FIRELIGHT_BOOK_SEARCH_HYDRA_URL: hydraUrl, FIRELIGHT_BOOK_SEARCH_SAB_URL: sabUrl } = bookSearch.env;
      const file = path.join(work, "data", "book-search.enc");
      const envelope = existsSync(file) ? readFileSync(file, "utf8") : null;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        hydraUrl, sabUrl,
        storage: envelope ? {
          digest: createHash("sha256").update(envelope).digest("hex"),
          encrypted: envelope.startsWith("1.") && !envelope.includes("fixture-hydra") && !envelope.includes("fixture-sab"),
        } : null,
        queued: bookSearch.queued.length,
      }));
      return;
    }
    else if (!BOOKS && req.method === "GET" && req.url === "/hardcover/storage") {
      const file = path.join(work, "data", "hardcover-catalog.enc");
      const envelope = existsSync(file) ? readFileSync(file, "utf8") : null;
      const storage = envelope ? {
        digest: createHash("sha256").update(envelope).digest("hex"),
        encrypted: envelope.startsWith("1.") && !envelope.includes("fixture-catalog"),
      } : null;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(storage));
      return;
    }
    else if (BOOKS && req.method === "GET" && req.url?.startsWith("/books/exists/")) {
      const rel = decodeURIComponent(req.url.slice("/books/exists/".length));
      res.writeHead(existsSync(path.join(booksDir, ...rel.split("/"))) ? 204 : 404).end();
      return;
    }
    else if (req.method === "POST" && req.url?.startsWith("/user/")) user = decodeURIComponent(req.url.slice("/user/".length));
    else if (req.method === "POST" && /^\/(grant|revoke|disable|enable)\//.test(req.url ?? "")) {
      const db = openDatabase(path.join(work, "data", "firelight.sqlite3"), path.join(process.cwd(), "db", "migrations"));
      try {
        admin(db, (req.url ?? "").slice(1).split("/").map(decodeURIComponent), () => undefined);
      } catch (error) {
        res.writeHead(400).end((error as Error).message);
        return;
      } finally {
        db.close();
      }
    } else {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(204).end();
  })
  .listen(CONTROL, "127.0.0.1");

process.stdout.write(`E2E proxy on http://127.0.0.1:${PROXY}, control on ${CONTROL}${BOOKS ? " (book files)" : ""}\n`);
const stop = () => {
  server.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
