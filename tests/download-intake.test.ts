import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { audiobookJobId } from "../src/lib/audiobook-downloads.ts";
import { downloadJobId, intakeFolders, intakeOverlaps, readyIntakeAudiobooks, readyIntakeBooks } from "../src/lib/books/download-intake.ts";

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

test("audiobook completion folders and supported files stay separate from ebook intake", async t => {
  assert.deepEqual(audiobookJobId("firelight-audio-" + id + ".1"), { id, failed: false });
  assert.deepEqual(audiobookJobId("_FAILED_firelight-audio-" + id), { id, failed: true });
  assert.equal(audiobookJobId("_UNPACK_firelight-audio-" + id), null);
  assert.equal(audiobookJobId("firelight-" + id), null);
  assert.equal(downloadJobId("firelight-audio-" + id), null);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "firelight-audio-intake-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = "firelight-audio-" + id;
  const dir = path.join(root, name);
  await mkdir(dir);
  const stamp = new Date(Date.now() - 180_000);
  for (const name of ["One.m4b", "Two.M4B", "Extra.mp3", "Extra.epub"]) {
    const file = path.join(dir, name);
    await writeFile(file, "fixture");
    await utimes(file, stamp, stamp);
  }
  await utimes(dir, stamp, stamp);
  assert.deepEqual((await readyIntakeAudiobooks(root, name))?.map(item => item.name), ["One.m4b", "Two.M4B"]);
  assert.deepEqual((await readyIntakeBooks(root, name))?.map(item => item.name), ["Extra.epub"]);
  const invalid = path.join(dir, "Empty.m4b");
  await writeFile(invalid, "");
  await utimes(invalid, stamp, stamp);
  await utimes(dir, stamp, stamp);
  assert.deepEqual(await readyIntakeAudiobooks(root, name), []);
});
