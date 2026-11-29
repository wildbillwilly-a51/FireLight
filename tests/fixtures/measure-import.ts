// Imports one file in this process and reports the peak memory (RSS) used,
// for tests/book-memory.test.ts. Run with the importer's heap limit.
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { importFile } from "../../src/lib/books/import-file.ts";

const file = process.argv[2];
const stat = statSync(file, { bigint: true });
const result = await importFile({
  path: file,
  root: realpathSync.native(path.dirname(file)),
  format: (process.argv[3] ?? "epub") as "epub",
  size: Number(stat.size),
  mtimeMs: Number(stat.mtimeMs),
  dev: String(stat.dev),
  ino: String(stat.ino),
});
process.stdout.write(JSON.stringify({ ok: result.ok, chapters: result.ok ? result.book.chapters.length : 0, code: result.ok ? null : result.code, maxRssKb: process.resourceUsage().maxRSS }));
