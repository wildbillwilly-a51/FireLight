export const EXPLORE_GENRES = [
  "Fantasy", "Science Fiction", "Mystery", "Thriller", "Romance", "Historical Fiction", "Horror", "Classics",
  "Cozy Mystery", "Cozy Fantasy", "Crime", "Adventure", "Memoir", "Biography", "History", "Science",
] as const;
export const EXPLORE_MOODS = [
  "Adventurous", "challenging", "dark", "emotional", "funny", "hopeful", "informative",
  "inspiring", "lighthearted", "mysterious", "reflective", "relaxing", "sad", "tense",
] as const;
export const EXPLORE_SPECIFIC_MOODS = ["Cozy", "Romantic", "Suspenseful", "Thought-provoking"] as const;
export const EXPLORE_PACES = { slow: "Slow", medium: "Medium", fast: "Fast" } as const;
export const EXPLORE_AUDIENCES = {
  children: { label: "Children’s", tags: ["Children's Literature", "Children's Fiction", "Juvenile Fiction", "Picture Book"] },
  middle: { label: "Middle Grade", tags: ["Middle Grade", "Middle Grade Fiction"] },
  young: { label: "Young Adult", tags: ["Young Adult", "Young Adult Fiction", "YA Fiction"] },
} as const;
export const EXPLORE_LANGUAGES = {
  en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", ja: "Japanese",
} as const;
export const EXPLORE_LITERARY_TYPES = {
  fiction: { id: 1, label: "Fiction" },
  nonfiction: { id: 2, label: "Nonfiction" },
} as const;
export const EXPLORE_BOOK_TYPES = {
  book: { id: 1, label: "Book" },
  novella: { id: 2, label: "Novella" },
  "short-story": { id: 3, label: "Short story" },
  "graphic-novel": { id: 4, label: "Graphic novel" },
  poetry: { id: 7, label: "Poetry" },
  collection: { id: 8, label: "Collection" },
  "fan-fiction": { id: 5, label: "Fan fiction" },
  "web-novel": { id: 9, label: "Web novel" },
  "light-novel": { id: 10, label: "Light novel" },
  "research-paper": { id: 6, label: "Research paper" },
  textbook: { id: 11, label: "Textbook" },
  workbook: { id: 17, label: "Workbook" },
  script: { id: 12, label: "Script" },
  "sheet-music": { id: 13, label: "Sheet music" },
  magazine: { id: 14, label: "Magazine" },
  photography: { id: 15, label: "Photography" },
  sampler: { id: 16, label: "Sampler" },
} as const;
export const EXPLORE_SORTS = {
  popular: "Most popular", read: "Most read", newest: "Newest first", shortest: "Shortest first", rating: "Highest rated",
} as const;
export const EXPLORE_SERIES = { any: "Any", standalone: "No series listed", first: "First in a series" } as const;
export const EXPLORE_NUMBERS = {
  minPages: { label: "Minimum pages", min: 1, max: 10000 },
  maxPages: { label: "Maximum pages", min: 1, max: 10000 },
  fromYear: { label: "From year", min: 1, max: 2100 },
  toYear: { label: "Through year", min: 1, max: 2100 },
  minRating: { label: "Minimum rating", min: 1, max: 5 },
  minRatings: { label: "Minimum ratings count", min: 1, max: 1000000 },
} as const;
export const EXPLORE_TAG_LIMIT = 3;
export const EXPLORE_PAGE_LIMIT = 40;
export const EXPLORE_TAG_FILTERS = ["genres", "moods", "topics"] as const;

type TagFilter = typeof EXPLORE_TAG_FILTERS[number];
type NumberFilter = keyof typeof EXPLORE_NUMBERS;
export type ExploreTag = { filter: TagFilter; label: string };
export type ExploreFilters = Record<TagFilter, string[]> & Partial<Record<NumberFilter, number>> & {
  literaryType: "" | keyof typeof EXPLORE_LITERARY_TYPES;
  bookType: "" | keyof typeof EXPLORE_BOOK_TYPES;
  pace: "" | keyof typeof EXPLORE_PACES;
  audience: "" | keyof typeof EXPLORE_AUDIENCES;
  language: "" | keyof typeof EXPLORE_LANGUAGES;
  series: keyof typeof EXPLORE_SERIES;
  sort: keyof typeof EXPLORE_SORTS;
  ebooks: boolean;
  hideOwned: boolean;
};

export const DEFAULT_EXPLORE: ExploreFilters = {
  genres: [], moods: [], topics: [], literaryType: "", bookType: "", pace: "", audience: "", language: "", series: "any",
  sort: "popular", ebooks: true, hideOwned: false,
};

export function exploreLabel(value: string): string {
  const label = value.normalize("NFC").replace(/\s+/g, " ").trim();
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'-]{0,47}$/u.test(label) ? label : "";
}

function choice<T extends string>(value: string, map: Record<T, unknown>): T | null {
  return Object.hasOwn(map, value) ? value as T : null;
}

export function isSpecificExploreMood(label: string): boolean {
  return EXPLORE_SPECIFIC_MOODS.some((mood) => mood === label);
}

function labels(params: URLSearchParams, field: TagFilter): string[] | null {
  const values = params.getAll(field);
  if (values.length > EXPLORE_TAG_LIMIT) return null;
  const known = field === "genres" ? EXPLORE_GENRES : field === "moods" ? [...EXPLORE_MOODS, ...EXPLORE_SPECIFIC_MOODS] : [];
  const parsed = new Map<string, string>();
  for (const value of values) {
    const label = exploreLabel(value);
    if (!label) return null;
    const lower = label.toLowerCase();
    parsed.set(lower, known.find((item) => item.toLowerCase() === lower) ?? lower);
  }
  return [...parsed.values()].sort();
}

export function exploreFrom(params: URLSearchParams): ExploreFilters | null {
  const genres = labels(params, "genres");
  const moods = labels(params, "moods");
  const topics = labels(params, "topics");
  const literaryType = params.get("literaryType") || "";
  const bookType = params.get("bookType") || "";
  const pace = params.get("pace") || "";
  const audience = params.get("audience") || "";
  const language = params.get("language") || "";
  const series = choice(params.get("series") ?? "any", EXPLORE_SERIES);
  const sort = choice(params.get("sort") ?? "popular", EXPLORE_SORTS);
  const format = params.get("formats");
  const hide = params.get("hideOwned");
  if (!genres || !moods || !topics || !series || !sort ||
      (format !== null && format !== "all") || (hide !== null && hide !== "yes") ||
      (literaryType && !choice(literaryType, EXPLORE_LITERARY_TYPES)) || (bookType && !choice(bookType, EXPLORE_BOOK_TYPES)) ||
      (pace && !choice(pace, EXPLORE_PACES)) ||
      (audience && !choice(audience, EXPLORE_AUDIENCES)) || (language && !choice(language, EXPLORE_LANGUAGES))) return null;

  const numbers: Partial<Record<NumberFilter, number>> = {};
  for (const [key, { min, max }] of Object.entries(EXPLORE_NUMBERS)) {
    const raw = params.get(key);
    if (raw === null || raw === "") continue;
    const value = Number(raw);
    const validNumber = key === "minRating" ? /^[1-5](?:\.[05])?$/.test(raw) : /^\d{1,7}$/.test(raw);
    if (!validNumber || value < min || value > max) return null;
    numbers[key as NumberFilter] = value;
  }
  if ((numbers.minPages ?? 0) > (numbers.maxPages ?? Infinity) ||
      (numbers.fromYear ?? 0) > (numbers.toYear ?? Infinity)) return null;
  return { genres, moods, topics, ...numbers, series, sort, ebooks: format !== "all", hideOwned: hide === "yes",
    literaryType: literaryType as ExploreFilters["literaryType"], bookType: bookType as ExploreFilters["bookType"],
    pace: pace as ExploreFilters["pace"],
    audience: audience as ExploreFilters["audience"], language: language as ExploreFilters["language"] };
}

export function exploreParams(filters: ExploreFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of EXPLORE_TAG_FILTERS) for (const value of [...filters[key]].sort()) params.append(key, value);
  for (const key of Object.keys(EXPLORE_NUMBERS) as NumberFilter[]) {
    if (filters[key] !== undefined) params.set(key, String(filters[key]));
  }
  if (filters.literaryType) params.set("literaryType", filters.literaryType);
  if (filters.bookType) params.set("bookType", filters.bookType);
  if (filters.pace) params.set("pace", filters.pace);
  if (filters.audience) params.set("audience", filters.audience);
  if (filters.language) params.set("language", filters.language);
  if (filters.series !== "any") params.set("series", filters.series);
  if (filters.sort !== "popular") params.set("sort", filters.sort);
  if (!filters.ebooks) params.set("formats", "all");
  if (filters.hideOwned) params.set("hideOwned", "yes");
  return params;
}

export function removeExploreValue(params: URLSearchParams, field: string, value: string): URLSearchParams {
  const next = new URLSearchParams(params);
  const remaining = next.getAll(field).filter((entry) => entry !== value);
  next.delete(field);
  for (const entry of remaining) next.append(field, entry);
  return next;
}
