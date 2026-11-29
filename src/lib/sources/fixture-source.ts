// Synthetic stories for development and tests. All prose is generated here
// from word lists; real chapter text never goes into the repository.

import { sha256Hex } from "../hash.ts";
import {
  SourceError,
  type BookRef,
  type BookSource,
  type SourceBook,
  type SourceChapterMeta,
  type SourceSeries,
} from "./types.ts";

type FixtureBook = {
  id: string;
  title: string;
  archived?: boolean;
  /** Chapter count at stage 1 and stage 2. */
  chapters: [number, number];
  /** Chapters whose accepted text is replaced at stage 2. */
  revisedAtStage2?: number[];
};

type FixtureSeries = { id: string; title: string; books: FixtureBook[] };

const LIBRARY: FixtureSeries[] = [
  {
    id: "fixture-lantern-road",
    title: "The Lantern Road",
    books: [
      { id: "run-original", title: "The Lantern Road", chapters: [12, 12] },
      // Still being written: gains a chapter at stage 2.
      { id: "run-second-telling", title: "The Lantern Road: Second Telling", chapters: [7, 8] },
    ],
  },
  {
    id: "fixture-salt-and-cinder",
    title: "Salt and Cinder",
    books: [
      // A few dozen chapters; chapter 3 is revised at stage 2.
      { id: "run-original", title: "Salt and Cinder", chapters: [30, 30], revisedAtStage2: [3] },
    ],
  },
  {
    id: "fixture-glass-orchard",
    title: "The Glass Orchard",
    books: [
      { id: "run-original", title: "The Glass Orchard", chapters: [5, 5] },
      { id: "run-abandoned", title: "The Glass Orchard: Abandoned Draft", archived: true, chapters: [3, 3] },
    ],
  },
];

const BASE_TIME = Date.UTC(2026, 8, 1, 12, 0, 0);
const HOUR = 3_600_000;

export type FixtureStage = 1 | 2;

export class FixtureSource implements BookSource {
  readonly kind = "fixture" as const;
  private readonly stageOf: () => FixtureStage;
  /** Count of readChapter calls, for tests that check sync efficiency. */
  reads = 0;

  /** `stage` may be a function so end-to-end tests can advance the library while the server runs. */
  constructor(options: { stage?: FixtureStage | (() => FixtureStage) } = {}) {
    const stage = options.stage ?? 1;
    this.stageOf = typeof stage === "function" ? stage : () => stage;
  }

  private get stage(): FixtureStage {
    return this.stageOf();
  }

  async listSeries(): Promise<SourceSeries[]> {
    return LIBRARY.map((series, index) => ({
      externalId: series.id,
      title: series.title,
      sourceOrder: index,
    }));
  }

  async listBooks(seriesId: string): Promise<SourceBook[]> {
    const series = findSeries(seriesId);
    const seriesIndex = LIBRARY.indexOf(series);
    return series.books.map((book, index) => {
      const count = this.chapterCount(book);
      return {
        externalId: book.id,
        title: book.title,
        sourceOrder: index,
        archived: Boolean(book.archived),
        revision: String(this.revisionOf(book)),
        acceptedChapters: count,
        lastAcceptance: iso(savedTime(seriesIndex, index, count)),
      };
    });
  }

  async listChapters(ref: BookRef, revision: string): Promise<SourceChapterMeta[]> {
    const { series, book, seriesIndex, bookIndex } = findBook(ref);
    if (revision !== String(this.revisionOf(book))) {
      throw new SourceError("stale_revision", "The book changed while it was being listed.");
    }
    const result: SourceChapterMeta[] = [];
    for (let number = 1; number <= this.chapterCount(book); number += 1) {
      const version = this.versionOf(book, number);
      const text = chapterText(series.id, book.id, number, version);
      result.push({
        number,
        title: chapterTitle(series.id, book.id, number),
        versionId: versionId(series.id, book.id, number, version),
        sha256: sha256Hex(text),
        words: text.split(/\s+/).filter(Boolean).length,
        chars: text.length,
        savedAt: iso(savedTime(seriesIndex, bookIndex, number) + (version - 1) * 400 * HOUR),
      });
    }
    return result;
  }

  async readChapter(ref: BookRef, chapter: SourceChapterMeta): Promise<string> {
    const { series, book } = findBook(ref);
    if (chapter.number < 1 || chapter.number > this.chapterCount(book)) {
      throw new SourceError("chapter_not_found", `Chapter ${chapter.number} is not accepted.`);
    }
    const version = this.versionOf(book, chapter.number);
    if (versionId(series.id, book.id, chapter.number, version) !== chapter.versionId) {
      throw new SourceError("version_changed", "The chapter was revised; list it again.");
    }
    this.reads += 1;
    const text = chapterText(series.id, book.id, chapter.number, version);
    if (sha256Hex(text) !== chapter.sha256) {
      throw new SourceError("hash_mismatch", "Chapter text did not match its hash.");
    }
    return text;
  }

  private chapterCount(book: FixtureBook): number {
    return book.chapters[this.stage - 1];
  }

  private versionOf(book: FixtureBook, chapter: number): number {
    return this.stage === 2 && book.revisedAtStage2?.includes(chapter) ? 2 : 1;
  }

  private revisionOf(book: FixtureBook): number {
    let revision = this.chapterCount(book);
    if (this.stage === 2) revision += book.revisedAtStage2?.length ?? 0;
    return revision;
  }
}

function findSeries(seriesId: string): FixtureSeries {
  const series = LIBRARY.find((item) => item.id === seriesId);
  if (!series) throw new SourceError("series_not_found", `No fixture series ${seriesId}.`);
  return series;
}

function findBook(ref: BookRef) {
  const series = findSeries(ref.series);
  const book = series.books.find((item) => item.id === ref.book);
  if (!book) throw new SourceError("book_not_found", `No fixture book ${ref.book}.`);
  return { series, book, seriesIndex: LIBRARY.indexOf(series), bookIndex: series.books.indexOf(book) };
}

function savedTime(seriesIndex: number, bookIndex: number, chapter: number): number {
  return BASE_TIME + seriesIndex * 2_000 * HOUR + bookIndex * 300 * HOUR + chapter * 20 * HOUR;
}

function iso(time: number): string {
  return new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function versionId(series: string, book: string, chapter: number, version: number): string {
  return `fx-${sha256Hex(`${series}/${book}/${chapter}/${version}`).slice(0, 24)}`;
}

// ---------------------------------------------------------------------------
// Deterministic synthetic prose

const TITLE_WORDS = [
  "Ember", "Harbor", "Ledger", "Winter", "Thread", "Orchard", "Lantern", "Tide", "Hollow",
  "Signal", "Ash", "Meridian", "Copper", "Quiet", "Ferry", "Archive", "Salt", "Glass",
];
const NAMES = ["Mara", "Tobin", "Ilse", "Corwen", "Juno", "Petra", "Abel", "Sefa"];
const PLACES = ["the ferry landing", "the old mill", "the north road", "the archive stairs", "the orchard wall", "the harbor office"];
const VERBS = ["watched", "followed", "remembered", "counted", "carried", "answered", "studied", "ignored", "mended", "crossed"];
const OBJECTS = ["the lantern", "a folded letter", "the ledger", "the copper key", "a bundle of rope", "the map", "the last of the bread", "the tide tables"];
const DETAILS = [
  "while the rain settled into the gutters",
  "as if the morning had been arranged for someone else",
  "without looking up",
  "the way a person checks a lock twice",
  "before the bells began",
  "in the grey light over the water",
  "and said nothing for a long while",
  "until the street went still",
];
const LINES = [
  "“We should have left an hour ago,”",
  "“It isn’t yours to keep,”",
  "“Tell me what you saw,”",
  "“Not tonight,”",
  "“The road will still be there,”",
];

function rng(seedText: string): () => number {
  let seed = parseInt(sha256Hex(seedText).slice(0, 8), 16) >>> 0;
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function chapterTitle(series: string, book: string, chapter: number): string {
  const random = rng(`title/${series}/${book}/${chapter}`);
  return `Chapter ${chapter}: The ${pick(random, TITLE_WORDS)} ${pick(random, TITLE_WORDS)}`;
}

function sentence(random: () => number): string {
  const name = pick(random, NAMES);
  const roll = random();
  if (roll < 0.2) {
    return `${pick(random, LINES)} ${name} said.`;
  }
  if (roll < 0.3) {
    return `${name} ${pick(random, VERBS)} ${pick(random, OBJECTS)} *${pick(random, DETAILS)}*.`;
  }
  return `${name} ${pick(random, VERBS)} ${pick(random, OBJECTS)} near ${pick(random, PLACES)} ${pick(random, DETAILS)}.`;
}

/** The chapter's full text, including the heading line sample library prose starts with. */
export function chapterText(series: string, book: string, chapter: number, version = 1): string {
  // The base text is the same for every version; a revision inserts a paragraph.
  const random = rng(`prose/${series}/${book}/${chapter}/1`);
  const paragraphs: string[] = [];
  const count = 8 + Math.floor(random() * 9);
  const sceneBreakAt = random() < 0.5 ? 3 + Math.floor(random() * (count - 4)) : -1;
  for (let index = 0; index < count; index += 1) {
    if (index === sceneBreakAt) paragraphs.push("* * *");
    const sentences = 2 + Math.floor(random() * 5);
    const parts: string[] = [];
    for (let s = 0; s < sentences; s += 1) parts.push(sentence(random));
    paragraphs.push(parts.join(" "));
  }
  if (version > 1) {
    const revision = rng(`revision/${series}/${book}/${chapter}/${version}`);
    paragraphs.splice(1, 0, `(Revised.) ${sentence(revision)}`);
  }
  return `# ${chapterTitle(series, book, chapter)}\n\n${paragraphs.join("\n\n")}\n`;
}
