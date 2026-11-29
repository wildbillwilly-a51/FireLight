// Sorting and searching the library shelf. Pure functions, used by the
// library screen and unit-tested on their own.

export type SortKey = "library" | "read" | "added" | "released" | "title" | "author";
export type SortDirection = "asc" | "desc";
export type SortChoice = { key: SortKey; direction: SortDirection };

type SortInfo = { key: SortKey; label: string; first: SortDirection; asc: string; desc: string };

/** The sort menu, in order. `first` is the direction a sort starts with. */
export const SORTS: readonly SortInfo[] = [
  { key: "library", label: "Library order", first: "asc", asc: "", desc: "" },
  { key: "read", label: "Last read", first: "desc", asc: "Oldest first", desc: "Newest first" },
  { key: "added", label: "Date added", first: "desc", asc: "Oldest first", desc: "Newest first" },
  { key: "released", label: "Release date", first: "desc", asc: "Oldest first", desc: "Newest first" },
  { key: "title", label: "Title", first: "asc", asc: "A to Z", desc: "Z to A" },
  { key: "author", label: "Author", first: "asc", asc: "A to Z", desc: "Z to A" },
];

export const DEFAULT_SORT: SortChoice = { key: "library", direction: "asc" };

export function sortInfo(key: SortKey): SortInfo {
  return SORTS.find((sort) => sort.key === key) ?? SORTS[0];
}

/** "firelight.sort" value → a choice; anything unknown is the default. */
export function parseSort(value: string | null): SortChoice {
  const [key, direction] = (value ?? "").split(":");
  const info = SORTS.find((sort) => sort.key === key);
  if (!info) return DEFAULT_SORT;
  return { key: info.key, direction: direction === "asc" || direction === "desc" ? direction : info.first };
}

export function formatSort(choice: SortChoice): string {
  return `${choice.key}:${choice.direction}`;
}

/** What a shelf item is sorted by. Missing values (never read, no date) always go last. */
export type SortFields = {
  /** Position in the server's library order (owner: started first). */
  order: number;
  title: string;
  author: string | null;
  /** "Le Guin, Ursula K." from the book's metadata, when it has one. */
  authorSort: string | null;
  /** ISO times and dates: compared as text, so they must share a format per field. */
  read: string | null;
  added: string | null;
  released: string | null;
};

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Lower case, no accents, single spaces: "Café  Noir" → "cafe noir". */
export function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** "The Hobbit" sorts under H. */
export function titleKey(title: string): string {
  return fold(title).replace(/^(the|a|an) (?=\S)/, "");
}

const SUFFIX = /^(jr|sr|ii|iii|iv|phd|md)\.?$/i;

/**
 * Sorts by surname: the book's own "file as" name when it has one, otherwise a
 * guess from the last word of the name ("Brandon Sanderson" → "Sanderson
 * Brandon"). A guess can be wrong for names like "Ursula K. Le Guin".
 */
export function authorKey(author: string | null, authorSort: string | null): string | null {
  if (authorSort?.trim()) return fold(authorSort.replace(/,/g, " "));
  const name = author?.trim();
  if (!name) return null;
  if (name.includes(",")) return fold(name.replace(/,/g, " "));
  const words = name.split(/\s+/);
  while (words.length > 1 && SUFFIX.test(words[words.length - 1])) words.pop();
  if (words.length < 2) return fold(name);
  const last = words.pop() as string;
  return fold([last, ...words].join(" "));
}

function valueOf(fields: SortFields, key: SortKey): string | null {
  switch (key) {
    case "read":
      return fields.read;
    case "added":
      return fields.added;
    case "released":
      return fields.released;
    case "title":
      return titleKey(fields.title);
    case "author":
      return authorKey(fields.author, fields.authorSort);
    default:
      return null;
  }
}

/** Sorts a copy. Ties, and the default, keep the library order. */
export function sortShelf<T>(items: readonly T[], fieldsOf: (item: T) => SortFields, choice: SortChoice): T[] {
  const keyed = items.map((item) => {
    const fields = fieldsOf(item);
    return { item, fields, value: valueOf(fields, choice.key) };
  });
  const sign = choice.direction === "desc" ? -1 : 1;
  const text = choice.key === "title" || choice.key === "author";
  keyed.sort((a, b) => {
    if (choice.key !== "library") {
      if (a.value === null && b.value !== null) return 1;
      if (b.value === null && a.value !== null) return -1;
      if (a.value !== null && b.value !== null) {
        const compared = text ? collator.compare(a.value, b.value) : a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
        if (compared !== 0) return compared * sign;
      }
    }
    return a.fields.order - b.fields.order;
  });
  return keyed.map((entry) => entry.item);
}

/** Every word of the search appears somewhere in the book's title, author or series. */
export function matchesSearch(query: string, haystack: Array<string | null | undefined>): boolean {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return true;
  const text = fold(haystack.filter(Boolean).join(" "));
  return words.every((word) => text.includes(word));
}

/** "2011", "2011-08", "2011-08-04": the newest of a list, or the oldest. */
export function newest(values: Array<string | null>): string | null {
  return values.reduce<string | null>((best, value) => (value && (!best || value > best) ? value : best), null);
}

export function oldest(values: Array<string | null>): string | null {
  return values.reduce<string | null>((best, value) => (value && (!best || value < best) ? value : best), null);
}
