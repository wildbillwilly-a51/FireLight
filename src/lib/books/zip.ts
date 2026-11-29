// A small, bounded ZIP reader for EPUB containers (docs/architecture.md
// "The importer and its limits"). It reads the central directory from the end
// of the file and inflates only the entries asked for, each with a hard output
// limit, so a lying size header or a zip bomb cannot exhaust memory.

import { readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { BookError } from "./errors.ts";

/** Reads bytes by position, so the archive is never held in memory whole. */
export type ByteSource = { size: number; read(position: number, length: number): Buffer };

export function bufferSource(data: Buffer): ByteSource {
  return { size: data.length, read: (position, length) => data.subarray(position, Math.min(data.length, position + length)) };
}

export function fileSource(fd: number, size: number): ByteSource {
  return {
    size,
    read(position, length) {
      const want = Math.max(0, Math.min(length, size - position));
      const buffer = Buffer.alloc(want);
      let done = 0;
      while (done < want) {
        const got = readSync(fd, buffer, done, want - done, position + done);
        if (got === 0) break;
        done += got;
      }
      return done === want ? buffer : buffer.subarray(0, done);
    },
  };
}

export type ZipLimits = {
  maxEntries: number;
  /** Largest single entry, after inflating. */
  maxEntryBytes: number;
  /** All inflated entries together, for one archive. */
  maxTotalBytes: number;
  /** Inflated ÷ compressed above this (for entries over 1 MB) is a zip bomb. */
  maxRatio: number;
};

export const ZIP_LIMITS: ZipLimits = {
  maxEntries: 10_000,
  maxEntryBytes: 8 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxRatio: 200,
};

export type ZipEntry = {
  name: string;
  method: number;
  encrypted: boolean;
  compressedSize: number;
  size: number;
  localOffset: number;
};

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export class ZipReader {
  readonly entries: Map<string, ZipEntry>;
  private readonly source: ByteSource;
  private readonly limits: ZipLimits;
  private inflated = 0;

  constructor(source: ByteSource | Buffer, limits: ZipLimits = ZIP_LIMITS) {
    this.source = Buffer.isBuffer(source) ? bufferSource(source) : source;
    this.limits = limits;
    this.entries = readDirectory(this.source, limits);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** An entry's bytes, inflated within the limits. */
  read(name: string): Buffer {
    const entry = this.entries.get(name);
    if (!entry) throw new BookError("bad_book", `The book is missing ${name}.`);
    if (entry.encrypted) throw new BookError("drm", "The book is encrypted (DRM).");
    const { maxEntryBytes, maxTotalBytes, maxRatio } = this.limits;
    if (entry.size > maxEntryBytes) throw new BookError("too_large", "A part of the book is too large.");
    if (this.inflated + entry.size > maxTotalBytes) throw new BookError("too_large", "The book's text is too large.");
    if (entry.size > 1024 * 1024 && entry.size > entry.compressedSize * maxRatio) {
      throw new BookError("zip_bomb", "The book is compressed suspiciously well (zip bomb).");
    }
    const at = entry.localOffset;
    const header = this.source.read(at, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== LOCAL) throw new BookError("bad_zip", "The book file is damaged.");
    // The local header must agree with the central directory.
    const localMethod = header.readUInt16LE(8);
    const localFlags = header.readUInt16LE(6);
    if (localMethod !== entry.method || (localFlags & 1) !== (entry.encrypted ? 1 : 0)) {
      throw new BookError("bad_zip", "The book file's headers disagree.");
    }
    const start = at + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const end = start + entry.compressedSize;
    if (end > this.source.size) throw new BookError("bad_zip", "The book file is damaged.");
    if (entry.compressedSize > this.limits.maxEntryBytes * 2) throw new BookError("too_large", "A part of the book is too large.");
    const raw = this.source.read(start, entry.compressedSize);
    if (raw.length !== entry.compressedSize) throw new BookError("bad_zip", "The book file is damaged.");
    let out: Buffer;
    if (entry.method === 0) {
      out = raw;
    } else if (entry.method === 8) {
      // One byte over the declared size proves the header lied.
      const cap = Math.min(maxEntryBytes, maxTotalBytes - this.inflated, entry.size) + 1;
      try {
        out = inflateRawSync(raw, { maxOutputLength: cap });
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) {
          throw new BookError("zip_bomb", "A part of the book is larger than its header says.");
        }
        throw new BookError("bad_zip", "The book file is damaged.");
      }
    } else {
      throw new BookError("bad_zip", "The book uses an unsupported compression method.");
    }
    if (out.length !== entry.size) throw new BookError("zip_bomb", "A part of the book is not the size its header says.");
    this.inflated += out.length;
    return out;
  }

  text(name: string): string {
    return decodeText(this.read(name));
  }
}

function readDirectory(source: ByteSource, limits: ZipLimits): Map<string, ZipEntry> {
  if (source.size < 22) throw new BookError("bad_zip", "The file is not a ZIP archive.");
  // The end record is in the last 64 KB + 22 bytes (its comment is at most 64 KB).
  const tailStart = Math.max(0, source.size - 22 - 65_535);
  const tail = source.read(tailStart, source.size - tailStart);
  let found = -1;
  for (let at = tail.length - 22; at >= 0; at -= 1) {
    if (tail.readUInt32LE(at) === EOCD) {
      found = at;
      break;
    }
  }
  if (found < 0) throw new BookError("bad_zip", "The file is not a ZIP archive.");
  const eocd = tailStart + found;
  const count = tail.readUInt16LE(found + 10);
  const size = tail.readUInt32LE(found + 12);
  const offset = tail.readUInt32LE(found + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new BookError("bad_zip", "Very large (ZIP64) archives are not supported.");
  }
  if (count > limits.maxEntries) throw new BookError("too_large", "The book has too many parts.");
  if (offset + size > eocd) throw new BookError("bad_zip", "The book file is damaged.");
  if (size > 16 * 1024 * 1024) throw new BookError("too_large", "The book's table of parts is too large.");
  const data = source.read(offset, size);
  if (data.length !== size) throw new BookError("bad_zip", "The book file is damaged.");

  const entries = new Map<string, ZipEntry>();
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > size || data.readUInt32LE(at) !== CENTRAL) throw new BookError("bad_zip", "The book file is damaged.");
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const compressedSize = data.readUInt32LE(at + 20);
    const uncompressed = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const localOffset = data.readUInt32LE(at + 42);
    if (at + 46 + nameLength + extraLength + commentLength > size) throw new BookError("bad_zip", "The book file is damaged.");
    const nameBytes = data.subarray(at + 46, at + 46 + nameLength);
    // Bit 11: UTF-8 names. Older tools write CP437; treat those as Latin-1.
    const rawName = flags & 0x800 ? nameBytes.toString("utf8") : nameBytes.toString("latin1");
    at += 46 + nameLength + extraLength + commentLength;
    if (rawName.includes("\0")) throw new BookError("bad_zip", "The book has a damaged part name.");
    const name = rawName.replaceAll("\\", "/");
    if (name.endsWith("/")) continue; // a folder
    if (entries.has(name)) throw new BookError("bad_zip", "The book has two parts with the same name.");
    entries.set(name, { name, method, encrypted: (flags & 1) === 1, compressedSize, size: uncompressed, localOffset });
  }
  return entries;
}

/** UTF-8 (with or without BOM), UTF-16 with a BOM, else Windows-1252. */
export function decodeText(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
