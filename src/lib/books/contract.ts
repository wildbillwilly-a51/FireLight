// What the scan and the importer child agree on: formats, limits, the
// importer version, and how a file is recognised as unchanged. Kept apart from
// the decoders so the server (scan.ts) never loads them; the PDF decoder in
// particular pulls in pdf.js, which only the importer child needs.

/** Formats FireLight imports. */
export type ImportFormat = "epub" | "txt" | "mobi" | "azw3" | "rtf" | "pdf";

/** File extensions read as each format. */
export const BOOK_FORMATS: Readonly<Record<string, ImportFormat>> = {
  ".epub": "epub",
  ".txt": "txt",
  ".mobi": "mobi",
  ".prc": "mobi",
  ".azw": "mobi",
  ".azw3": "azw3",
  ".rtf": "rtf",
  ".pdf": "pdf",
};

/** Recognised but not imported; listed for the owner, never silently dropped. */
export const LATER_FORMATS: Readonly<Record<string, string>> = {
  ".kfx": "KFX",
  ".fb2": "FB2",
  ".cbz": "CBZ",
  ".cbr": "CBR",
  ".doc": "Word",
  ".docx": "Word",
  ".lit": "LIT",
};

/** Which copy of a book is preferred, best first. */
export const FORMAT_RANK: Readonly<Record<string, number>> = { epub: 0, azw3: 1, mobi: 2, rtf: 3, pdf: 4, txt: 5 };

/**
 * Bump when the import of the same bytes would change; applies to new files
 * and to files an older version refused or could not read.
 * 2: per-book text limit 5 → 12 MB. 3: MOBI, AZW3, RTF and PDF.
 */
export const IMPORTER_VERSION = 3;

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_TEXT_BYTES = 20 * 1024 * 1024;
export const MAX_COVER_THUMBNAIL_BYTES = 128 * 1024;

/** The largest file of a format FireLight reads (text-like formats are smaller). */
export function maxBytesFor(format: string): number {
  return format === "txt" || format === "rtf" ? MAX_TEXT_BYTES : MAX_FILE_BYTES;
}

export type ImportRequest = {
  /** Absolute path of the file. */
  path: string;
  /** Real path of the books folder. */
  root: string;
  format: ImportFormat;
  size: number;
  mtimeMs: number;
  dev: string;
  ino: string;
};

export function sameFile(
  stat: { size: bigint; mtimeMs: bigint; dev: bigint; ino: bigint },
  expected: { size: number; mtimeMs: number; dev: string; ino: string },
): boolean {
  return (
    Number(stat.size) === expected.size &&
    Number(stat.mtimeMs) === expected.mtimeMs &&
    String(stat.dev) === expected.dev &&
    String(stat.ino) === expected.ino
  );
}
