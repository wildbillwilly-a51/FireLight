// Imports one book file (run inside the importer child, src/lib/books/worker.ts,
// and directly by unit tests). The file is opened without following a
// symlink, must lie inside the books folder, and must still be the file the
// scan saw (device, inode, size, modification time) before and after reading.

import { closeSync, constants, fstatSync, openSync, realpathSync } from "node:fs";
import path from "node:path";
import type { DecodedBook, ImportedBook } from "./chapters.ts";
import { maxBytesFor, sameFile, type ImportRequest } from "./contract.ts";
import { coverThumbnail } from "./cover.ts";
import { importEpub } from "./epub.ts";
import { BookError, type BookErrorCode } from "./errors.ts";
import { importMobi } from "./mobi.ts";
import { importRtf } from "./rtf.ts";
import { importText } from "./txt.ts";
import { fileSource, type ByteSource } from "./zip.ts";

export { IMPORTER_VERSION, MAX_FILE_BYTES, sameFile, type ImportFormat, type ImportRequest } from "./contract.ts";

export type ImportResult =
  | { ok: true; book: ImportedBook }
  | { ok: false; code: BookErrorCode; message: string; transient: boolean };

const TRANSIENT: ReadonlySet<BookErrorCode> = new Set(["timeout", "crashed", "changed", "unreadable"]);

export async function importFile(request: ImportRequest): Promise<ImportResult> {
  try {
    return { ok: true, book: await importOpened(request) };
  } catch (error) {
    if (error instanceof BookError) return { ok: false, code: error.code, message: error.message, transient: TRANSIENT.has(error.code) };
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "EACCES" || code === "EPERM" || code === "ELOOP" || code === "EIO") {
      return { ok: false, code: "unreadable", message: "The file could not be read.", transient: true };
    }
    return { ok: false, code: "bad_book", message: "The book could not be read.", transient: false };
  }
}

async function importOpened(request: ImportRequest): Promise<ImportedBook> {
  // Match the native realpath used by the server for the import root.
  // On Windows, the JavaScript implementation can return 8.3 path names.
  const real = realpathSync.native(request.path);
  if (!real.startsWith(request.root.endsWith(path.sep) ? request.root : request.root + path.sep)) {
    throw new BookError("unreadable", "The file is outside the books folder.");
  }
  const fd = openSync(request.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new BookError("unreadable", "Not a regular file.");
    if (!sameFile(stat, request)) throw new BookError("changed", "The file changed while it was being read.");
    if (request.size > maxBytesFor(request.format)) throw new BookError("too_large", "The file is too large.");
    const source = fileSource(fd, request.size);
    const { coverImage, ...book } = await decode(request, source);
    const cover = await coverThumbnail(coverImage);
    // Written to while it was read: the result may mix old and new bytes.
    if (!sameFile(fstatSync(fd, { bigint: true }), request)) throw new BookError("changed", "The file changed while it was being read.");
    return cover ? { ...book, cover } : book;
  } finally {
    closeSync(fd);
  }
}

async function decode(request: ImportRequest, source: ByteSource): Promise<DecodedBook> {
  switch (request.format) {
    case "epub":
      return importEpub(source);
    case "mobi":
    case "azw3":
      return importMobi(source, request.path);
    case "txt":
      return importText(readAll(source), request.path);
    case "rtf":
      return importRtf(readAll(source), request.path);
    case "pdf": {
      // pdf.js is loaded only for PDFs, and only in the importer child.
      const { importPdf } = await import("./pdf.ts");
      return importPdf(readAll(source), request.path);
    }
    default:
      throw new BookError("unsupported", "This kind of file is not supported.");
  }
}

function readAll(source: ByteSource): Buffer {
  const data = source.read(0, source.size);
  if (data.length !== source.size) throw new BookError("changed", "The file changed while it was being read.");
  return data;
}
