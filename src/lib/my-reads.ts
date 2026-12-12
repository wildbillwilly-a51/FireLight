import { AUDIOBOOK_ID } from "./audiobook.ts";
import { normalizeAuthor, normalizeTitle } from "./books/identity.ts";

export type Reading = {
  format?: "audio";
  id: string;
  startedOn: string | null;
  read: boolean;
  finishedOn: string | null;
  stars: number | null;
  review: string;
};

export type MyRead = {
  id: string;
  bookId: string | null;
  audiobookId?: string;
  catalogId?: number;
  title: string;
  author: string;
  readings: Reading[];
  changedAt: string;
  removed: boolean;
  mergedInto: string | null;
};

export type ReadingFields = Omit<Reading, "id">;
type BookDetails = { entryId: string; bookId?: string; catalogId?: number; title: string; author: string };
export type ReadingGoals = Record<number, number>;

export type MyReadsChange =
  | { kind: "auto-audio"; audiobookId: string; bookId: string | null; startedOn: string | null }
  | { kind: "auto"; bookId: string; startedOn: string | null }
  | ({ kind: "add"; reading: Reading } & BookDetails)
  | ({ kind: "plan" } & BookDetails)
  | { kind: "goal"; year: number; target: number | null }
  | { kind: "reading" | "start"; entryId: string; reading: Reading }
  | { kind: "edit"; entryId: string; readingId: string; fields: Partial<ReadingFields> }
  | { kind: "remove"; entryId: string }
  | { kind: "link"; entryId: string; bookId: string; combineWith: string | null };
export type MyReadsOperation = MyReadsChange & { id: string; at: string };
export type MyReadsResult = { id: string; error?: string };
export type MyReadsSnapshot = { revision: number; entries: MyRead[]; goals?: ReadingGoals };
export const EMPTY_MY_READS: MyReadsSnapshot = { revision: 0, entries: [] };

const ID = /^mr_[0-9a-f]{32}$/;
const ENTRY_ID = /^(?:mr_[0-9a-f]{32}|auto_b_[0-9a-f]{20}|auto_ab_[a-z0-9_-]{1,40})$/;
const READING_ID = ENTRY_ID;
export const MAX_READING_GOAL = 9999;

const BOOK_ID = /^b_[0-9a-f]{20}$/;

export function myReadsId(): string {
  return "mr_" + crypto.randomUUID().replaceAll("-", "");
}

export function today(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part, i) => String(part).padStart(i ? 2 : 4, "0")).join("-");
}

export function readingFields(startedOn: string | null, read = false): ReadingFields {
  return { startedOn, read, finishedOn: null, stars: null, review: "" };
}

export function currentReading(entry: MyRead): Reading | undefined {
  return entry.readings.findLast((reading) => !reading.read) ?? entry.readings.at(-1);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function date(value: unknown): value is string | null {
  if (value === null) return true;
  if (!id(value, /^\d{4}-\d{2}-\d{2}$/)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function parseReadingFields(value: unknown): Partial<ReadingFields> | null {
  if (!record(value)) return null;
  const fields: Partial<ReadingFields> = {};
  if ("startedOn" in value) {
    if (!date(value.startedOn)) return null;
    fields.startedOn = value.startedOn;
  }
  if ("finishedOn" in value) {
    if (!date(value.finishedOn)) return null;
    fields.finishedOn = value.finishedOn;
  }
  if ("read" in value) {
    if (typeof value.read !== "boolean") return null;
    fields.read = value.read;
  }
  if ("stars" in value) {
    if (value.stars !== null && (typeof value.stars !== "number" || !Number.isInteger(value.stars) || value.stars < 1 || value.stars > 5)) return null;
    fields.stars = value.stars;
  }
  if ("review" in value) {
    if (!text(value.review, 4000)) return null;
    fields.review = value.review;
  }
  return fields;
}

function parseReading(value: unknown): Reading | null {
  if (!record(value) || !id(value.id, ID)) return null;
  const fields = parseReadingFields(value);
  if (value.format !== undefined && value.format !== "audio") return null;
  return fields && Object.keys(fields).length === 5
    ? { id: value.id, ...fields as ReadingFields, ...(value.format === "audio" ? { format: "audio" as const } : {}) } : null;
}

export function parseMyReadsOperation(value: unknown): MyReadsOperation | null {
  if (!record(value) || !id(value.id, ID) || !id(value.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) || Number.isNaN(Date.parse(value.at))) return null;
  const base = { id: value.id, at: value.at };
  if (value.kind === "auto") {
    return id(value.bookId, BOOK_ID) && date(value.startedOn) ? { ...base, kind: "auto", bookId: value.bookId, startedOn: value.startedOn } : null;
  }
  if (value.kind === "auto-audio") {
    return id(value.audiobookId, AUDIOBOOK_ID) && (value.bookId === null || id(value.bookId, BOOK_ID)) && date(value.startedOn)
      ? { ...base, kind: "auto-audio", audiobookId: value.audiobookId, bookId: value.bookId, startedOn: value.startedOn } : null;
  }
  if (value.kind === "goal") {
    const { year, target } = value;
    if (typeof year !== "number" || !Number.isInteger(year) || year < 1 || year > 9999) return null;
    if (target !== null && (typeof target !== "number" || !Number.isInteger(target) || target < 1 || target > MAX_READING_GOAL)) return null;
    return { ...base, kind: "goal", year, target };
  }
  if (!id(value.entryId, ENTRY_ID)) return null;
  const target = { ...base, entryId: value.entryId };
  switch (value.kind) {
    case "add":
    case "plan": {
      if (!id(value.entryId, ID) || !text(value.title, 240) || !text(value.author, 160)) return null;
      if (value.bookId !== undefined && !id(value.bookId, BOOK_ID)) return null;
      const catalogId = value.catalogId;
      if (catalogId !== undefined && (typeof catalogId !== "number" || !Number.isSafeInteger(catalogId) || catalogId < 1 || catalogId > 2147483647)) return null;
      if (!value.title.trim() && (!value.bookId || catalogId)) return null;
      const details = { ...target, title: value.title.trim(), author: value.author.trim(),
        ...(value.bookId ? { bookId: value.bookId } : {}), ...(catalogId !== undefined ? { catalogId } : {}) };
      if (value.kind === "plan") return { ...details, kind: "plan" };
      const reading = parseReading(value.reading);
      return reading ? { ...target, kind: "add", title: details.title, author: details.author, reading,
        ...(details.bookId ? { bookId: details.bookId } : {}), ...(catalogId !== undefined ? { catalogId } : {}) } : null;
    }
    case "reading":
    case "start": {
      const reading = parseReading(value.reading);
      return reading ? { ...target, kind: value.kind, reading } : null;
    }
    case "edit": {
      const fields = parseReadingFields(value.fields);
      return fields && id(value.readingId, READING_ID) ? { ...target, kind: "edit", readingId: value.readingId, fields } : null;
    }
    case "link":
      return id(value.bookId, BOOK_ID) && (value.combineWith === null || id(value.combineWith, ENTRY_ID))
        ? { ...target, kind: "link", bookId: value.bookId, combineWith: value.combineWith } : null;
    case "remove":
      return { ...target, kind: "remove" };
    default:
      return null;
  }
}

/** Follow a confirmed merge so a change queued on another device can still reach its reading. */
export function resolveMyRead(entries: readonly MyRead[], entryId: string): MyRead | undefined {
  let entry = entries.find((item) => item.id === entryId);
  for (let remaining = entries.length; entry?.mergedInto && remaining > 0; remaining--) {
    const next = entry.mergedInto;
    entry = entries.find((item) => item.id === next);
  }
  return entry?.mergedInto ? undefined : entry;
}

type Identity = { title: string; author: string | null; catalogId?: number | null };

export function plannedMatch(entries: readonly MyRead[], book: Identity | undefined): MyRead | undefined {
  if (!book) return undefined;
  const title = normalizeTitle(book.title);
  const author = normalizeAuthor(book.author ?? "");
  const matches = entries.filter((entry) => !entry.removed && !entry.bookId && !entry.audiobookId && !entry.readings.length &&
    (book.catalogId && entry.catalogId ? book.catalogId === entry.catalogId
      : title && author && title === normalizeTitle(entry.title) && author === normalizeAuthor(entry.author)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function applyGoal(goals: ReadingGoals, operation: Extract<MyReadsOperation, { kind: "goal" }>): ReadingGoals {
  const next = { ...goals };
  if (operation.target === null) delete next[operation.year];
  else next[operation.year] = operation.target;
  return next;
}

export function finishedReadings(entry: MyRead, year: number, through = today()): Reading[] {
  return entry.removed ? [] : entry.readings.filter((reading) => reading.read && reading.finishedOn &&
    Number(reading.finishedOn.slice(0, 4)) === year && reading.finishedOn <= through);
}

function newEntry(id: string, at: string, details: Pick<MyRead, "bookId" | "audiobookId" | "catalogId" | "title" | "author">, reading?: Reading): MyRead {
  return { id, ...details, changedAt: at, readings: reading ? [reading] : [], removed: false, mergedInto: null };
}

type Applied = { changed: MyRead[]; error?: string };
const noChange: Applied = { changed: [] };

function startPlanned(entry: MyRead, operation: MyReadsOperation, reading: Reading): MyRead {
  return { ...entry, changedAt: operation.at, readings: [reading] };
}

function promote(entry: MyRead, automaticId: string, operation: MyReadsOperation, reading: Reading, bookId: string | null, audiobookId?: string): Applied {
  const updated = { ...startPlanned(entry, operation, reading), bookId, ...(audiobookId ? { audiobookId } : {}) };
  if (entry.id === automaticId) return { changed: [updated] };
  // A device that started while offline can have already queued edits using its automatic ID.
  const alias = newEntry(automaticId, operation.at, { bookId: null, title: "", author: "" });
  return { changed: [updated, { ...alias, removed: true, mergedInto: entry.id }] };
}

/** Apply the same narrowly scoped command on the device and on the server. */
export function applyMyReads(entries: readonly MyRead[], operation: MyReadsOperation, identity?: Identity): Applied {
  if (operation.kind === "goal") return noChange;
  if (operation.kind === "auto") {
    const entryId = "auto_" + operation.bookId;
    const linked = entries.find((item) => item.bookId === operation.bookId || item.id === entryId);
    if (linked?.removed || linked?.readings.length) return noChange;
    const planned = linked ?? plannedMatch(entries, identity);
    const reading = { id: entryId, ...readingFields(operation.startedOn) };
    return planned ? promote(planned, entryId, operation, reading, operation.bookId)
      : { changed: [newEntry(entryId, operation.at, { bookId: operation.bookId, title: "", author: "" }, reading)] };
  }
  if (operation.kind === "auto-audio") {
    const entryId = "auto_" + operation.audiobookId;
    const linked = entries.find((item) => item.audiobookId === operation.audiobookId || item.id === entryId ||
      (operation.bookId && item.bookId === operation.bookId));
    if (linked?.removed || (linked?.audiobookId && linked.audiobookId !== operation.audiobookId)) return noChange;
    if (linked?.readings.length) return linked.audiobookId ? noChange : { changed: [{ ...linked, audiobookId: operation.audiobookId }] };
    const reading = { id: entryId, format: "audio" as const, ...readingFields(operation.startedOn) };
    const planned = linked ?? plannedMatch(entries, identity);
    return planned ? promote(planned, entryId, operation, reading, operation.bookId, operation.audiobookId)
      : { changed: [newEntry(entryId, operation.at, { bookId: operation.bookId, audiobookId: operation.audiobookId, title: "", author: "" }, reading)] };
  }
  let entry = resolveMyRead(entries, operation.entryId);
  if (operation.kind === "add" || operation.kind === "plan") {
    const byBook = operation.bookId && entries.find((item) => item.bookId === operation.bookId);
    const byCatalog = operation.catalogId && entries.find((item) => !item.mergedInto && item.catalogId === operation.catalogId);
    if (byBook && byCatalog && byBook.id !== byCatalog.id) return { changed: [], error: "Match the two entries in My Reads first." };
    entry ??= byBook || byCatalog || undefined;
    if (entry?.readings.length) return (operation.kind === "plan" && !entry.removed) ||
      (operation.kind === "add" && entry.readings.some((item) => item.id === operation.reading.id)) ? noChange
      : { changed: [], error: "This book already has a reading entry. Open it in My Reads." };
    const reading = operation.kind === "add" ? operation.reading : undefined;
    if (entry && !entry.removed && operation.kind === "plan" &&
        (!operation.bookId || entry.bookId) && (!operation.catalogId || entry.catalogId)) return noChange;
    const catalogId = operation.catalogId ?? entry?.catalogId;
    const details = { bookId: operation.bookId ?? entry?.bookId ?? null,
      title: operation.title || entry?.title || "", author: operation.author || entry?.author || "",
      ...(catalogId ? { catalogId } : {}), ...(entry?.audiobookId ? { audiobookId: entry.audiobookId } : {}) };
    return { changed: [newEntry(entry?.id ?? operation.entryId, operation.at, details, reading)] };
  }
  if (!entry) return { changed: [], error: "That entry is no longer available." };
  if (entry.removed && operation.kind !== "reading" && operation.kind !== "link") return noChange;
  const next = { ...entry, changedAt: entry.changedAt > operation.at ? entry.changedAt : operation.at };
  switch (operation.kind) {
    case "start":
      if (entry.readings.length) return noChange;
      next.readings = [operation.reading];
      break;
    case "reading":
      if (entry.readings.some((reading) => reading.id === operation.reading.id)) return noChange;
      next.removed = false;
      next.readings = [...entry.readings, operation.reading];
      break;
    case "edit": {
      const reading = entry.readings.find((item) => item.id === operation.readingId);
      if (!reading) return { changed: [], error: "That reading is no longer available." };
      const edited = { ...reading, ...operation.fields };
      next.readings = !reading.read && edited.read
        ? [...entry.readings.filter((item) => item.id !== edited.id), edited]
        : entry.readings.map((item) => item.id === edited.id ? edited : item);
      break;
    }
    case "remove":
      if (entry.id !== operation.entryId) return noChange;
      next.removed = true;
      break;
    case "link": {
      if (entry.bookId && entry.bookId !== operation.bookId) return { changed: [], error: "This entry is already linked to a different ebook." };
      const existing = entries.find((item) => item.bookId === operation.bookId && item.id !== entry.id);
      next.bookId = operation.bookId;
      next.removed = false;
      if (!existing) break;
      const expected = operation.combineWith ? resolveMyRead(entries, operation.combineWith) : undefined;
      if (expected?.id !== existing.id) return { changed: [], error: "That ebook is already in My Reads. Review the match before combining." };
      // Keep the manually entered entry and all distinct readings. Redirect edits from devices that have the old ID.
      const known = new Set(entry.readings.map(({ id }) => id));
      next.readings = [...existing.readings.filter(({ id }) => !known.has(id)), ...entry.readings];
      next.audiobookId ??= existing.audiobookId;
      next.catalogId ??= existing.catalogId;
      return { changed: [{ ...existing, bookId: null, audiobookId: undefined, readings: [], removed: true, mergedInto: entry.id }, next] };
    }
  }
  return { changed: [next] };
}

export function updateMyReads(entries: readonly MyRead[], changed: readonly MyRead[]): MyRead[] {
  const next = new Map(entries.map((entry) => [entry.id, entry]));
  for (const entry of changed) next.set(entry.id, entry);
  return [...next.values()];
}
