// The internal interface every book source implements (Sample Library now,
// uploaded books later). Identifiers are the source's own ("external") ids.
// FireLight derives its own stable ids from them when it stores a copy.

export type SourceKind = "fixture" | "bookfiles";

/** One series: a sample library story (project). */
export type SourceSeries = {
  externalId: string;
  title: string;
  /** Position in the source's own listing. */
  sourceOrder: number;
};

/** One book: a sample library run. Listed in started order. */
export type SourceBook = {
  externalId: string;
  title: string;
  /** Position within its series, in the order the books were started. */
  sourceOrder: number;
  archived: boolean;
  /** Changes whenever the book's accepted chapters change (sample library canon_revision). */
  revision: string;
  acceptedChapters: number;
  lastAcceptance: string | null;
};

/** One accepted chapter's metadata, without its text. */
export type SourceChapterMeta = {
  number: number;
  title: string;
  /** The exact accepted version (sample library draft id). */
  versionId: string;
  /** SHA-256 (hex) of the chapter's UTF-8 text. */
  sha256: string;
  words: number;
  chars: number;
  /** When this version was saved, if known (ISO 8601). */
  savedAt: string | null;
};

export type BookRef = { series: string; book: string };

export interface BookSource {
  readonly kind: SourceKind;
  listSeries(): Promise<SourceSeries[]>;
  listBooks(series: string): Promise<SourceBook[]>;
  listChapters(ref: BookRef, revision: string): Promise<SourceChapterMeta[]>;
  /** The chapter's full text. Implementations verify it against `sha256`. */
  readChapter(ref: BookRef, chapter: SourceChapterMeta): Promise<string>;
}

export class SourceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SourceError";
    this.code = code;
  }
}
