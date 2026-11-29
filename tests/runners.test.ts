import assert from "node:assert/strict";
import { test } from "node:test";
import { SourceRunners, waitAtMost } from "../src/lib/library/runners.ts";

test("a failing or stalled book scan never holds sample library back", async () => {
  let storyRuns = 0;
  let clock = 0;
  const runners = new SourceRunners(
    [
      { id: "sample-library", intervalMs: 300_000, floorMs: 30_000, backgroundMs: 900_000, run: async () => ({ errors: [], runs: ++storyRuns }) },
      { id: "bookfiles", intervalMs: 300_000, floorMs: 30_000, backgroundMs: 300_000, run: () => new Promise(() => {}) },
      { id: "broken", intervalMs: 300_000, floorMs: 30_000, backgroundMs: 300_000, run: async () => { throw new Error("boom"); } },
    ],
    () => clock,
  );
  // Waiting is bounded even though one source never finishes.
  await waitAtMost(runners.refresh(), 50);
  assert.equal(storyRuns, 1);
  clock += 31_000;
  await waitAtMost(runners.refresh("refresh"), 50);
  assert.equal(storyRuns, 2, "sample library runs again while the book scan is still stuck");
});

test("each source keeps its own schedule; a settling file asks for an early rescan", async () => {
  let clock = 0;
  const runs: string[] = [];
  const runners = new SourceRunners(
    [
      { id: "story", intervalMs: 300_000, floorMs: 30_000, backgroundMs: 900_000, run: async () => (runs.push("story"), { errors: [] }) },
      { id: "books", intervalMs: 300_000, floorMs: 30_000, backgroundMs: 300_000, soonMs: 60_000, run: async () => (runs.push("books"), { errors: [], again: true }) },
    ],
    () => clock,
  );
  await runners.refresh("background");
  clock += 61_000;
  await runners.refresh("background");
  assert.deepEqual(runs, ["story", "books", "books"]);
  clock += 900_000;
  await runners.refresh("background");
  assert.deepEqual(runs.filter((item) => item === "story").length, 2);
});

test("exclusive work waits for a source's run, blocks new runs meanwhile, and gives up when told", async () => {
  let release = () => {};
  let scans = 0;
  const runners = new SourceRunners([
    { id: "books", intervalMs: 0, floorMs: 0, backgroundMs: 0, run: () => (scans += 1, new Promise((resolve) => (release = () => resolve({ errors: [] })))) },
  ]);
  void runners.refresh();
  assert.equal(scans, 1);
  // A scan in flight that does not end in time: "busy".
  await assert.rejects(runners.exclusive("books", async () => "done", { waitMs: 30, busy: () => new Error("busy") }), /busy/);
  release();
  let finish = () => {};
  const work = runners.exclusive("books", () => new Promise<string>((resolve) => (finish = () => resolve("done"))));
  await new Promise((resolve) => setTimeout(resolve, 10));
  // No scan starts while the work runs.
  void runners.refresh("refresh");
  assert.equal(scans, 1);
  finish();
  assert.equal(await work, "done");
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Afterwards scans run again.
  const next = runners.refresh("refresh");
  assert.equal(scans, 2);
  release();
  await next;
});
