import type { DiscoveryBook } from "./book-suggestions.ts";
import { DEFAULT_EXPLORE, exploreFrom, exploreParams, type ExploreFilters, type ExploreTag } from "./explore.ts";

export const DISCOVER_FEEDS = ["week", "month", "30", "90"] as const;
const COLLECTION_KINDS = ["list", "prompt"] as const;
export const DISCOVER_KINDS = ["book", "author", "series", ...COLLECTION_KINDS] as const;
export const DISCOVER_PREVIEW_LIMIT = 20;
export const DISCOVER_PAGE_SIZE = 20;
export const DISCOVER_PAGE_LIMIT = 20;
export const DISCOVER_GENRES = {
  fantasy: "Fantasy",
  "science-fiction": "Science fiction",
  mystery: "Mystery",
  thriller: "Thriller",
  romance: "Romance",
  "historical-fiction": "Historical fiction",
  horror: "Horror",
  classics: "Classics",
} as const;
export type DiscoverFeed = typeof DISCOVER_FEEDS[number];
export type DiscoverKind = typeof DISCOVER_KINDS[number];
export type DiscoverGenre = keyof typeof DISCOVER_GENRES;
export type CatalogSubjectKind = "author" | "series";
export type CollectionKind = typeof COLLECTION_KINDS[number];

export type CatalogCard = DiscoveryBook & {
  ebookDate: string | null; owned: boolean;
  catalogPages?: number; publishedYear?: number; rating?: number; ratingsCount?: number;
  listEntryId?: number; listPosition?: number; recommendations?: number;
};
export type CatalogBook = CatalogCard & {
  description: string;
  authors: string[];
  originalDate: string | null;
  series: { id: number; name: string; position: number | null }[];
  tags?: ExploreTag[];
};
export type CatalogSubject = { id: number; name: string };
export type PublicCollection = {
  kind: CollectionKind; id: number; title: string; books: number; likes?: number; answers?: number; creator?: string;
};
export type CollectionDetails = PublicCollection & { description?: string; sourceUrl?: string };
export type CatalogResults = {
  books: CatalogCard[]; subjects: CatalogSubject[]; more: boolean; title?: string; stale?: boolean; nextPage?: number;
  collections?: PublicCollection[]; collection?: CollectionDetails;
};
export const NPR_LIST_ID = 3;

export type DiscoverView =
  | { tab: "home" | "saved" }
  | { tab: "collections"; kind: CollectionKind }
  | { tab: "collection"; kind: CollectionKind; id: number }
  | { tab: "genre"; genre: DiscoverGenre; hideOwned?: boolean }
  | { tab: "explore"; filters: ExploreFilters }
  | { tab: "feed"; feed: DiscoverFeed }
  | { tab: "search"; kind: DiscoverKind; query: string }
  | { tab: "subject"; kind: CatalogSubjectKind; id: number };
export type DiscoverLocation = { view: DiscoverView; bookId?: number };

export function catalogId(value: string | null): number | null {
  if (!value || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return id <= 2147483647 ? id : null;
}

export function discoverKind(value: string | null): DiscoverKind | null {
  return DISCOVER_KINDS.find((kind) => kind === value) ?? null;
}

export function collectionKind(value: string | null): CollectionKind | null {
  return COLLECTION_KINDS.find((kind) => kind === value) ?? null;
}

export function discoverFeed(value: string | null): DiscoverFeed | null {
  return DISCOVER_FEEDS.find((feed) => feed === value) ?? null;
}

export function discoverGenre(value: string | null): DiscoverGenre | null {
  return value && Object.hasOwn(DISCOVER_GENRES, value) ? value as DiscoverGenre : null;
}

export function discoverQuery(value: string | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

export function discoverFrom(params: URLSearchParams): DiscoverLocation | null {
  const tab = params.get("discover");
  if (tab === null) return null;
  const bookId = catalogId(params.get("catalogBook")) ?? undefined;
  const feed = discoverFeed(params.get("feed"));
  const genre = discoverGenre(params.get("genre"));
  const kind = discoverKind(params.get("kind"));
  const query = discoverQuery(params.get("q"));
  const id = catalogId(params.get("id"));
  if (tab === "feed" && feed) return { view: { tab, feed }, bookId };
  if (tab === "genre" && genre) return { view: { tab, genre, hideOwned: params.get("hideOwned") === "yes" }, bookId };
  if (tab === "explore") return { view: { tab, filters: exploreFrom(params) ?? DEFAULT_EXPLORE }, bookId };
  if (tab === "featured") return { view: { tab: "collection", kind: "list", id: NPR_LIST_ID }, bookId };
  if (tab === "collections") return { view: { tab, kind: collectionKind(kind) ?? "list" }, bookId };
  const collection = collectionKind(kind);
  if (tab === "collection" && collection && id) return { view: { tab, kind: collection, id }, bookId };
  if (tab === "search" && kind && query) return { view: { tab, kind, query }, bookId };
  if (tab === "subject" && (kind === "author" || kind === "series") && id) return { view: { tab, kind, id }, bookId };
  return { view: { tab: tab === "saved" ? "saved" : "home" }, bookId };
}

export function discoverUrl({ view, bookId }: DiscoverLocation): string {
  const params = new URLSearchParams({ discover: view.tab });
  if (view.tab === "feed") params.set("feed", view.feed);
  if (view.tab === "genre") {
    params.set("genre", view.genre);
    if (view.hideOwned) params.set("hideOwned", "yes");
  }
  if (view.tab === "search") {
    params.set("kind", view.kind);
    params.set("q", view.query);
  }
  if (view.tab === "explore") {
    for (const [key, value] of exploreParams(view.filters)) params.append(key, value);
  }
  if (view.tab === "collections") params.set("kind", view.kind);
  if (view.tab === "subject" || view.tab === "collection") {
    params.set("kind", view.kind);
    params.set("id", String(view.id));
  }
  if (bookId) params.set("catalogBook", String(bookId));
  return "/?" + params.toString();
}
