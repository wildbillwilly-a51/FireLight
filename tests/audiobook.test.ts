import assert from "node:assert/strict";
import { test } from "node:test";
import { listeningPlace, mediaRange, newerPlace } from "../src/lib/audiobook.ts";

test("the audiobook handles single byte ranges and rejects unsatisfiable requests", () => {
  assert.equal(mediaRange(null, 100), null);
  assert.deepEqual(mediaRange("bytes=0-1", 100), { start: 0, end: 1 });
  assert.deepEqual(mediaRange("bytes=89-", 100), { start: 89, end: 99 });
  assert.deepEqual(mediaRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(mediaRange("bytes=95-999", 100), { start: 95, end: 99 });
  for (const value of ["bytes=100-", "bytes=-0", "bytes=10-9", "bytes=0-1,5-6", "bytes=-"]) {
    assert.equal(mediaRange(value, 100), false, value);
  }
});

test("a listening place permits a deliberate rewind and orders simultaneous writes by device", () => {
  const first = { seconds: 280, device: "dev_test_a", updatedAt: 10_000 };
  const rewind = { seconds: 20, device: "dev_test_b", updatedAt: first.updatedAt + 1 };
  assert.deepEqual(listeningPlace(rewind, 300), rewind);
  assert.equal(listeningPlace({ ...rewind, seconds: 301 }, 300), null);
  assert.equal(newerPlace(rewind, first), true);
  assert.equal(newerPlace(first, rewind), false);
  assert.equal(newerPlace(first, first), false);
  assert.equal(newerPlace({ ...rewind, updatedAt: first.updatedAt }, first), true);
});
