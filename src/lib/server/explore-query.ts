import { DISCOVER_GENRES } from "../discover.ts";
import { EXPLORE_AUDIENCES, EXPLORE_BOOK_TYPES, EXPLORE_LITERARY_TYPES, EXPLORE_PACES, exploreLabel, isSpecificExploreMood,
  type ExploreFilters, type ExploreTag } from "../explore.ts";

const SORTS: Record<ExploreFilters["sort"], string> = {
  popular: "users_count:desc",
  read: "users_read_count:desc,users_count:desc",
  newest: "release_year:desc,users_count:desc",
  shortest: "pages:asc,users_count:desc",
  rating: "rating:desc,ratings_count:desc",
};
const BROAD_GENRES = new Set([...Object.values(DISCOVER_GENRES).map((label) => label.toLowerCase()), "history"]);
const CATALOG_SORTS = {
  popular: [{ users_count: "desc" }],
  read: [{ users_read_count: "desc" }, { users_count: "desc" }],
  newest: [{ release_year: "desc_nulls_last" }, { users_count: "desc" }],
  shortest: [{ pages: "asc" }, { users_count: "desc" }],
  rating: [{ rating: "desc_nulls_last" }, { ratings_count: "desc" }],
} as const;

export function exploreQuery(filters: ExploreFilters): { filter: string | null; sort: string } {
  // Values have already passed Explore's restrictive label and number parser.
  const tag = (label: string) => "`" + label + "`";
  const exact = (field: string, value: string) => field + ":=" + tag(value);
  const result = [
    ...filters.genres.map((label) => exact("genres", label)),
    ...filters.moods.map((label) => exact("moods", label)),
    ...filters.topics.map((label) => "(" + exact("tags", label) + " || " + exact("genres", label) + ")"),
  ];
  if (filters.audience) result.push("genres:=[" + EXPLORE_AUDIENCES[filters.audience].tags.map(tag).join(",") + "]");
  if (filters.ebooks) result.push("has_ebook:=true");
  if (filters.minPages !== undefined) result.push("pages:>=" + filters.minPages);
  else if (filters.maxPages !== undefined || filters.sort === "shortest") result.push("pages:>0");
  if (filters.maxPages !== undefined) result.push("pages:<=" + filters.maxPages);
  if (filters.fromYear !== undefined) result.push("release_year:>=" + filters.fromYear);
  if (filters.toYear !== undefined) result.push("release_year:<=" + filters.toYear);
  if (filters.minRating !== undefined) result.push("rating:>=" + filters.minRating);
  if (filters.minRatings !== undefined) result.push("ratings_count:>=" + filters.minRatings);
  return { filter: result.length ? result.join(" && ") : null, sort: SORTS[filters.sort] };
}

function catalogTags(category: string[], labels: readonly string[], minimumVotes = 1) {
  // Hardcover stores both lowercase and title case tag names. Its catalog
  // accepts exact tag values, and the form already normalizes common labels.
  const values = [...new Set(labels.flatMap((label) => {
    const lower = label.toLowerCase();
    return [label, lower, lower.replace(/(^|[\s-])\p{L}/gu, (part) => part.toUpperCase())];
  }))];
  return { taggable_counts: { count: { _gte: minimumVotes }, tag: { tag: { _in: values }, tag_category: { slug: { _in: category } } } } };
}

function catalogBounds(min: number | undefined, max: number | undefined) {
  return min === undefined && max === undefined ? undefined : { _gte: min, _lte: max };
}

export function catalogExploreQuery(filters: ExploreFilters) {
  const { literaryType, bookType, audience, ebooks, series, pace } = filters;
  const seriesMembership = { _or: [{ compilation: { _eq: false } }, { compilation: { _is_null: true } }] };
  const minPages = filters.minPages ?? (filters.maxPages !== undefined || filters.sort === "shortest" ? 1 : undefined);
  const minYear = filters.fromYear ?? (filters.toYear !== undefined ? 1 : undefined);
  const tags = [
    ...filters.genres.map((label) => catalogTags(["genre"], [label])),
    ...filters.moods.map((label) => catalogTags(["mood"], [label], isSpecificExploreMood(label) ? 2 : 1)),
    ...filters.topics.map((label) => catalogTags(["tag", "genre"], [label])),
  ];
  if (audience) tags.push(catalogTags(["genre"], EXPLORE_AUDIENCES[audience].tags));
  if (pace) tags.push(catalogTags(["pace"], [pace]));

  return {
    where: {
      canonical_id: { _is_null: true },
      book_status_id: { _eq: 1 },
      is_partial_book: { _eq: false },
      compilation: bookType === "collection" ? undefined : { _eq: false },
      literary_type_id: literaryType ? { _eq: EXPLORE_LITERARY_TYPES[literaryType].id } : undefined,
      book_category_id: bookType ? { _eq: EXPLORE_BOOK_TYPES[bookType].id } : undefined,
      pages: catalogBounds(minPages, filters.maxPages),
      release_year: catalogBounds(minYear, filters.toYear),
      rating: catalogBounds(filters.minRating, undefined),
      ratings_count: catalogBounds(filters.minRatings, undefined),
      editions: ebooks ? { reading_format_id: { _eq: 4 } } : undefined,
      book_series: series === "first" ? { ...seriesMembership, position: { _eq: 1 } } : undefined,
      _not: series === "standalone" ? { book_series: seriesMembership } : undefined,
      _and: tags.length ? tags : undefined,
    },
    sort: [...CATALOG_SORTS[filters.sort], { id: "asc" }],
  };
}

export type PaceVote = { count: number; tag: { tag: string } | null };

export function matchesExplorePace(votes: PaceVote[] | undefined, pace: ExploreFilters["pace"]): boolean {
  if (!pace) return true;
  const knownVotes = (votes ?? []).filter(({ tag }) => tag && Object.hasOwn(EXPLORE_PACES, tag.tag));
  const highest = Math.max(0, ...knownVotes.map(({ count }) => count));
  return highest > 0 && knownVotes.some(({ tag, count }) => tag?.tag === pace && count === highest);
}

function votedTags(values: unknown): { label: string; count: number; spoilerRatio?: number }[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const label = typeof value?.tag === "string" ? exploreLabel(value.tag) : "";
    return label && Number.isFinite(value.count) && value.count > 0
      ? [{ label, count: value.count, spoilerRatio: value.spoilerRatio }] : [];
  }).sort((a, b) => b.count - a.count);
}

export function credibleExploreGenres(values: unknown, genres: string[]): boolean {
  const broad = genres.filter((label) => BROAD_GENRES.has(label.toLowerCase()));
  if (!broad.length) return true;
  const ranked = votedTags(values);
  const available = genres.length === 1 ? ranked.slice(0, 2) : ranked;
  return broad.every((genre) => available.some(({ label, count }) => label.toLowerCase() === genre.toLowerCase() &&
    (genres.length === 1 ? count >= 3 && count * 3 >= ranked[0].count : count >= 2)));
}

export function bookExploreTags(genre: unknown, mood: unknown, topics: unknown): ExploreTag[] {
  const groups = [["genres", genre], ["moods", mood], ["topics", topics]] as const;
  return groups.flatMap(([filter, values]) => votedTags(values).filter(({ spoilerRatio }) => !spoilerRatio)
    .slice(0, filter === "topics" ? 2 : 3).map(({ label }) => ({ filter, label })));
}
