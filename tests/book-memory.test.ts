import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHILD_LIMITS } from "../src/lib/books/child.ts";
import { filler, makeEpub } from "./fixtures/epub-builder.ts";

const MEASURE = path.resolve(import.meta.dirname, "fixtures/measure-import.ts");

function measure(file: string) {
  const run = spawnSync(process.execPath, [`--max-old-space-size=${CHILD_LIMITS.heapMb}`, MEASURE, file], { encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as { ok: boolean; chapters: number; code: string | null; maxRssKb: number };
}

test("the importer's peak memory on a book near the size limits stays well inside the container", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-memory-"));
  // About 3 MB of text in 60 chapters, plus 40 MB of incompressible "images" that are never read.
  const images = Array.from({ length: 4 }, (_, index) => ({ name: `OEBPS/img${index}.jpg`, data: randomBytes(10_000_000), method: 0 }));
  const big = makeEpub({
    title: "Big",
    chapters: Array.from({ length: 60 }, (_, index) => ({ file: `c${index}.xhtml`, title: `Chapter ${index + 1}`, body: `<h1>Chapter ${index + 1}</h1>${filler(`b${index}w`, 120, 70)}` })),
    extraFiles: images,
  });
  const file = path.join(dir, "big.epub");
  writeFileSync(file, big);
  const result = measure(file);
  assert.equal(result.ok, true, String(result.code));
  assert.equal(result.chapters, 60);
  const mb = result.maxRssKb / 1024;
  process.stdout.write(`importer peak RSS: ${mb.toFixed(0)} MB for a ${(big.length / 1e6).toFixed(0)} MB file\n`);
  assert.ok(mb < 300, `peak RSS ${mb.toFixed(0)} MB`);
});

/** An omnibus of about `mb` MB of text in 300 parts (highly compressible, like real text). */
function omnibus(dir: string, mb: number): string {
  const per = Math.round((mb * 1e6) / 300 / 450);
  const file = path.join(dir, `omnibus-${mb}.epub`);
  writeFileSync(
    file,
    makeEpub({
      title: "Omnibus",
      chapters: Array.from({ length: 300 }, (_, index) => ({ file: `c${index}.xhtml`, title: `Chapter ${index + 1}`, body: `<h1>Chapter ${index + 1}</h1>${filler(`o${index}w`, per, 70)}` })),
    }),
  );
  return file;
}

test("a large omnibus near the per-book limit imports within memory; a bigger one is refused plainly", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-omnibus-"));
  const near = measure(omnibus(dir, 11));
  assert.equal(near.ok, true, String(near.code));
  const mb = near.maxRssKb / 1024;
  process.stdout.write(`importer peak RSS: ${mb.toFixed(0)} MB for about 11 MB of text\n`);
  assert.ok(mb < 320, `peak RSS ${mb.toFixed(0)} MB`);
  const over = measure(omnibus(dir, 14));
  assert.deepEqual([over.ok, over.code], [false, "too_large"]);
});
