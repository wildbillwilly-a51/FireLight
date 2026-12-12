import "server-only";

import type { BrowseFormat } from "@/lib/browse-format.ts";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { BookDiscovery, BookSuggestion, BookSuggestions, DiscoveryBook } from "../book-suggestions.ts";
import { normalizeAuthor, normalizeTitle, titlesAgree } from "../books/identity.ts";
import { decodeEntities } from "../books/xml.ts";
import { DISCOVER_GENRES, DISCOVER_PREVIEW_LIMIT, DISCOVER_PAGE_LIMIT, DISCOVER_PAGE_SIZE, NPR_LIST_ID, collectionKind, type CatalogBook,
  type CatalogCard, type CatalogResults, type CatalogSubject, type CatalogSubjectKind, type CollectionDetails,
  type CollectionKind, type DiscoverFeed, type DiscoverGenre, type DiscoverKind, type PublicCollection } from "../discover.ts";
import { EXPLORE_PAGE_LIMIT, EXPLORE_PACES, exploreParams, isSpecificExploreMood, type ExploreFilters } from "../explore.ts";
import { matchesGenre } from "../genre-match.ts";
import { hardcoverCoverUrl } from "../hardcover-cover.ts";
import type { HardcoverSettings } from "./config.ts";
import { bookExploreTags, catalogExploreQuery, credibleExploreGenres, exploreQuery, matchesExplorePace,
  type PaceVote } from "./explore-query.ts";
import { readJson } from "./http.ts";

export type LocalBook = { title: string; authors: string[]; isbns: string[]; language: string };

type Contribution = {
  contribution?: string | null;
  author?: { name?: string | null } | null;
  contributor_role?: { name?: string | null; primary?: boolean } | null;
};
type Edition = { isbn_13?: string | null; release_date?: string | null; language?: { code2?: string | null } | null };
type Membership = {
  position?: number | null;
  featured?: boolean;
  compilation?: boolean;
  series?: { id: number; name: string } | null;
};
type Work = {
  id: number;
  title: string;
  subtitle?: string | null;
  alternative_titles?: unknown;
  canonical_id?: number | null;
  canonical?: Work | null;
  compilation?: boolean;
  is_partial_book?: boolean;
  book_status_id?: number;
  release_date?: string | null;
  contributions?: Contribution[];
  default_ebook_edition?: Edition | null;
  default_audio_edition?: { id: number; audio_seconds?: number | null } | null;
  matching_editions?: Edition[];
  book_series?: Membership[];
  cached_similar_book_ids?: unknown;
  description?: string | null;
  cover_url?: unknown;
  genre_tags?: unknown;
  mood_tags?: unknown;
  topic_tags?: unknown;
  pages?: number | null;
  release_year?: number | null;
  rating?: number | null;
  ratings_count?: number | null;
  explore_editions?: { id: number }[];
  explore_series?: { position: number | null }[];
  pace_votes?: PaceVote[];
};

const SEARCH_CANDIDATES = 20;
const RELATED_CANDIDATES = 30;
const MAX_SIMILAR = 8;
const MAX_POSITION_ROWS = 50;
const DISCOVERY_LANGUAGE = "en";
const DISCOVERY_CANDIDATES = 40;
const DISCOVERY_PICKS = 4;
const DISCOVERY_CACHE_MS = 30 * 60_000;
const NO_SUGGESTIONS: BookSuggestions = { book: null, next: null, similar: [] };
const NON_BOOK = /^(?:an? (?:analysis|summary) of\b|(?:summary|study guide|book summary)(?:\b|:)|.*\b(?:summary (?:and|&) (?:analysis|study guide)|study guide)\b)/i;
const BOOK_SET = /\b(?:box(?:ed)? set|omnibus)\b/i;

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, max) : "";
}

function authorNames(work: Work): string[] {
  return (work.contributions ?? []).flatMap((credit) => {
    const role = credit.contributor_role?.name ?? credit.contribution;
    const name = cleanText(credit.author?.name, 150);
    return name && (!role || /^(?:author|writer)$/i.test(role.trim())) ? [name] : [];
  });
}

function publicBook(work: Work, allowCompilation = false): BookSuggestion | null {
  const title = cleanText(work.title, 300);
  const author = authorNames(work)[0];
  if (!Number.isSafeInteger(work.id) || work.id < 1 || !title || !author || /^untitled\b/i.test(title) ||
      (!(allowCompilation && work.compilation) && (work.compilation || BOOK_SET.test(title))) ||
      work.is_partial_book || work.book_status_id === 3 || work.book_status_id === 4 ||
      NON_BOOK.test(title)) return null;
  return { id: work.id, title, author };
}

function canonical(work: Work): Work | null {
  if (!work.canonical_id) return work;
  return work.canonical?.id === work.canonical_id && !work.canonical.canonical_id ? work.canonical : null;
}

function uniqueWorks(works: Work[], allowCompilation = false): Work[] {
  const unique = new Map<number, Work>();
  for (const work of works) {
    const root = canonical(work);
    if (root && publicBook(root, allowCompilation) && !unique.has(root.id)) unique.set(root.id, root);
  }
  return [...unique.values()];
}

function workTitles(work: Work): string[] {
  const alternatives = Array.isArray(work.alternative_titles) ? work.alternative_titles.slice(0, 24) : [];
  return [...new Set([work.title, [work.title, work.subtitle].filter(Boolean).join(" "), ...alternatives]
    .map((value) => normalizeTitle(cleanText(value, 300))).filter(Boolean))];
}

function agreesWithBook(work: Work, seed: LocalBook, allowSubtitle: boolean): boolean {
  const authors = new Set(seed.authors.map(normalizeAuthor).filter(Boolean));
  if (!authorNames(work).some((author) => authors.has(normalizeAuthor(author)))) return false;
  const title = normalizeTitle(seed.title);
  return workTitles(work).some((other) => other === title || (allowSubtitle && titlesAgree(title, other)));
}

function rankedIds(value: unknown, limit: number): number[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is number => Number.isSafeInteger(id) && id > 0))].slice(0, limit)
    : [];
}

const workFields = `
  id title subtitle alternative_titles canonical_id compilation is_partial_book book_status_id release_date
  contributions(limit: 12) { contribution author { name } contributor_role { name } }
  default_ebook_edition { isbn_13 release_date language { code2 } }
  default_audio_edition { id audio_seconds }
  matching_editions: editions(
    where: {reading_format_id: {_eq: 4}, language: {code2: {_eq: $language}}}
    order_by: {release_date: asc_nulls_last}, limit: 6
  ) { isbn_13 release_date language { code2 } }
`;
const seedFields = `
  ${workFields}
  cached_similar_book_ids
  book_series { position featured compilation series { id name } }
`;

type Query = <T>(query: string, variables: object) => Promise<T>;
const catalogRetryAt = new Map<string, number>();

function connectionKey(settings: HardcoverSettings): string {
  return createHash("sha256").update(settings.endpoint.href).update("\0").update(settings.token).digest("hex");
}

export class HardcoverAccessError extends Error {}

async function waitForCatalog(key: string, signal: AbortSignal) {
  const delay = (catalogRetryAt.get(key) ?? 0) - Date.now();
  if (delay > 10_000) throw new Error("Hardcover is rate limited");
  if (delay > 0) await wait(delay, undefined, { signal });
}

async function respectCatalogLimit(key: string, response: Response) {
  const seconds = Number(response.headers.get("Retry-After") ?? "1");
  const delay = Number.isFinite(seconds) && seconds >= 0 ? Math.max(250, seconds * 1000) : 1000;
  if (catalogRetryAt.size >= 8 && !catalogRetryAt.has(key)) catalogRetryAt.delete(catalogRetryAt.keys().next().value!);
  catalogRetryAt.set(key, Math.max(catalogRetryAt.get(key) ?? 0, Date.now() + delay));
  await response.body?.cancel().catch(() => undefined);
}

function catalogQuery(settings: HardcoverSettings, signal: AbortSignal, firstAttemptMs = 4_500): Query {
  const key = connectionKey(settings);
  return async <T>(query: string, variables: object): Promise<T> => {
    const send = (requestSignal: AbortSignal) => fetch(settings.endpoint, {
      method: "POST",
      headers: { "Authorization": `Bearer ${settings.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
      redirect: "error",
      signal: requestSignal,
    });
    // Each catalog read retries at most once within the caller's deadline.
    for (let attempt = 0; attempt < 2; attempt++) {
      await waitForCatalog(key, signal);
      const timeout = attempt === 0 ? AbortSignal.timeout(firstAttemptMs) : signal;
      try {
        const response = await send(AbortSignal.any([signal, timeout]));
        if (response.status === 429) {
          await respectCatalogLimit(key, response);
          continue;
        }
        if (response.status === 401 || response.status === 403) throw new HardcoverAccessError("Hardcover denied access");
        if (!response.ok) throw new Error("Hardcover is unavailable");
        const body = await readJson(response, 1024 * 1024) as { data?: unknown; errors?: { extensions?: { code?: string } }[] };
        if (body?.errors?.some((error) => ["access-denied", "invalid-jwt", "invalid-headers"].includes(error.extensions?.code ?? ""))) {
          throw new HardcoverAccessError("Hardcover denied access");
        }
        if (!body?.data || body.errors?.length) throw new Error("Hardcover returned an invalid result");
        return body.data as T;
      } catch (error) {
        if (attempt !== 0 || !timeout.aborted || signal.aborted) throw error;
      }
    }
    throw new Error("Hardcover is rate limited");
  };
}

export async function testHardcoverConnection(settings: HardcoverSettings, signal: AbortSignal): Promise<void> {
  const request = catalogQuery(settings, signal);
  const data = await request<{ books: { id: number }[]; lists: { id: number }[] }>(`query FirelightHardcoverConnection {
    books(limit: 1) { id }
    lists(where: {public: {_eq: true}}, limit: 1) { id }
  }`, {});
  if (!data.books?.length || !Array.isArray(data.lists)) {
    throw new HardcoverAccessError("Hardcover catalog or public lists are unavailable");
  }
}

async function matchBook(request: Query, seed: LocalBook): Promise<Work | null> {
  if (seed.isbns.length) {
    const { editions } = await request<{ editions: Array<{ book?: Work | null }> }>(`
      query SeedByIsbn($isbns: [String!]!, $language: String!) {
        editions(where: {isbn_13: {_in: $isbns}}, limit: 30) {
          book { ${seedFields} canonical { ${seedFields} } }
        }
      }`, { isbns: seed.isbns, language: seed.language });
    const matches = uniqueWorks(editions.flatMap(({ book }) => book ? [book] : []));
    if (matches.length > 1 || editions.length >= 30) return null;
    if (matches.length === 1 && agreesWithBook(matches[0], seed, true)) return matches[0];
  }
  if (!seed.authors.length) return null;

  const { search } = await request<{ search: { ids?: unknown; error?: string | null } }>(`
    query SeedSearch($text: String!) {
      search(query: $text, query_type: "Book", per_page: ${SEARCH_CANDIDATES}) { ids error }
    }`, { text: cleanText(`${seed.title} ${seed.authors[0]}`, 400) });
  if (search.error) throw new Error("Hardcover search failed");
  const ids = rankedIds(search.ids, SEARCH_CANDIDATES);
  if (!ids.length) return null;
  const { books } = await request<{ books: Work[] }>(`
    query SeedCandidates($ids: [Int!]!, $language: String!) {
      books(where: {id: {_in: $ids}}, limit: ${SEARCH_CANDIDATES}) { ${seedFields} canonical { ${seedFields} } }
    }`, { ids, language: seed.language });
  const matches = uniqueWorks(books).filter((work) => agreesWithBook(work, seed, false));
  if (matches.length === 1) return matches[0];
  // Some Hardcover duplicates have no canonical link or published edition.
  // When only one verified candidate has an ebook, it is the useful match.
  const ebooks = matches.filter((work) => hasEbook(work, seed.language));
  return ebooks.length === 1 ? ebooks[0] : null;
}

function titleAuthorKeys(work: Work): string[] {
  const authors = authorNames(work).map(normalizeAuthor);
  return workTitles(work).flatMap((title) => authors.map((author) => `ta:${title}|${author}`));
}

function isOwned(work: Work, owned: Set<string>): boolean {
  return titleAuthorKeys(work).some((key) => owned.has(key)) ||
    [work.default_ebook_edition, ...(work.matching_editions ?? [])].some((edition) =>
      edition?.isbn_13 && owned.has(`isbn:${edition.isbn_13}`),
    );
}

function hasEbook(work: Work, language: string): boolean {
  if (!language) return Boolean(work.default_ebook_edition);
  return Boolean(work.matching_editions?.length || work.default_ebook_edition?.language?.code2 === language);
}

function upcoming(work: Work, today: string): boolean {
  const date = work.matching_editions?.find((edition) => edition.release_date)?.release_date ??
    work.default_ebook_edition?.release_date ?? work.release_date;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date > today;
}

type NextPosition = { id: number; name: string; position: number };
function nextPosition(work: Work): NextPosition | null {
  const featured = (work.book_series ?? []).filter((row) => row.featured);
  if (featured.length !== 1) return null;
  const { position, series, compilation } = featured[0];
  if (!series || !Number.isSafeInteger(series.id) || !Number.isSafeInteger(position) ||
      typeof position !== "number" || position < 1 || compilation) return null;
  const name = cleanText(series.name, 180);
  return name ? { id: series.id, name, position: position + 1 } : null;
}

async function suggestionSeedById(request: Query, id: number): Promise<Work | null> {
  const fields = `${workFields} cached_similar_book_ids
    book_series(limit: 12) { position featured compilation series { id name } }`;
  const { books_by_pk: row } = await request<{ books_by_pk: Work | null }>(`query CatalogBook($id: Int!, $language: String!) {
    books_by_pk(id: $id) { ${fields} canonical { ${fields} } }
  }`, { id, language: DISCOVERY_LANGUAGE });
  return row ? canonical(row) : null;
}

export async function hardcoverSuggestions(
  settings: HardcoverSettings, seed: LocalBook, owned: Set<string>, signal: AbortSignal, hardcoverId?: number,
): Promise<BookSuggestions> {
  const request = catalogQuery(settings, signal);
  const work = hardcoverId ? await suggestionSeedById(request, hardcoverId) : await matchBook(request, seed);
  const book = work && publicBook(work);
  if (!work || !book) return NO_SUGGESTIONS;

  const language = seed.language || work.default_ebook_edition?.language?.code2 || "";
  const position = nextPosition(work);
  const ids = rankedIds(work.cached_similar_book_ids, RELATED_CANDIDATES);
  if (!position && !ids.length) return { book, next: null, similar: [] };
  const declarations = [
    "$language: String!",
    ...(ids.length ? ["$ids: [Int!]!"] : []),
    ...(position ? ["$series: Int!", "$position: float8!"] : []),
  ].join(", ");
  const { books = [], book_series: rows = [] } = await request<{
    books?: Work[];
    book_series?: Array<{ compilation?: boolean; book?: Work | null }>;
  }>(`query RelatedBooks(${declarations}) {
    ${ids.length ? `books(where: {id: {_in: $ids}}, limit: ${RELATED_CANDIDATES}) { ${workFields} canonical { ${workFields} } }` : ""}
    ${position ? `book_series(where: {series_id: {_eq: $series}, position: {_eq: $position}}, limit: ${MAX_POSITION_ROWS + 1}) {
      compilation book { ${workFields} canonical { ${workFields} } }
    }` : ""}
  }`, { language, ...(ids.length ? { ids } : {}), ...(position ? { series: position.id, position: position.position } : {}) });

  const today = new Date().toISOString().slice(0, 10);
  const nextWorks = uniqueWorks(rows.flatMap((row) => !row.compilation && row.book ? [row.book] : []))
    .filter((candidate) => hasEbook(candidate, language));
  const nextWork = rows.length <= MAX_POSITION_ROWS && nextWorks.length === 1 && nextWorks[0].id !== book.id
    ? nextWorks[0] : null;
  const nextBook = nextWork && publicBook(nextWork);
  const next = position && nextWork && nextBook && !isOwned(nextWork, owned)
    ? { ...nextBook, series: position.name, position: position.position, upcoming: upcoming(nextWork, today) }
    : null;

  const seen = new Set([book.id, nextWork?.id]);
  const seenTitles = new Set([...titleAuthorKeys(work), ...(nextWork ? titleAuthorKeys(nextWork) : [])]);
  const byId = new Map(books.map((candidate) => [candidate.id, candidate]));
  const similar: BookSuggestion[] = [];
  for (const id of ids) {
    const result = byId.get(id);
    const candidate = result && canonical(result);
    const suggestion = candidate && publicBook(candidate);
    if (!candidate || !suggestion || seen.has(suggestion.id) || !hasEbook(candidate, language) ||
        upcoming(candidate, today) || isOwned(candidate, owned)) continue;
    const keys = titleAuthorKeys(candidate);
    if (keys.some((key) => seenTitles.has(key))) continue;
    seen.add(suggestion.id);
    for (const key of keys) seenTitles.add(key);
    similar.push(suggestion);
    if (similar.length === MAX_SIMILAR) break;
  }
  return { book, next, similar };
}

const discoveryFields = `
  ${workFields}
  cover_url: cached_image(path: "url")
  book_series(where: {featured: {_eq: true}}, limit: 6) { position featured compilation series { id name } }
`;

async function trendingWorks(request: Query, duration: "week" | "month" = "month", limit = DISCOVERY_CANDIDATES): Promise<Work[]> {
  const { books_trending: ranking } = await request<{
    books_trending: { ids?: unknown; error?: string | null } | null;
  }>(`query DiscoveryTrending($duration: TrendingDuration!, $limit: Int!) {
    books_trending(duration: $duration, limit: $limit) { ids error }
  }`, { duration, limit });
  if (!ranking || ranking.error) throw new Error("Hardcover trending is unavailable");
  return worksByRank(request, rankedIds(ranking.ids, limit));
}

async function worksByRank(request: Query, ids: number[]): Promise<Work[]> {
  if (!ids.length) return [];
  const { books } = await request<{ books: Work[] }>(`query DiscoveryTrendingBooks($ids: [Int!]!, $language: String!, $limit: Int!) {
    books(where: {id: {_in: $ids}}, limit: $limit) {
      ${discoveryFields}
      canonical { ${discoveryFields} }
    }
  }`, { ids, language: DISCOVERY_LANGUAGE, limit: ids.length });
  return rankWorks(ids, books);
}

function rankWorks(ids: number[], books: Work[]): Work[] {
  const byId = new Map(books.map((book) => [book.id, book]));
  return ids.flatMap((id) => {
    const book = byId.get(id);
    return book ? [book] : [];
  });
}

type ReleaseWindow = { today: string; since: string };

async function recentWorks(request: Query, windows: ReleaseWindow[]): Promise<Work[]> {
  const fields = windows.map((_, index) => {
    const range = `{_gte: $since${index}, _lte: $today${index}}`;
    return `books${index}: books(limit: ${DISCOVERY_CANDIDATES}, order_by: [{release_date: desc}, {users_count: desc}, {id: asc}], where: {
      canonical_id: {_is_null: true}, book_status_id: {_eq: 1}, release_date: ${range},
      editions: {reading_format_id: {_eq: 4}, language: {code2: {_eq: $language}}, release_date: ${range}}
    }) { ${discoveryFields} }`;
  });
  const args = windows.map((_, index) => `$today${index}: date!, $since${index}: date!`);
  const dates = Object.fromEntries(windows.flatMap(({ today, since }, index) => [
    [`today${index}`, today], [`since${index}`, since],
  ]));
  const result = await request<Record<string, Work[]>>(`query DiscoveryRecent($language: String!, ${args.join(", ")}) {
    ${fields.join("\n")}
  }`, { language: DISCOVERY_LANGUAGE, ...dates });
  return windows.flatMap(({ since, today }, index) => result[`books${index}`].filter((book) => {
    // A fresh printing of an older ebook should not introduce an old work here.
    const firstEbook = book.matching_editions?.find((edition) => edition.release_date)?.release_date;
    return firstEbook && firstEbook >= since && firstEbook <= today;
  }));
}

type DiscoveryCatalog = { trending: Work[] | null; recent: Work[] | null };

async function resolvePreviews(trending: Promise<Work[]>, recent: Promise<Work[]>): Promise<DiscoveryCatalog> {
  const [popular, newBooks] = await Promise.allSettled([trending, recent]);
  return {
    trending: popular.status === "fulfilled" ? popular.value : null,
    recent: newBooks.status === "fulfilled" ? newBooks.value : null,
  };
}

let catalogCache: { key: string; expiresAt: number; pending: Promise<DiscoveryCatalog> } | undefined;

function discoveryCatalog(settings: HardcoverSettings, now: number, today: string): Promise<DiscoveryCatalog> {
  const key = connectionKey(settings);
  if (catalogCache?.key === key && now < catalogCache.expiresAt) return catalogCache.pending;

  const since = new Date(now - 29 * 86_400_000).toISOString().slice(0, 10);
  // The timeout belongs to the shared catalog request. Closing one panel must
  // not cancel the lookup for other readers who opened Find books.
  const request = catalogQuery(settings, AbortSignal.timeout(12_000));
  const pending = resolvePreviews(trendingWorks(request), recentWorks(request, [{ today, since }]));
  const entry = { key, expiresAt: now + DISCOVERY_CACHE_MS, pending };
  catalogCache = entry;
  void pending.then((catalog) => {
    if (catalog.trending === null || catalog.recent === null) entry.expiresAt = Date.now() + 60_000;
  });
  return pending;
}

const BROWSE_CANDIDATES = 100;
const DAY_MS = 86_400_000;
const browseCache = new Map<DiscoverFeed, { key: string; until: number; pending: Promise<Work[]> }>();

function dayAt(now: number, daysAgo = 0): string {
  return new Date(now - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

function bookDate(value: string | null | undefined): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function ebookDate(work: Work): string | null {
  return bookDate(work.matching_editions?.find((edition) => edition.release_date)?.release_date) ??
    (work.default_ebook_edition?.language?.code2 === DISCOVERY_LANGUAGE ? bookDate(work.default_ebook_edition.release_date) : null);
}

function audioEdition(work: Work): CatalogCard["audioEdition"] {
  const edition = work.default_audio_edition;
  if (!edition || !Number.isSafeInteger(edition.id) || edition.id <= 0) return undefined;
  const duration = edition.audio_seconds;
  return { duration: typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : null };
}

function catalogCard(work: Work, book: BookSuggestion, owned: boolean): CatalogCard {
  return { ...book, coverUrl: hardcoverCoverUrl(work.cover_url), ebookDate: ebookDate(work), owned, ebookEdition: hasEbook(work, DISCOVERY_LANGUAGE), audioEdition: audioEdition(work),
    catalogPages: work.pages || undefined, publishedYear: work.release_year || undefined,
    rating: Number(work.rating) || undefined, ratingsCount: work.ratings_count || undefined };
}

function hasCatalogFormat(work: Work, format: BrowseFormat): boolean {
  if (format === "audio") return Boolean(audioEdition(work));
  return hasEbook(work, DISCOVERY_LANGUAGE) || (format === "all" && Boolean(audioEdition(work)));
}

function cardsFor(works: Work[], owned: Set<string>, mode: "catalog" | "feed" | "genre" | "collection" = "catalog", format: BrowseFormat = "ebook"): CatalogCard[] {
  const browsing = mode === "feed" || mode === "genre";
  const allowCompilation = mode === "collection";
  const today = dayAt(Date.now());
  const seenTitles = new Set<string>();
  const series = new Set<number>();
  const cards: CatalogCard[] = [];
  for (const work of uniqueWorks(works, allowCompilation)) {
    const book = publicBook(work, allowCompilation);
    if (!book) continue;
    const ownedByReader = isOwned(work, owned);
    if (browsing && (!hasCatalogFormat(work, format) || upcoming(work, today))) continue;
    if (mode === "feed" && ownedByReader) continue;
    const keys = titleAuthorKeys(work);
    const seriesIds = (work.book_series ?? []).flatMap((row) => row.featured && row.series ? [row.series.id] : []);
    if (keys.some((key) => seenTitles.has(key)) || (browsing && seriesIds.some((id) => series.has(id)))) continue;
    keys.forEach((key) => seenTitles.add(key));
    if (browsing) seriesIds.forEach((id) => series.add(id));
    cards.push(catalogCard(work, book, ownedByReader));
  }
  return cards;
}

async function loadBrowseFeed(request: Query, feed: DiscoverFeed, now: number): Promise<Work[]> {
  if (feed === "week" || feed === "month") return trendingWorks(request, feed, BROWSE_CANDIDATES);
  // Query all windows together and give each its own limit so older releases fit.
  const starts = feed === "90" ? [0, 30, 60] : [0];
  const works = await recentWorks(request, starts.map((start) => ({ today: dayAt(now, start), since: dayAt(now, start + 29) })));
  return works.sort((a, b) => (ebookDate(b) ?? "").localeCompare(ebookDate(a) ?? ""));
}

function browseFeedWorks(settings: HardcoverSettings, feed: DiscoverFeed): Promise<Work[]> {
  const now = Date.now();
  const key = connectionKey(settings);
  let cached = browseCache.get(feed);
  if (!cached || cached.key !== key || cached.until <= now) {
    const request = catalogQuery(settings, AbortSignal.timeout(12_000));
    const entry = { key, until: now + DISCOVERY_CACHE_MS, pending: loadBrowseFeed(request, feed, now) };
    cached = entry;
    browseCache.set(feed, entry);
    void entry.pending.catch(() => {
      if (browseCache.get(feed) === entry) browseCache.delete(feed);
    });
  }
  return cached.pending;
}

export async function hardcoverBrowse(settings: HardcoverSettings, feed: DiscoverFeed, owned: Set<string>, format?: BrowseFormat): Promise<CatalogResults> {
  const works = await browseFeedWorks(settings, feed);
  return { books: cardsFor(works, format === "audio" ? new Set() : owned, "feed", format), subjects: [], more: false };
}

type BrowseList = { works: Work[]; stale?: true };
type BrowseEntry = { key: string; until: number; lastGood?: { works: Work[]; at: number }; pending: Promise<BrowseList | null> };
const browseLists = new Map<DiscoverGenre, BrowseEntry>();

function discoverList(settings: HardcoverSettings, kind: DiscoverGenre,
  load: (request: Query) => Promise<Work[] | null>): Promise<BrowseList | null> {
  const key = connectionKey(settings);
  const now = Date.now();
  const previous = browseLists.get(kind);
  if (previous?.key === key && previous.until > now) return previous.pending;

  const request = catalogQuery(settings, AbortSignal.timeout(12_000));
  const lastGood = previous?.key === key ? previous.lastGood : undefined;
  const pending = load(request).then((works) => {
    entry.lastGood = works ? { works, at: Date.now() } : undefined;
    return works ? { works } : null;
  }, (error: unknown) => {
    if (lastGood && Date.now() - lastGood.at < 24 * 60 * 60_000 && !(error instanceof HardcoverAccessError)) {
      entry.until = Date.now() + 60_000;
      return { works: lastGood.works, stale: true } as const;
    }
    if (browseLists.get(kind) === entry) browseLists.delete(kind);
    throw error;
  });
  const entry: BrowseEntry = { key, until: now + DISCOVERY_CACHE_MS, lastGood, pending };
  browseLists.set(kind, entry);
  return pending;
}

export async function hardcoverGenre(settings: HardcoverSettings, genre: DiscoverGenre, owned: Set<string>, hideOwned: boolean, format?: BrowseFormat): Promise<CatalogResults> {
  const list = await discoverList(settings, genre, async (request) => {
    const { books } = await request<{ books: Work[] }>(`query DiscoverGenre($genre: jsonb!, $language: String!) {
      books(where: {canonical_id: {_is_null: true}, book_status_id: {_eq: 1}, cached_tags: {_contains: $genre}},
        order_by: [{users_count: desc}, {id: asc}], limit: 60) {
        ${discoveryFields}
        genre_tags: cached_tags(path: "Genre")
      }
    }`, { genre: { Genre: [{ tagSlug: genre }] }, language: DISCOVERY_LANGUAGE });
    return books.filter((book) => matchesGenre(book.genre_tags, genre));
  });
  return { title: DISCOVER_GENRES[genre], books: cardsFor(list?.works ?? [], owned, hideOwned ? "feed" : "genre", format),
    subjects: [], more: false, stale: list?.stale };
}

const FEATURED_TITLES = new Map([
  [NPR_LIST_ID, "NPR’s Top 100 Science Fiction & Fantasy Books"],
  [83230, "The New York Times 100 Best Books of the 21st Century"],
  [99387, "Hugo Award for Best Novel"],
  [96, "Pulitzer Prize Winning Fiction"],
]);
const FEATURED_IDS = [...FEATURED_TITLES.keys()];
const PUBLIC_LIST = "public: {_eq: true}, privacy_setting_id: {_eq: 1}";
const PUBLIC_PROMPT = "privacy_setting_id: {_eq: 1}";
const LIST_FIELDS = "id name public privacy_setting_id books_count likes_count user { username }";
const PROMPT_FIELDS = "id question privacy_setting_id books_count answers_count";
const LIST_ORDER = "[{position: asc_nulls_last}, {id: asc}]";
const PROMPT_ORDER = "[{answers_count: desc}, {book_id: asc}]";
const NPR_SOURCE_URL = "https://www.npr.org/2011/08/11/139085843/your-picks-top-100-science-fiction-fantasy-books";

type CollectionRow = {
  id: number; name?: string; question?: string; books_count: number; likes_count?: number; answers_count?: number;
  public?: boolean; privacy_setting_id: number; user?: { username?: string } | null;
};
type CollectionBookRow = { id?: number; position?: number | null; answers_count?: number; book: Work | null };
type CollectionDetailRow = CollectionRow & {
  description?: string | null; slug?: string; ranked?: boolean; first?: { position: number | null }[];
  entries: CollectionBookRow[];
};

function publicCollection(row: CollectionRow, kind: CollectionKind): PublicCollection | undefined {
  if (row.privacy_setting_id !== 1 || (kind === "list" && row.public !== true)) return;
  const title = cleanText(kind === "list" ? FEATURED_TITLES.get(row.id) ?? row.name : row.question, 250);
  if (!title) return;
  return { kind, id: row.id, title, books: row.books_count, likes: row.likes_count ?? undefined, answers: row.answers_count,
    creator: kind === "list" ? cleanText(row.user?.username, 80) || undefined : undefined };
}

async function collectionsByRank(request: Query, kind: CollectionKind, ids: number[]): Promise<PublicCollection[]> {
  const { matches } = await request<{ matches: CollectionRow[] }>(`query PublicCollectionsById($ids: [Int!]!) {
    matches: ${kind === "list" ? "lists" : "prompts"}(where: {id: {_in: $ids}, ${kind === "list" ? PUBLIC_LIST : PUBLIC_PROMPT}}) {
      ${kind === "list" ? LIST_FIELDS : PROMPT_FIELDS}
    }
  }`, { ids });
  const byId = new Map(matches.map((row) => [row.id, publicCollection(row, kind)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export async function hardcoverFeaturedLists(settings: HardcoverSettings, signal: AbortSignal): Promise<PublicCollection[]> {
  return collectionsByRank(catalogQuery(settings, signal), "list", FEATURED_IDS);
}

export async function hardcoverCollections(settings: HardcoverSettings, kind: CollectionKind, page: number,
  signal: AbortSignal): Promise<CatalogResults> {
  const request = catalogQuery(settings, signal);
  const list = kind === "list";
  const { matches } = await request<{ matches: CollectionRow[] }>(`query PopularCollections($offset: Int!, $limit: Int!) {
    matches: ${list ? "lists" : "prompts"}(
      where: {books_count: {_gt: 0}, ${list ? `${PUBLIC_LIST}, id: {_nin: [${FEATURED_IDS.join(",")}]}` : PUBLIC_PROMPT}},
      order_by: [{${list ? "likes_count: desc_nulls_last" : "answers_count: desc"}}, {id: asc}], offset: $offset, limit: $limit
    ) { ${list ? LIST_FIELDS : PROMPT_FIELDS} }
  }`, { offset: (page - 1) * DISCOVER_PAGE_SIZE, limit: DISCOVER_PAGE_SIZE + 1 });
  return { books: [], subjects: [], collections: matches.slice(0, DISCOVER_PAGE_SIZE).flatMap((row) => publicCollection(row, kind) ?? []),
    more: matches.length > DISCOVER_PAGE_SIZE && page < DISCOVER_PAGE_LIMIT };
}

export async function hardcoverCollection(settings: HardcoverSettings, kind: CollectionKind, id: number, page: number,
  owned: Set<string>, signal: AbortSignal): Promise<CatalogResults | null> {
  const request = catalogQuery(settings, signal);
  const list = kind === "list";
  const offset = (page - 1) * DISCOVER_PAGE_SIZE;
  const { matches } = await request<{ matches: CollectionDetailRow[] }>(`query PublicCollectionDetail($id: Int!, $language: String!, $offset: Int!, $limit: Int!) {
    matches: ${list ? "lists" : "prompts"}(where: {id: {_eq: $id}, ${list ? PUBLIC_LIST : PUBLIC_PROMPT}}, limit: 1) {
      ${list ? LIST_FIELDS : PROMPT_FIELDS} description
      ${list ? `ranked first: list_books(order_by: ${LIST_ORDER}, limit: 1) { position }` : "slug"}
      entries: ${list ? "list_books" : "prompt_books"}(order_by: ${list ? LIST_ORDER : PROMPT_ORDER}, offset: $offset, limit: $limit) {
        ${list ? "id position" : "answers_count"} book { ${discoveryFields} canonical { ${discoveryFields} } }
      }
    }
  }`, { id, language: DISCOVERY_LANGUAGE, offset, limit: DISCOVER_PAGE_SIZE + 1 });
  const row = matches[0];
  const summary = row && publicCollection(row, kind);
  if (!summary) return null;

  const collection: CollectionDetails = { ...summary, description: catalogDescription(row.description),
    sourceUrl: list ? (id === NPR_LIST_ID ? NPR_SOURCE_URL : undefined)
      : row.slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.slug) ? `https://hardcover.app/prompts/${row.slug}` : undefined };
  const books: CatalogCard[] = [];
  const seen = new Set<number>();
  const firstPosition = row.first?.[0]?.position;
  // Hugo's ordered list is a chronology of award winners.
  const numbered = list && row.ranked && id !== 99387 && (firstPosition === 0 || firstPosition === 1);
  for (const entry of row.entries.slice(0, DISCOVER_PAGE_SIZE)) {
    const work = entry.book && canonical(entry.book);
    const book = work && publicBook(work, list);
    if (!work || !book || (!list && seen.has(work.id))) continue;
    seen.add(work.id);
    const card = catalogCard(work, book, isOwned(work, owned));
    if (list) {
      card.listEntryId = entry.id;
      if (numbered && typeof entry.position === "number") card.listPosition = entry.position + (firstPosition === 0 ? 1 : 0);
    } else {
      card.recommendations = entry.answers_count;
    }
    books.push(card);
  }
  return { collection, title: collection.title, books, subjects: [],
    more: row.entries.length > DISCOVER_PAGE_SIZE && page < DISCOVER_PAGE_LIMIT };
}

export async function hardcoverAudiobooks(settings: HardcoverSettings, signal: AbortSignal): Promise<CatalogResults> {
  const request = catalogQuery(settings, signal);
  const works = await trendingWorks(request, "month", BROWSE_CANDIDATES);
  return { books: audioCards(works).slice(0, DISCOVER_PREVIEW_LIMIT), subjects: [], more: false };
}

function audioCards(works: Work[]): CatalogCard[] {
  const confirmed = works.flatMap((row) => {
    const work = canonical(row);
    return work && audioEdition(work) ? [work] : [];
  });
  return cardsFor(confirmed, new Set());
}

export async function hardcoverCatalogSearch(
  settings: HardcoverSettings, kind: DiscoverKind, query: string, page: number, owned: Set<string>, signal: AbortSignal,
): Promise<CatalogResults> {
  const request = catalogQuery(settings, signal);
  const type = { book: "Book", audiobook: "Book", author: "Author", series: "Series", list: "List", prompt: "Prompt" }[kind];
  const { search } = await request<{ search: { ids?: unknown; error?: string | null } | null }>(`query CatalogSearch($text: String!, $type: String!, $page: Int!) {
    search(query: $text, query_type: $type, page: $page, per_page: ${DISCOVER_PAGE_SIZE}) { ids error }
  }`, { text: query, type, page });
  if (!search || search.error) throw new Error("Hardcover search failed");
  const ids = rankedIds(search.ids, DISCOVER_PAGE_SIZE);
  const more = Array.isArray(search.ids) && search.ids.length >= DISCOVER_PAGE_SIZE && page < DISCOVER_PAGE_LIMIT;
  if (!ids.length) return { books: [], subjects: [], more };
  if (kind === "audiobook") return { books: audioCards(await worksByRank(request, ids)), subjects: [], more };
  if (kind === "book") return { books: cardsFor(await worksByRank(request, ids), owned), subjects: [], more };
  const collection = collectionKind(kind);
  if (collection) return { books: [], subjects: [], collections: await collectionsByRank(request, collection, ids), more };
  const table = kind === "author" ? "authors" : "series";
  const { matches } = await request<{ matches: CatalogSubject[] }>(`query CatalogSubjects($ids: [Int!]!) {
    matches: ${table}(where: {id: {_in: $ids}}) { id name }
  }`, { ids });
  const names = new Map(matches.map((subject) => [subject.id, cleanText(subject.name, 200)]));
  const subjects = ids.flatMap((id) => {
    const name = names.get(id);
    return name ? [{ id, name }] : [];
  });
  return { subjects, books: [], more };
}

const EXPLORE_BATCH = 24;
const EXPLORE_CACHE_LIMIT = 48;
type ExplorePage = { works: Work[]; more: boolean };
const exploreCache = new Map<string, { until: number; pending: Promise<ExplorePage> }>();
const exploreWorkFields = `
  ${discoveryFields}
  pages release_year rating ratings_count
  genre_tags: cached_tags(path: "Genre") @include(if: $checkGenre)
  explore_editions: editions(where: $edition, limit: 1) @include(if: $checkLanguage) { id }
`;

function exploreEditionLanguage(filters: ExploreFilters) {
  return { language: { code2: { _eq: filters.language } }, ...(filters.ebooks ? { reading_format_id: { _eq: 4 } } : {}) };
}

async function loadCatalogExplorePage(request: Query, filters: ExploreFilters, page: number): Promise<ExplorePage> {
  const { where, sort } = catalogExploreQuery(filters);
  const checkLanguage = Boolean(filters.language);
  // Checking language on a page of results avoids a catalog-wide edition and
  // language join before sorting, as in the indexed Explore path.
  const { books } = await request<{ books: Work[] }>(`query ExploreCatalog(
    $filter: books_bool_exp!, $sort: [books_order_by!]!, $offset: Int!, $limit: Int!, $language: String!,
    $checkGenre: Boolean!, $checkLanguage: Boolean!, $edition: editions_bool_exp!, $checkPace: Boolean!, $paces: [String!]!
  ) {
    books(where: $filter, order_by: $sort, limit: $limit, offset: $offset) {
      ${exploreWorkFields}
      pace_votes: taggable_counts(where: {tag: {tag: {_in: $paces}, tag_category: {slug: {_eq: "pace"}}}}, limit: 3)
        @include(if: $checkPace) { count tag { tag } }
    }
  }`, {
    filter: where, sort, offset: (page - 1) * EXPLORE_BATCH, limit: EXPLORE_BATCH + 1,
    language: DISCOVERY_LANGUAGE, checkGenre: filters.genres.length > 0, checkLanguage, edition: exploreEditionLanguage(filters),
    checkPace: Boolean(filters.pace), paces: Object.keys(EXPLORE_PACES),
  });
  const works = books.slice(0, EXPLORE_BATCH).filter((book) =>
    credibleExploreGenres(book.genre_tags, filters.genres) && (!checkLanguage || book.explore_editions?.length) &&
    matchesExplorePace(book.pace_votes, filters.pace));
  return { works, more: books.length > EXPLORE_BATCH && page < EXPLORE_PAGE_LIMIT };
}

async function loadIndexedExplorePage(request: Query, filters: ExploreFilters, page: number): Promise<ExplorePage> {
  const { filter, sort } = exploreQuery(filters);
  const { search } = await request<{ search: { ids?: unknown; error?: string | null } | null }>(`query ExploreSearch(
    $filter: String, $sort: String!, $page: Int!, $limit: Int!
  ) {
    search(query: "*", query_type: "Book", filter_by: $filter, sort: $sort, page: $page, per_page: $limit) { ids error }
  }`, { filter, sort, page, limit: EXPLORE_BATCH });
  if (!search || search.error) throw new Error("Hardcover Explore is unavailable");
  const ids = rankedIds(search.ids, EXPLORE_BATCH);
  const more = Array.isArray(search.ids) && search.ids.length >= EXPLORE_BATCH && page < EXPLORE_PAGE_LIMIT;
  if (!ids.length) return { works: [], more };
  const checkLanguage = Boolean(filters.language);
  const checkSeries = filters.series !== "any";
  const fields = `
    ${exploreWorkFields}
    explore_series: book_series(where: $series, limit: 1) @include(if: $checkSeries) { position }
  `;
  const { books } = await request<{ books: Work[] }>(`query ExploreWorks(
    $ids: [Int!]!, $language: String!, $limit: Int!, $edition: editions_bool_exp!, $series: book_series_bool_exp!,
    $checkGenre: Boolean!, $checkLanguage: Boolean!, $checkSeries: Boolean!
  ) {
    books(where: {id: {_in: $ids}}, limit: $limit) { ${fields} canonical { ${fields} } }
  }`, {
    ids, language: DISCOVERY_LANGUAGE, limit: ids.length, checkGenre: filters.genres.length > 0, checkLanguage, checkSeries,
    edition: exploreEditionLanguage(filters),
    series: { _or: [{ compilation: { _eq: false } }, { compilation: { _is_null: true } }],
      ...(filters.series === "first" ? { position: { _eq: 1 } } : {}) },
  });
  const lowerPages = filters.minPages ?? (filters.maxPages || filters.sort === "shortest" ? 1 : 0);
  const lowerYear = filters.fromYear ?? (filters.toYear ? 1 : 0);
  const works = rankWorks(ids, books).flatMap((candidate) => {
    const work = canonical(candidate);
    if (!work || !credibleExploreGenres(work.genre_tags, filters.genres)) return [];
    if (checkLanguage && !work.explore_editions?.length) return [];
    if ((filters.series === "first" && !work.explore_series?.length) ||
        (filters.series === "standalone" && work.explore_series?.length)) return [];
    // Search may return a duplicate whose catalog record differs from its canonical book.
    const pages = work.pages ?? 0;
    const year = work.release_year ?? 0;
    if (pages < lowerPages || pages > (filters.maxPages ?? Infinity) ||
        year < lowerYear || year > (filters.toYear ?? Infinity) ||
        Number(work.rating ?? 0) < (filters.minRating ?? 0) ||
        (work.ratings_count ?? 0) < (filters.minRatings ?? 0)) return [];
    return [work];
  });
  return { works, more };
}

function explorePage(settings: HardcoverSettings, filters: ExploreFilters, page: number): Promise<ExplorePage> {
  const providerFilters = { ...filters, hideOwned: false };
  const key = [connectionKey(settings), page, exploreParams(providerFilters)].join("|");
  const existing = exploreCache.get(key);
  exploreCache.delete(key);
  if (existing && existing.until > Date.now()) {
    exploreCache.set(key, existing);
    return existing.pending;
  }
  // The catalog includes paced books and mood tags beyond the search index's top five.
  const matchFullTags = Boolean(filters.pace || filters.moods.some(isSpecificExploreMood));
  const budget = matchFullTags ? 12_000 : 9_000;
  const request = catalogQuery(settings, AbortSignal.timeout(budget), matchFullTags ? budget : undefined);
  const loadPage = matchFullTags || filters.literaryType || filters.bookType ? loadCatalogExplorePage : loadIndexedExplorePage;
  const pending = loadPage(request, providerFilters, page);
  exploreCache.set(key, { until: Date.now() + DISCOVERY_CACHE_MS, pending });
  if (exploreCache.size > EXPLORE_CACHE_LIMIT) {
    const oldest = exploreCache.keys().next().value;
    if (oldest !== undefined) exploreCache.delete(oldest);
  }
  void pending.catch(() => {
    if (exploreCache.get(key)?.pending === pending) exploreCache.delete(key);
  });
  return pending;
}

export async function hardcoverExplore(settings: HardcoverSettings, filters: ExploreFilters, page: number,
  owned: Set<string>): Promise<CatalogResults> {
  const start = Date.now();
  const cards = (works: Work[]) => cardsFor(works, owned, filters.bookType === "collection" ? "collection" : "catalog")
    .filter((book) => !filters.hideOwned || !book.owned);
  const first = await explorePage(settings, filters, page);
  const initial = cards(first.works);
  // Post-filters can leave a sparse index page. Check one more when the first
  // request was fast, keeping each action within the client request budget.
  if (initial.length < 8 && first.more && Date.now() - start < 2_000) {
    const next = await explorePage(settings, filters, page + 1).catch((error: unknown) => {
      if (error instanceof HardcoverAccessError) throw error;
      return null;
    });
    if (next) return { books: cards([...first.works, ...next.works]), subjects: [], more: next.more,
      nextPage: next.more ? page + 2 : undefined };
  }
  return { books: initial, subjects: [], more: first.more, nextPage: first.more ? page + 1 : undefined };
}

export async function hardcoverSubject(
  settings: HardcoverSettings, kind: CatalogSubjectKind, id: number, owned: Set<string>, signal: AbortSignal,
): Promise<CatalogResults | null> {
  const request = catalogQuery(settings, signal);
  const table = kind === "author" ? "authors_by_pk" : "series_by_pk";
  const relation = kind === "author"
    ? 'contributions(limit: 80, order_by: {book: {release_date: desc_nulls_last}}, where: {book: {book_status_id: {_eq: 1}}})'
    : "book_series(limit: 80, order_by: {position: asc_nulls_last})";
  const credits = kind === "author" ? "contribution contributor_role { name }" : "compilation";
  const { subject } = await request<{
    subject: { name: string; entries: (Contribution & { book: Work | null; compilation?: boolean })[] } | null;
  }>(`query CatalogSubject($id: Int!, $language: String!) {
    subject: ${table}(id: $id) {
      name
      entries: ${relation} { ${credits} book { ${discoveryFields} canonical { ${discoveryFields} } } }
    }
  }`, { id, language: DISCOVERY_LANGUAGE });
  if (!subject) return null;
  const works = subject.entries.flatMap((entry) => {
    const role = entry.contributor_role?.name ?? entry.contribution;
    return entry.book && !entry.compilation && (!role || /^(?:author|writer)$/i.test(role.trim())) ? [entry.book] : [];
  });
  return { books: cardsFor(works, owned), subjects: [], more: false, title: cleanText(subject.name, 200) };
}

export async function hardcoverBook(
  settings: HardcoverSettings, id: number, owned: Set<string>, signal: AbortSignal,
): Promise<CatalogBook | null> {
  const request = catalogQuery(settings, signal);
  const fields = `${workFields} description cover_url: cached_image(path: "url")
    book_series(limit: 12) { position featured compilation series { id name } }
    genre_tags: cached_tags(path: "Genre")
    mood_tags: cached_tags(path: "Mood")
    topic_tags: cached_tags(path: "Tag")`;
  const { books_by_pk: row } = await request<{ books_by_pk: Work | null }>(`query CatalogBook($id: Int!, $language: String!) {
    books_by_pk(id: $id) { ${fields} canonical { ${fields} } }
  }`, { id, language: DISCOVERY_LANGUAGE });
  const work = row && canonical(row);
  const book = work && publicBook(work, true);
  if (!work || !book) return null;
  const series = (work.book_series ?? []).flatMap((row) => {
    const name = cleanText(row.series?.name, 180);
    return row.series && name && !row.compilation ? [{ id: row.series.id, name, position: row.position ?? null }] : [];
  });
  return {
    ...book, coverUrl: hardcoverCoverUrl(work.cover_url), authors: [...new Set(authorNames(work))],
    ebookDate: ebookDate(work), ebookEdition: hasEbook(work, DISCOVERY_LANGUAGE), audioEdition: audioEdition(work), originalDate: bookDate(work.release_date),
    publishedYear: work.release_year || undefined, ratingsCount: work.ratings_count || undefined,
    owned: isOwned(work, owned), series, tags: bookExploreTags(work.genre_tags, work.mood_tags, work.topic_tags),
    description: catalogDescription(work.description),
  };
}

function catalogDescription(value: string | null | undefined): string {
  return cleanText(decodeEntities((value ?? "").slice(0, 12_000).replace(/<[^>]*>/g, " ")), 4000);
}

export async function hardcoverDiscovery(settings: HardcoverSettings, owned: Set<string>, limit = DISCOVERY_PICKS, format: BrowseFormat = "ebook"): Promise<BookDiscovery> {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const catalog = format === "audio"
    ? await resolvePreviews(browseFeedWorks(settings, "month"), browseFeedWorks(settings, "30"))
    : await discoveryCatalog(settings, now, today);
  const seenIds = new Set<number>();
  const seenTitles = new Set<string>();
  const pick = (works: Work[] | null): DiscoveryBook[] | null => {
    if (works === null) return null;
    const picks: DiscoveryBook[] = [];
    const series = new Set<number>();
    for (const work of uniqueWorks(works)) {
      const book = publicBook(work);
      if (!book || seenIds.has(book.id) || !hasCatalogFormat(work, format) || upcoming(work, today) || (format !== "audio" && isOwned(work, owned))) continue;
      const keys = titleAuthorKeys(work);
      const seriesIds = (work.book_series ?? []).flatMap((row) => row.featured && row.series ? [row.series.id] : []);
      if (keys.some((key) => seenTitles.has(key)) || seriesIds.some((id) => series.has(id))) continue;
      seenIds.add(book.id);
      keys.forEach((key) => seenTitles.add(key));
      seriesIds.forEach((id) => series.add(id));
      picks.push(catalogCard(work, book, false));
      if (picks.length === limit) break;
    }
    return picks;
  };
  return { trending: pick(catalog.trending), recent: pick(catalog.recent) };
}
