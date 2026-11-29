// Kindle books: MOBI 6 and AZW3 / KF8 (docs/architecture.md, "Kindle").
//
// Adapted from foliate-js `mobi.js` (https://github.com/johnfactotum/foliate-js,
// commit 78914ae), MIT License, Copyright (c) 2022 John Factotum: the record
// layouts, PalmDOC and HUFF/CDIC decompression, index (INDX/TAGX/CNCX)
// reading, trailing-entry removal, MOBI 6 filepos handling and KF8
// skeleton/fragment reassembly follow that code. FireLight's version reads by
// position from the open file, bounds every size, count and offset, never
// decodes inline images, fonts or CSS, and produces the same documents as the EPUB
// importer, so only blocks1 text is stored.
//
// The MIT License text: Permission is hereby granted, free of charge, to any
// person obtaining a copy of this software and associated documentation files
// (the "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the following
// conditions: The above copyright notice and this permission notice shall be
// included in all copies or substantial portions of the Software. THE SOFTWARE
// IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.

import { buildChapters, publicationDate, type DecodedBook, type Metadata, type Target } from "./chapters.ts";
import { coverRaster, MAX_COVER_INPUT_BYTES } from "./cover.ts";
import { convertDocument, type Converted } from "./convert.ts";
import { BookError } from "./errors.ts";
import { namesFromFile } from "./txt.ts";
import { decodeEntities, tokenize, type Token } from "./xml.ts";
import { bufferSource, ZIP_LIMITS, type ByteSource } from "./zip.ts";

const MAX_RECORDS = 65_535;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
/** All decompressed text of one book, as for EPUB. */
const MAX_TEXT_BYTES = ZIP_LIMITS.maxTotalBytes;
/** One text record decompresses to at most 4,096 bytes in practice. */
const MAX_RECORD_TEXT = 64 * 1024;
const MAX_INDEX_ENTRIES = 100_000;
const MAX_HUFF_DEPTH = 32;
const NONE = 0xffffffff;

type Record0 = {
  compression: number;
  textRecords: number;
  encryption: number;
  encoding: number;
  version: number;
  title: Buffer;
  resourceStart: number;
  huffcdic: number;
  numHuffcdic: number;
  trailingFlags: number;
  indx: number;
  exth: Exth | null;
  kf8: { fdst: number; frag: number; skel: number; guide: number } | null;
};

type Exth = {
  creator: string[];
  title?: string;
  isbn?: string;
  asin?: string;
  language?: string;
  boundary?: number;
  coverOffset?: number;
  thumbnailOffset?: number;
  updatedTitle?: string;
  publishingDate?: string;
};

export class Pdb {
  readonly source: ByteSource;
  readonly offsets: number[];
  constructor(source: ByteSource) {
    this.source = source;
    const head = source.read(0, 78);
    if (head.length < 78) throw new BookError("bad_book", "This is not a Kindle book.");
    const type = head.subarray(60, 68).toString("latin1");
    if (type !== "BOOKMOBI") throw new BookError("bad_book", type === "TEXtREAd" ? "Plain Palm documents are not supported." : "This is not a Kindle book.");
    const count = head.readUInt16BE(76);
    if (count < 2 || count > MAX_RECORDS) throw new BookError("bad_book", "The Kindle book's record table is damaged.");
    const table = source.read(78, count * 8);
    if (table.length < count * 8) throw new BookError("bad_book", "The Kindle book's record table is damaged.");
    this.offsets = [];
    let previous = 78 + count * 8;
    for (let index = 0; index < count; index += 1) {
      const offset = table.readUInt32BE(index * 8);
      if (offset < previous || offset > source.size) throw new BookError("bad_book", "The Kindle book's record table is damaged.");
      this.offsets.push(offset);
      previous = offset;
    }
  }
  get count(): number {
    return this.offsets.length;
  }
  record(index: number, maxBytes = MAX_RECORD_BYTES): Buffer {
    if (!Number.isInteger(index) || index < 0 || index >= this.offsets.length) throw new BookError("bad_book", "The Kindle book refers to a missing record.");
    const start = this.offsets[index];
    const end = index + 1 < this.offsets.length ? this.offsets[index + 1] : this.source.size;
    if (end - start > maxBytes) throw new BookError("too_large", "A part of the Kindle book is too large.");
    const data = this.source.read(start, end - start);
    if (data.length !== end - start) throw new BookError("bad_book", "The Kindle book is truncated.");
    return data;
  }
}

const u32 = (buffer: Buffer, at: number) => (at + 4 <= buffer.length ? buffer.readUInt32BE(at) : NONE);
const u16 = (buffer: Buffer, at: number) => (at + 2 <= buffer.length ? buffer.readUInt16BE(at) : 0);

function decoderFor(encoding: number): TextDecoder {
  return new TextDecoder(encoding === 65001 ? "utf-8" : "windows-1252");
}

export function readRecord0(buffer: Buffer): Record0 {
  if (buffer.subarray(16, 20).toString("latin1") !== "MOBI") throw new BookError("bad_book", "The Kindle book has no MOBI header.");
  const headerLength = u32(buffer, 20);
  const encoding = u32(buffer, 28);
  const version = u32(buffer, 36);
  const titleOffset = u32(buffer, 84);
  const titleLength = u32(buffer, 88);
  const end = 16 + headerLength;
  const exthFlag = u32(buffer, 128);
  const record: Record0 = {
    compression: u16(buffer, 0),
    textRecords: u16(buffer, 8),
    encryption: u16(buffer, 12),
    encoding,
    version,
    title: titleOffset < buffer.length ? buffer.subarray(titleOffset, Math.min(buffer.length, titleOffset + Math.min(titleLength, 1024))) : Buffer.alloc(0),
    resourceStart: u32(buffer, 108),
    huffcdic: u32(buffer, 112),
    numHuffcdic: u32(buffer, 116),
    // Present only in longer headers.
    trailingFlags: end >= 244 ? u32(buffer, 240) : 0,
    indx: end >= 248 ? u32(buffer, 244) : NONE,
    exth: exthFlag & 0x40 ? readExth(buffer.subarray(end), encoding) : null,
    kf8: version >= 8 ? { fdst: u32(buffer, 192), frag: u32(buffer, 248), skel: u32(buffer, 252), guide: u32(buffer, 260) } : null,
  };
  if (record.trailingFlags === NONE) record.trailingFlags = 0;
  return record;
}

function readExth(buffer: Buffer, encoding: number): Exth | null {
  if (buffer.subarray(0, 4).toString("latin1") !== "EXTH") return null;
  const decoder = decoderFor(encoding);
  const count = Math.min(u32(buffer, 8), 10_000);
  const result: Exth = { creator: [] };
  let at = 12;
  for (let index = 0; index < count && at + 8 <= buffer.length; index += 1) {
    const type = buffer.readUInt32BE(at);
    const length = buffer.readUInt32BE(at + 4);
    if (length < 8 || at + length > buffer.length) break;
    const data = buffer.subarray(at + 8, at + length);
    const text = () => decodeEntities(decoder.decode(data)).replace(/\s+/g, " ").trim().slice(0, 500);
    if (type === 100) result.creator.push(text());
    else if (type === 503) result.updatedTitle = text();
    else if (type === 104) result.isbn = text();
    else if (type === 113 || type === 504) result.asin ??= text();
    else if (type === 524) result.language = text().slice(0, 20);
    else if (type === 106) result.publishingDate ??= text().slice(0, 40);
    else if (type === 121 && data.length >= 4) result.boundary = data.readUInt32BE(0);
    else if (type === 201 && data.length >= 4) result.coverOffset = data.readUInt32BE(0);
    else if (type === 202 && data.length >= 4) result.thumbnailOffset = data.readUInt32BE(0);
    at += length;
  }
  return result;
}

// --- Decompression ---------------------------------------------------------

function palmDoc(input: Buffer): Buffer {
  const out = Buffer.alloc(MAX_RECORD_TEXT);
  let length = 0;
  const put = (byte: number) => {
    if (length >= out.length) throw new BookError("zip_bomb", "A part of the Kindle book expands too much.");
    out[length++] = byte;
  };
  for (let i = 0; i < input.length; i += 1) {
    const byte = input[i];
    if (byte === 0 || (byte >= 9 && byte <= 0x7f)) put(byte);
    else if (byte <= 8) {
      for (let j = 1; j <= byte && i + j < input.length; j += 1) put(input[i + j]);
      i += byte;
    } else if (byte <= 0xbf) {
      if (i + 1 >= input.length) break;
      const pair = (byte << 8) | input[++i];
      const distance = (pair & 0x3fff) >>> 3;
      const count = (pair & 7) + 3;
      if (distance === 0 || distance > length) throw new BookError("bad_book", "The Kindle book's text is damaged.");
      for (let j = 0; j < count; j += 1) put(out[length - distance]);
    } else {
      put(32);
      put(byte ^ 0x80);
    }
  }
  return out.subarray(0, length);
}

/** 32 bits starting at a bit position (missing bytes read as zero). */
function read32(bytes: Buffer, from: number): number {
  const start = from >> 3;
  let value = 0;
  for (let i = 0; i < 5; i += 1) value = value * 256 + (bytes[start + i] ?? 0);
  return Math.floor(value / 2 ** (8 - (from & 7))) % 2 ** 32;
}

function huffCdic(pdb: Pdb, base: number, header: Record0): (input: Buffer) => Buffer {
  const huff = pdb.record(base + header.huffcdic);
  if (huff.subarray(0, 4).toString("latin1") !== "HUFF") throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
  const offset1 = u32(huff, 8);
  const offset2 = u32(huff, 12);
  if (offset1 + 1024 > huff.length || offset2 + 256 > huff.length) throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
  const table1 = Array.from({ length: 256 }, (_, i) => {
    const x = huff.readUInt32BE(offset1 + i * 4);
    return { found: (x & 0x80) !== 0, codeLength: x & 0x1f, value: x >>> 8 };
  });
  const table2: Array<[number, number]> = [[0, 0]];
  for (let i = 0; i < 32; i += 1) table2.push([huff.readUInt32BE(offset2 + i * 8), huff.readUInt32BE(offset2 + i * 8 + 4)]);

  type Entry = { data: Buffer; done: boolean; busy: boolean };
  const dictionary: Entry[] = [];
  if (header.numHuffcdic > 256) throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
  for (let r = 1; r < header.numHuffcdic; r += 1) {
    const record = pdb.record(base + header.huffcdic + r);
    if (record.subarray(0, 4).toString("latin1") !== "CDIC") throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
    const headerLength = u32(record, 4);
    const total = u32(record, 8);
    const codeLength = u32(record, 12);
    if (codeLength > 24 || total > 1 << 24) throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
    const entries = Math.min(1 << codeLength, total - dictionary.length);
    const body = record.subarray(headerLength);
    for (let i = 0; i < entries; i += 1) {
      const at = u16(body, i * 2);
      if (at + 2 > body.length) throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
      const x = body.readUInt16BE(at);
      const length = x & 0x7fff;
      if (at + 2 + length > body.length) throw new BookError("bad_book", "The Kindle book's dictionary is damaged.");
      dictionary.push({ data: body.subarray(at + 2, at + 2 + length), done: (x & 0x8000) !== 0, busy: false });
    }
  }

  // Expanded dictionary entries are kept for reuse: bounded together.
  let expanded = 0;
  const decompress = (input: Buffer, depth: number): Buffer => {
    if (depth > MAX_HUFF_DEPTH) throw new BookError("zip_bomb", "The Kindle book's dictionary nests too deeply.");
    const parts: Buffer[] = [];
    let size = 0;
    const bitLength = input.length * 8;
    for (let i = 0; i < bitLength; ) {
      const bits = read32(input, i);
      const direct = table1[bits >>> 24];
      let { codeLength, value } = direct;
      if (!direct.found) {
        while (codeLength < 32 && bits >>> (32 - codeLength) < table2[codeLength][0]) codeLength += 1;
        if (codeLength >= 33 || codeLength === 0) throw new BookError("bad_book", "The Kindle book's text is damaged.");
        value = table2[codeLength][1];
      }
      if (codeLength === 0) throw new BookError("bad_book", "The Kindle book's text is damaged.");
      i += codeLength;
      if (i > bitLength) break;
      const code = value - (bits >>> (32 - codeLength));
      const entry = dictionary[code];
      if (!entry) throw new BookError("bad_book", "The Kindle book's text is damaged.");
      if (!entry.done) {
        if (entry.busy) throw new BookError("bad_book", "The Kindle book's dictionary refers to itself.");
        entry.busy = true;
        entry.data = decompress(entry.data, depth + 1);
        expanded += entry.data.length;
        if (expanded > MAX_TEXT_BYTES) throw new BookError("zip_bomb", "The Kindle book's dictionary expands too much.");
        entry.done = true;
        entry.busy = false;
      }
      size += entry.data.length;
      if (size > MAX_RECORD_TEXT) throw new BookError("zip_bomb", "A part of the Kindle book expands too much.");
      parts.push(entry.data);
    }
    return Buffer.concat(parts, size);
  };
  return (input) => decompress(input, 0);
}

/** Text records carry trailing entries (and a multibyte tail) after the compressed data. */
function trailer(flags: number): (record: Buffer) => Buffer {
  const multibyte = flags & 1;
  let entries = 0;
  for (let x = flags >>> 1; x > 0; x >>>= 1) if (x & 1) entries += 1;
  return (record) => {
    let data = record;
    for (let i = 0; i < entries; i += 1) {
      let value = 0;
      for (const byte of data.subarray(Math.max(0, data.length - 4))) {
        if (byte & 0x80) value = 0;
        value = (value << 7) | (byte & 0x7f);
      }
      if (value > data.length) throw new BookError("bad_book", "The Kindle book's text is damaged.");
      data = data.subarray(0, data.length - value);
    }
    if (multibyte && data.length) data = data.subarray(0, Math.max(0, data.length - ((data[data.length - 1] & 3) + 1)));
    return data;
  };
}

function loadText(pdb: Pdb, base: number, header: Record0): Buffer {
  if (header.encryption !== 0) throw new BookError("drm", "The book is protected by DRM.");
  const decompress =
    header.compression === 1 ? (input: Buffer) => input
    : header.compression === 2 ? palmDoc
    : header.compression === 17480 ? huffCdic(pdb, base, header)
    : null;
  if (!decompress) throw new BookError("bad_book", "The Kindle book uses an unknown compression.");
  const strip = trailer(header.trailingFlags);
  const parts: Buffer[] = [];
  let size = 0;
  for (let i = 1; i <= header.textRecords; i += 1) {
    const text = decompress(strip(pdb.record(base + i)));
    size += text.length;
    if (size > MAX_TEXT_BYTES) throw new BookError("too_large", "The book's text is too large.");
    parts.push(text);
  }
  return Buffer.concat(parts, size);
}

// --- Index records (NCX, skeletons, fragments, guide) ------------------------

function varLen(bytes: Buffer, at: number): { value: number; length: number } {
  let value = 0;
  let length = 0;
  for (const byte of bytes.subarray(at, at + 4)) {
    value = ((value << 7) | (byte & 0x7f)) >>> 0;
    length += 1;
    if (byte & 0x80) break;
  }
  if (!length) throw new BookError("bad_book", "The Kindle book's index is damaged.");
  return { value, length };
}

type IndexEntry = { name: string; tags: Map<number, number[]> };

export function readIndex(pdb: Pdb, base: number, index: number): { entries: IndexEntry[]; cncx: Map<number, string> } {
  const head = pdb.record(base + index);
  if (head.subarray(0, 4).toString("latin1") !== "INDX") throw new BookError("bad_book", "The Kindle book's index is damaged.");
  const headerLength = u32(head, 4);
  const records = u32(head, 24);
  const encoding = u32(head, 28);
  const cncxCount = u32(head, 52);
  if (records > 10_000 || cncxCount > 10_000) throw new BookError("bad_book", "The Kindle book's index is damaged.");
  const decoder = decoderFor(encoding);
  const tagx = head.subarray(headerLength);
  if (tagx.subarray(0, 4).toString("latin1") !== "TAGX") throw new BookError("bad_book", "The Kindle book's index is damaged.");
  const tagxLength = u32(tagx, 4);
  const controlBytes = u32(tagx, 8);
  if (tagxLength > tagx.length || tagxLength < 12 || controlBytes > 16) throw new BookError("bad_book", "The Kindle book's index is damaged.");
  const tagTable: Array<[number, number, number, number]> = [];
  for (let at = 12; at + 4 <= tagxLength; at += 4) tagTable.push([tagx[at], tagx[at + 1], tagx[at + 2], tagx[at + 3]]);

  const cncx = new Map<number, string>();
  for (let i = 0; i < cncxCount; i += 1) {
    const record = pdb.record(base + index + records + i + 1);
    for (let at = 0; at < record.length; ) {
      const start = at;
      const { value, length } = varLen(record, at);
      at += length;
      cncx.set(i * 0x10000 + start, decoder.decode(record.subarray(at, at + value)));
      at += value;
    }
  }

  const entries: IndexEntry[] = [];
  for (let r = 0; r < records; r += 1) {
    const record = pdb.record(base + index + 1 + r);
    if (record.subarray(0, 4).toString("latin1") !== "INDX") throw new BookError("bad_book", "The Kindle book's index is damaged.");
    const idxt = u32(record, 20);
    const count = u32(record, 24);
    if (count > MAX_INDEX_ENTRIES || entries.length + count > MAX_INDEX_ENTRIES) throw new BookError("too_complex", "The Kindle book's index is too large.");
    for (let j = 0; j < count; j += 1) {
      const offset = u16(record, idxt + 4 + 2 * j);
      if (offset >= record.length) throw new BookError("bad_book", "The Kindle book's index is damaged.");
      const nameLength = record[offset];
      const name = record.subarray(offset + 1, offset + 1 + nameLength).toString("latin1");
      const start = offset + 1 + nameLength;
      let control = 0;
      let at = start + controlBytes;
      const found: Array<[number, number | null, number | null, number]> = [];
      for (const [tag, values, mask, end] of tagTable) {
        if (end & 1) {
          control += 1;
          continue;
        }
        const value = (record[start + control] ?? 0) & mask;
        if (value === mask) {
          let bits = 0;
          for (let m = mask; m > 0; m >>= 1) if (m & 1) bits += 1;
          if (bits > 1) {
            const v = varLen(record, at);
            found.push([tag, null, v.value, values]);
            at += v.length;
          } else found.push([tag, 1, null, values]);
        } else if (mask) {
          let shift = 0;
          for (let m = mask; (m & 1) === 0; m >>= 1) shift += 1;
          found.push([tag, value >> shift, null, values]);
        }
      }
      const tags = new Map<number, number[]>();
      for (const [tag, valueCount, valueBytes, values] of found) {
        const list: number[] = [];
        if (valueCount !== null) {
          if (valueCount * values > 1000) throw new BookError("bad_book", "The Kindle book's index is damaged.");
          for (let k = 0; k < valueCount * values; k += 1) {
            const v = varLen(record, at);
            list.push(v.value);
            at += v.length;
          }
        } else {
          let used = 0;
          while (used < (valueBytes ?? 0) && at < record.length) {
            const v = varLen(record, at);
            list.push(v.value);
            at += v.length;
            used += v.length;
          }
        }
        tags.set(tag, list);
      }
      entries.push({ name, tags });
    }
  }
  return { entries, cncx };
}

export type KindlePart = { key: string; bytes: Buffer; fragments: Array<{ fid: number; bytes: Buffer }> };

/**
 * KF8 parts: each skeleton with its fragments inserted. Everything assembled
 * together is bounded like the book's text (fragments may be shared by
 * several skeletons, so each part's own size is not enough), checked before
 * any part is built.
 */
export function assembleParts(
  text: Buffer,
  skels: Array<{ count: number; offset: number; length: number }>,
  frags: Array<{ insert: number; fid: number; offset: number; length: number }>,
): KindlePart[] {
  const parts: KindlePart[] = [];
  let next = 0;
  let total = 0;
  for (const [index, skel] of skels.entries()) {
    const own = frags.slice(next, next + skel.count);
    next += skel.count;
    if (!own.length) continue; // a skeleton without fragments is not part of the reading order
    if (skel.offset + skel.length > text.length) throw new BookError("bad_book", "The Kindle book's parts are damaged.");
    total += skel.length + own.reduce((sum, frag) => sum + Math.max(0, frag.length), 0);
    if (total > MAX_TEXT_BYTES) throw new BookError("too_large", "The book's text is too large.");
    let bytes = text.subarray(skel.offset, skel.offset + skel.length);
    const placed: KindlePart["fragments"] = [];
    for (const frag of own) {
      // Insert positions are in the finished part; fragment bytes follow the skeleton.
      const insert = frag.insert - skel.offset;
      const from = skel.offset + skel.length + frag.offset;
      if (!Number.isInteger(insert) || insert < 0 || insert > bytes.length || frag.length < 0 || from < 0 || from + frag.length > text.length) {
        throw new BookError("bad_book", "The Kindle book's parts are damaged.");
      }
      const fragBytes = text.subarray(from, from + frag.length);
      bytes = Buffer.concat([bytes.subarray(0, insert), fragBytes, bytes.subarray(insert)]);
      placed.push({ fid: frag.fid, bytes: fragBytes });
    }
    parts.push({ key: String(index), bytes, fragments: placed });
  }
  return parts;
}

// --- Books --------------------------------------------------------------------

export function importMobi(source: ByteSource | Buffer, fileName: string): DecodedBook {
  const pdb = new Pdb(Buffer.isBuffer(source) ? bufferSource(source) : source);
  let base = 0;
  let header = readRecord0(pdb.record(0));
  const first = header;
  // A joint MOBI 6 + KF8 file: read the KF8 part.
  if (header.version < 8 && header.exth?.boundary !== undefined && header.exth.boundary < NONE && header.exth.boundary < pdb.count) {
    try {
      const kf8 = readRecord0(pdb.record(header.exth.boundary));
      if (kf8.version >= 8) {
        base = header.exth.boundary;
        header = kf8;
      }
    } catch {
      // Not a usable KF8 part: the MOBI 6 part is read.
    }
  }
  if (first.encryption !== 0 || header.encryption !== 0) throw new BookError("drm", "The book is protected by DRM.");
  const text = loadText(pdb, base, header);
  const decoder = decoderFor(header.encoding);
  const metadata = metadataOf(header.exth ?? first.exth, decoder.decode(header.title), fileName);
  const format = header.kf8 ? "azw3" : "mobi";
  const parts = header.kf8 ? kf8Documents(pdb, base, header, text, decoder) : mobi6Documents(pdb, base, header, text, decoder);
  const book = buildChapters({ format, metadata, documents: parts.documents, toc: parts.toc, start: parts.start });
  // Joint MOBI/KF8 files can share the older header's image records.
  const coverImage = mobiCover(pdb, first, 0) ?? (base === 0 ? undefined : mobiCover(pdb, header, base));
  return coverImage ? { ...book, coverImage } : book;
}

function mobiCover(pdb: Pdb, header: Record0, base: number): Buffer | undefined {
  if (header.resourceStart === NONE || header.resourceStart === 0) return;
  for (const offset of [header.exth?.coverOffset, header.exth?.thumbnailOffset]) {
    if (offset === undefined || offset === NONE) continue;
    try {
      const image = coverRaster(pdb.record(base + header.resourceStart + offset, MAX_COVER_INPUT_BYTES));
      if (image) return image;
    } catch {
      // An absent or oversized image record does not affect the text.
    }
  }
}

function metadataOf(exth: Exth | null, fullName: string, fileName: string): Metadata {
  const names = namesFromFile(fileName);
  const title = exth?.updatedTitle || decodeEntities(fullName).replace(/\s+/g, " ").trim() || names.title;
  const authors = exth?.creator.filter(Boolean).length ? exth.creator.filter(Boolean) : names.author ? [names.author] : [];
  const identifiers: Metadata["identifiers"] = [];
  if (exth?.isbn) identifiers.push({ value: exth.isbn, scheme: "ISBN" });
  if (exth?.asin) identifiers.push({ value: exth.asin, scheme: "ASIN" });
  return {
    title,
    authors,
    series: null,
    seriesIndex: null,
    language: exth?.language ?? null,
    identifiers,
    published: publicationDate(exth?.publishingDate),
    authorSort: null,
  };
}

type Parts = { documents: Array<{ key: string; blocks: Converted["blocks"]; ids: Converted["ids"] }>; toc: Target[]; start: { key: string; fragment: string | null } | null };

const PAGEBREAK = /<\s*(?:mbp:)?pagebreak[^>]*>/gi;
const FILEPOS = /<[^<>]+filepos=['"]?(\d+)[^<>]*>/gi;

/** MOBI 6: sections between page breaks; filepos (byte offsets) become anchors. */
function mobi6Documents(pdb: Pdb, base: number, header: Record0, text: Buffer, decoder: TextDecoder): Parts {
  // One character per byte, so regex positions are byte offsets.
  const raw = text.toString("latin1");
  const breaks = [0, ...Array.from(raw.matchAll(PAGEBREAK), (match) => match.index ?? 0)];
  const sections = breaks.map((start, i) => ({ start, end: breaks[i + 1] ?? text.length }));
  const ncx = header.indx < NONE ? safe(() => readIndex(pdb, base, header.indx)) : null;
  const ncxPositions = (ncx?.entries ?? []).map((entry) => entry.tags.get(1)?.[0]).filter((n): n is number => n !== undefined);
  const positions = [...new Set([...Array.from(raw.matchAll(FILEPOS), (match) => Number(match[1])), ...ncxPositions])]
    .filter((n) => n >= 0 && n < text.length)
    .sort((a, b) => a - b);
  const sectionOf = (position: number) => Math.max(0, sections.findIndex((section) => section.end > position));

  const decoded = sections.map((section) => {
    const markers = positions.filter((n) => n >= section.start && n < section.end);
    const pieces: Buffer[] = [];
    let at = section.start;
    for (const n of markers) {
      pieces.push(text.subarray(at, n), Buffer.from(`<a id="filepos${n}"></a>`, "latin1"));
      at = n;
    }
    pieces.push(text.subarray(at, section.end));
    return decoder.decode(Buffer.concat(pieces)).replace(PAGEBREAK, "");
  });
  const tokensOf = decoded.map((source) => tokenize(source));

  // The guide (in the first section's head): table of contents and start.
  const guide = referencesOf(tokensOf[0]);
  let toc: Target[] = [];
  let tocSection = -1;
  // The guide's contents page is links, not reading: it is left out (with or without an NCX).
  const tocRef = guide.find((ref) => ref.type.includes("toc"));
  if (tocRef) {
    const section = sectionOf(tocRef.filepos);
    const links = tokensOf[section].filter((token) => token.type === "open" && token.name === "a" && token.attrs.filepos !== undefined).length;
    if (links >= 2) tocSection = section;
  }
  if (ncx?.entries.length) {
    toc = ncx.entries
      .filter((entry) => entry.tags.get(1)?.[0] !== undefined)
      .map((entry) => {
        const position = entry.tags.get(1)![0];
        return { key: String(sectionOf(position)), fragment: `filepos${position}`, title: decodeEntities(ncx.cncx.get(entry.tags.get(3)?.[0] ?? -1) ?? "").trim() };
      });
  } else if (tocSection >= 0) {
    {
      const links: Target[] = [];
      const tokens = tokensOf[tocSection];
      for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        if (token.type !== "open" || token.name !== "a" || token.attrs.filepos === undefined) continue;
        const position = Number(token.attrs.filepos);
        if (!Number.isFinite(position)) continue;
        links.push({ key: String(sectionOf(position)), fragment: `filepos${position}`, title: textUntil(tokens, i, "a") });
      }
      // A contents page that links to itself only is no table of contents.
      if (links.some((link) => link.key !== String(tocSection))) toc = links;
      else tocSection = -1;
    }
  }
  const documents = decoded
    .map((_, i) => ({ key: String(i), ...convertDocument(tokensOf[i]) }))
    // The contents page itself is not part of the reading order.
    .filter((doc) => doc.key !== String(tocSection));
  const startRef = guide.find((ref) => ref.type.includes("text") || ref.type.includes("start"));
  return { documents, toc, start: startRef ? { key: String(sectionOf(startRef.filepos)), fragment: `filepos${startRef.filepos}` } : null };
}

function safe<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

function referencesOf(tokens: Token[]): Array<{ type: string[]; filepos: number }> {
  const refs: Array<{ type: string[]; filepos: number }> = [];
  for (const token of tokens) {
    if (token.type === "open" && token.name === "reference" && token.attrs.filepos !== undefined) {
      const filepos = Number(token.attrs.filepos);
      if (Number.isFinite(filepos)) refs.push({ type: (token.attrs.type ?? "").toLowerCase().split(/\s+/), filepos });
    }
  }
  return refs;
}

function textUntil(tokens: Token[], open: number, name: string): string {
  let text = "";
  for (let i = open + 1; i < tokens.length && i < open + 200; i += 1) {
    const token = tokens[i];
    if (token.type === "close" && token.name === name) break;
    if (token.type === "text") text += token.text;
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

/** KF8: each skeleton with its fragments inserted is one XHTML part; the NCX gives fid/offset positions. */
function kf8Documents(pdb: Pdb, base: number, header: Record0, text: Buffer, decoder: TextDecoder): Parts {
  const kf8 = header.kf8!;
  const skels = readIndex(pdb, base, kf8.skel).entries.map((entry) => ({
    count: entry.tags.get(1)?.[0] ?? 0,
    offset: entry.tags.get(6)?.[0] ?? 0,
    length: entry.tags.get(6)?.[1] ?? 0,
  }));
  const fragIndex = readIndex(pdb, base, kf8.frag);
  const frags = fragIndex.entries.map((entry) => ({
    insert: Number.parseInt(entry.name, 10),
    fid: entry.tags.get(4)?.[0] ?? -1,
    offset: entry.tags.get(6)?.[0] ?? 0,
    length: entry.tags.get(6)?.[1] ?? 0,
  }));
  const sections = assembleParts(text, skels, frags);
  const documents = sections.map((section) => ({ key: section.key, ...convertDocument(tokenize(decoder.decode(section.bytes))) }));

  // The element a kindle:pos (fid, off) position points at: the first id/name/aid after it.
  const target = (fid: number, off: number): { key: string; fragment: string | null } | null => {
    for (const section of sections) {
      const frag = section.fragments.find((item) => item.fid === fid);
      if (!frag) continue;
      const after = decoder.decode(frag.bytes.subarray(Math.min(off, frag.bytes.length)));
      const match = /\s(id|name|aid)\s*=\s*['"]([^'"]*)['"]/i.exec(after);
      if (!match) return { key: section.key, fragment: null };
      return { key: section.key, fragment: match[1].toLowerCase() === "aid" ? `aid:${match[2]}` : match[2] };
    }
    return null;
  };

  const toc: Target[] = [];
  const ncx = header.indx < NONE ? safe(() => readIndex(pdb, base, header.indx)) : null;
  for (const entry of ncx?.entries ?? []) {
    const pos = entry.tags.get(6);
    if (!pos || pos.length < 2) continue;
    const place = target(pos[0], pos[1]);
    if (place) toc.push({ ...place, title: decodeEntities(ncx?.cncx.get(entry.tags.get(3)?.[0] ?? -1) ?? "").trim() });
  }
  let start: Parts["start"] = null;
  let contents: string | null = null;
  if (kf8.guide < NONE) {
    const guide = safe(() => readIndex(pdb, base, kf8.guide));
    const tocEntry = guide?.entries.find((entry) => /\btoc\b/i.test(entry.name));
    const tocFid = tocEntry?.tags.get(6)?.[0] ?? tocEntry?.tags.get(3)?.[0];
    if (tocFid !== undefined) contents = target(tocFid, 0)?.key ?? null;
    const text = guide?.entries.find((entry) => /\b(?:text|start)\b/i.test(entry.name));
    const fid = text?.tags.get(6)?.[0] ?? text?.tags.get(3)?.[0];
    if (fid !== undefined) start = target(fid, 0);
  }
  // The contents page is links, not reading, unless it is also where the book starts.
  const reading = contents !== null && contents !== start?.key ? documents.filter((doc) => doc.key !== contents) : documents;
  return { documents: reading, toc: toc.filter((entry) => entry.key !== contents || contents === start?.key), start };
}
