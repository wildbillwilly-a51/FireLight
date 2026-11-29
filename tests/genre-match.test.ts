import assert from "node:assert/strict";
import test from "node:test";
import { matchesGenre } from "../src/lib/genre-match.ts";

const tag = (tagSlug: string, count: number) => ({ tagSlug, count });

test("genre browsing uses supported tags and keeps credible cross-genre titles", () => {
  assert.equal(matchesGenre([tag("classics", 19), tag("romance", 4)], "romance"), false);
  assert.equal(matchesGenre([tag("science-fiction", 38), tag("mystery", 5)], "mystery"), false);
  assert.equal(matchesGenre([tag("mystery", 12), tag("fantasy", 29)], "mystery"), true);
  assert.equal(matchesGenre([tag("fantasy", 2)], "fantasy"), false);
  assert.equal(matchesGenre(null, "fantasy"), false);
});
