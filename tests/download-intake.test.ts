import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { downloadJobId, intakeFolders, intakeOverlaps, readyIntakeBooks } from "../src/lib/books/download-intake.ts";

const id = "64bcf151-6a37-46dd-852f-e7e26538e36a";
test("SAB folder matching requires a complete FireLight job token", () => {
  assert.equal(downloadJobId("firelight-" + id), id);
  assert.equal(downloadJobId("firelight-" + id + ".3"), id);
  for (const name of ["firelight-" + id + "-other", "_FAILED_firelight-" + id, "book-" + id, "../firelight-" + id]) {
    assert.equal(downloadJobId(name), null);
  }
});

test("intake and linked or managed directories must be disjoint", () => {
  const base = path.resolve("app");
  const books = path.join(base, "books");
  assert.equal(intakeOverlaps(path.join(books, "intake"), [books]), true);
  assert.equal(intakeOverlaps(base, [books]), true);
  assert.equal(intakeOverlaps(path.join(base, "books-inbox"), [books]), false);
});

test("intake waits for settled files and ignores unpacking directories and linked files", async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "firelight-intake-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const finished = path.join(root, "Finished");
  const book = path.join(finished, "Book.epub");
  await mkdir(finished);
  await mkdir(path.join(root, "_UNPACK_Finished"));
  await mkdir(path.join(root, "_FAILED_Finished"));
  await writeFile(book, "ebook bytes");
  await writeFile(path.join(finished, "Book.nfo"), "sidecar");
  if (process.platform !== "win32") await symlink(book, path.join(finished, "symlink.epub"));
  assert.deepEqual(await Array.fromAsync(intakeFolders(root)), ["Finished"]);
  assert.equal(await readyIntakeBooks(root, "Finished"), null);
  const mature = new Date(Date.now() - 180_000);
  await utimes(finished, mature, mature);
  assert.equal(await readyIntakeBooks(root, "Finished"), null);
  await utimes(book, mature, mature);
  assert.equal(await readyIntakeBooks(root, ".."), null);
  assert.deepEqual((await readyIntakeBooks(root, "Finished"))?.map(entry => entry.name), ["Book.epub"]);
});
