import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverFrom, discoverUrl } from "../src/lib/discover.ts";
import { exploreFrom, exploreParams, removeExploreValue } from "../src/lib/explore.ts";
import { bookExploreTags, catalogExploreQuery, credibleExploreGenres, exploreQuery, matchesExplorePace } from "../src/lib/server/explore-query.ts";

test("Explore normalizes filter order and round-trips through a book URL", () => {
  const params = new URLSearchParams("discover=explore&genres=romance&genres=Fantasy&genres=fantasy&moods=adventurous" +
    "&topics=Found%20Family&maxPages=350&language=en&audience=young&hideOwned=yes&sort=shortest&catalogBook=21");
  const location = discoverFrom(params);
  assert.ok(location?.view.tab === "explore");
  assert.deepEqual(location.view.filters.genres, ["Fantasy", "Romance"]);
  assert.deepEqual(location.view.filters.topics, ["found family"]);
  assert.deepEqual(discoverFrom(new URL(discoverUrl(location), "https://example.test").searchParams), location);
  assert.equal(exploreParams(location.view.filters).get("catalogBook"), null);
  assert.deepEqual(removeExploreValue(params, "genres", "Fantasy").getAll("genres"), ["romance", "fantasy"]);
  assert.equal(exploreFrom(new URLSearchParams("minRating=4.5"))?.minRating, 4.5);
  assert.deepEqual(exploreQuery(location.view.filters), {
    filter: "genres:=`Fantasy` && genres:=`Romance` && moods:=`Adventurous` && " +
      "(tags:=`found family` || genres:=`found family`) && genres:=[`Young Adult`,`Young Adult Fiction`,`YA Fiction`] && " +
      "has_ebook:=true && pages:>0 && pages:<=350",
    sort: "pages:asc,users_count:desc",
  });
});

test("Explore rejects filter operators, bad ranges, unknown sorts and oversized tag groups", () => {
  for (const [key, value] of [
    ["topics", "family` || pages:>0"], ["genres", "Fantasy,Romance"], ["moods", "sad && funny"],
    ["maxPages", "-12"], ["minRating", "6"], ["fromYear", "123.4"], ["sort", "pages:asc"],
    ["audience", "__proto__"], ["language", "invalid"], ["literaryType", "1"], ["bookType", "__proto__"],
    ["pace", "fast-paced"], ["pace", "__proto__"],
  ]) assert.equal(exploreFrom(new URLSearchParams([[key, value]])), null);
  assert.equal(exploreFrom(new URLSearchParams("minPages=300&maxPages=200")), null);
  assert.equal(exploreFrom(new URLSearchParams("fromYear=2026&toYear=1900")), null);
  assert.equal(exploreFrom(new URLSearchParams("topics=a&topics=b&topics=c&topics=d")), null);
});

test("Explore pace uses leading community votes and includes ties", () => {
  const filters = exploreFrom(new URLSearchParams("pace=fast&moods=lighthearted"));
  assert.ok(filters);
  assert.deepEqual(exploreFrom(exploreParams(filters)), filters);
  const terms = catalogExploreQuery(filters).where._and;
  assert.deepEqual(terms?.map(({ taggable_counts: { tag } }) => [tag.tag._in[0], tag.tag_category.slug._in]), [
    ["lighthearted", ["mood"]], ["fast", ["pace"]],
  ]);
  const votes = [{ count: 14, tag: { tag: "medium" } }, { count: 1, tag: { tag: "fast" } }];
  assert.equal(matchesExplorePace(votes, "fast"), false);
  assert.equal(matchesExplorePace(votes, "medium"), true);
  assert.equal(matchesExplorePace([...votes, { count: 14, tag: { tag: "slow" } }], "slow"), true);
  assert.equal(matchesExplorePace([{ count: 0, tag: { tag: "slow" } }], "slow"), false);
  assert.equal(matchesExplorePace(undefined, "fast"), false);
  assert.equal(matchesExplorePace(undefined, ""), true);
});

test("specific Explore moods round-trip with the public label and match Hardcover's tag spelling", () => {
  const filters = exploreFrom(new URLSearchParams("moods=thought-provoking&moods=COZY"));
  assert.ok(filters);
  assert.deepEqual(filters.moods, ["Cozy", "Thought-provoking"]);
  assert.deepEqual(exploreFrom(exploreParams(filters)), filters);
  const terms = catalogExploreQuery(filters).where._and;
  assert.deepEqual(terms?.map(({ taggable_counts: { tag } }) => tag.tag._in), [
    ["Cozy", "cozy"], ["Thought-provoking", "thought-provoking", "Thought-Provoking"],
  ]);
  assert.deepEqual(terms?.map(({ taggable_counts: { count } }) => count._gte), [2, 2]);
});

test("classified Explore queries apply book type and other filters before catalog pagination", () => {
  const filters = exploreFrom(new URLSearchParams("literaryType=fiction&bookType=novella&genres=Fantasy&moods=lighthearted" +
    "&topics=found+family&audience=young&language=en&series=first&maxPages=240&sort=shortest"));
  assert.ok(filters);
  assert.deepEqual(exploreFrom(exploreParams(filters)), filters);
  const { where, sort } = catalogExploreQuery(filters);
  assert.deepEqual(where.literary_type_id, { _eq: 1 });
  assert.deepEqual(where.book_category_id, { _eq: 2 });
  assert.deepEqual(where.editions, { reading_format_id: { _eq: 4 } });
  assert.deepEqual(where.book_series?.position, { _eq: 1 });
  assert.deepEqual(where.pages, { _gte: 1, _lte: 240 });
  assert.deepEqual(sort, [{ pages: "asc" }, { users_count: "desc" }, { id: "asc" }]);
  assert.deepEqual(where._and?.map(({ taggable_counts: { tag } }) => [tag.tag._in[0], tag.tag_category.slug._in]), [
    ["Fantasy", ["genre"]], ["lighthearted", ["mood"]], ["found family", ["tag", "genre"]], ["Young Adult", ["genre"]],
  ]);
  const collection = exploreFrom(new URLSearchParams("bookType=collection&literaryType=nonfiction&formats=all"));
  assert.ok(collection);
  const collectionWhere = catalogExploreQuery(collection).where;
  assert.equal(collectionWhere.compilation, undefined);
  assert.equal(collectionWhere.editions, undefined);
  assert.deepEqual(collectionWhere.literary_type_id, { _eq: 2 });
});

test("Explore filters weak broad genres and exposes safe, non-spoiler book tags", () => {
  const tags = [{ tag: "Classics", count: 20 }, { tag: "Fantasy", count: 2 }, { tag: "Romance", count: 3 }];
  assert.equal(credibleExploreGenres(tags, ["Fantasy"]), false);
  assert.equal(credibleExploreGenres(tags, ["Classics"]), true);
  assert.equal(credibleExploreGenres(tags, ["Classics", "Romance"]), true);
  assert.equal(credibleExploreGenres(undefined, ["Cozy Mystery"]), true);
  assert.deepEqual(bookExploreTags([], [{ tag: "lighthearted", count: 4, spoilerRatio: 0 }],
    [{ tag: "found family", count: 9 }, { tag: "secret ending", count: 7, spoilerRatio: 1 }, { tag: "has | symbol", count: 2 }]), [
    { filter: "moods", label: "lighthearted" }, { filter: "topics", label: "found family" },
  ]);
});
