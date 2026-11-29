// Builds small MOBI 6 files in memory for tests, including broken and
// hostile ones. Real-world structure comes from the Calibre-made fixtures in
// tests/fixtures/books/; these exercise the edges.

export type MobiOptions = {
  html: string;
  title?: string;
  author?: string;
  /** EXTH 106, the publishing date. */
  published?: string;
  cover?: Buffer;
  /** 1 none, 2 PalmDOC (literal runs), 17480 HUFF/CDIC (see `huff`). */
  compression?: 1 | 2 | 17480;
  encryption?: number;
  /** Raw text records instead of the html (already compressed as declared). */
  textRecords?: Buffer[];
  /** HUFF/CDIC: dictionary entries by code (0..255); `done` false means the entry is itself compressed. */
  huff?: Map<number, { data: Buffer; done: boolean }>;
  /** Corrupt the record table: make record 1 start before record 0. */
  badTable?: boolean;
};

function palmDocLiteral(data: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 8) {
    const chunk = data.subarray(i, i + 8);
    out.push(chunk.length, ...chunk);
  }
  return Buffer.from(out);
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0);
  return buffer;
}

function exth(entries: Array<[number, string | Buffer]>): Buffer {
  const records = entries.map(([type, value]) => {
    const data = typeof value === "string" ? Buffer.from(value, "utf8") : value;
    return Buffer.concat([u32(type), u32(8 + data.length), data]);
  });
  const body = Buffer.concat(records);
  const length = 12 + body.length;
  const pad = (4 - (length % 4)) % 4;
  return Buffer.concat([Buffer.from("EXTH"), u32(length + pad), u32(records.length), body, Buffer.alloc(pad)]);
}

/** A HUFF record whose 8-bit codes map each byte b to dictionary entry b, and a CDIC record holding the entries. */
function huffRecords(entries: Map<number, { data: Buffer; done: boolean }>): Buffer[] {
  const huff = Buffer.alloc(24 + 1024 + 256);
  huff.write("HUFF", 0, "latin1");
  huff.writeUInt32BE(24, 4);
  huff.writeUInt32BE(24, 8);
  huff.writeUInt32BE(24 + 1024, 12);
  for (let b = 0; b < 256; b += 1) huff.writeUInt32BE(((2 * b) << 8) | 0x80 | 8, 24 + b * 4);
  const count = 256;
  const offsets = Buffer.alloc(count * 2);
  const bodies: Buffer[] = [];
  let at = count * 2;
  for (let code = 0; code < count; code += 1) {
    const entry = entries.get(code) ?? { data: Buffer.from([code]), done: true };
    offsets.writeUInt16BE(at, code * 2);
    const head = Buffer.alloc(2);
    head.writeUInt16BE(entry.data.length | (entry.done ? 0x8000 : 0));
    bodies.push(head, entry.data);
    at += 2 + entry.data.length;
  }
  const cdicHead = Buffer.alloc(16);
  cdicHead.write("CDIC", 0, "latin1");
  cdicHead.writeUInt32BE(16, 4);
  cdicHead.writeUInt32BE(count, 8);
  cdicHead.writeUInt32BE(8, 12);
  return [huff, Buffer.concat([cdicHead, offsets, ...bodies])];
}

export function makeMobi(options: MobiOptions): Buffer {
  const compression = options.compression ?? 2;
  const text = Buffer.from(options.html, "utf8");
  let records: Buffer[];
  if (options.textRecords) records = options.textRecords;
  else {
    records = [];
    for (let i = 0; i < Math.max(1, text.length); i += 4096) {
      const chunk = text.subarray(i, i + 4096);
      records.push(compression === 2 ? palmDocLiteral(chunk) : chunk);
    }
  }
  const huff = compression === 17480 ? huffRecords(options.huff ?? new Map()) : [];
  const title = Buffer.from(options.title ?? "Fixture", "utf8");
  const ext = exth([
    [100, options.author ?? "Ada Quill"],
    [503, options.title ?? "Fixture"],
    ...(options.published !== undefined ? [[106, options.published] as [number, string]] : []),
    ...(options.cover ? [[201, u32(0)] as [number, Buffer]] : []),
  ]);
  // PalmDOC header (16) + MOBI header (232) + EXTH + title.
  const header = Buffer.alloc(16 + 232);
  header.writeUInt16BE(compression, 0);
  header.writeUInt32BE(text.length, 4);
  header.writeUInt16BE(records.length, 8);
  header.writeUInt16BE(4096, 10);
  header.writeUInt16BE(options.encryption ?? 0, 12);
  header.write("MOBI", 16, "latin1");
  header.writeUInt32BE(232, 20);
  header.writeUInt32BE(2, 24);
  header.writeUInt32BE(65001, 28);
  header.writeUInt32BE(6, 36);
  const titleOffset = header.length + ext.length;
  header.writeUInt32BE(titleOffset, 84);
  header.writeUInt32BE(title.length, 88);
  header.writeUInt32BE(1 + records.length + huff.length, 108);
  header.writeUInt32BE(huff.length ? 1 + records.length : 0xffffffff, 112);
  header.writeUInt32BE(huff.length, 116);
  header.writeUInt32BE(0x40, 128);
  header.writeUInt32BE(0, 240);
  header.writeUInt32BE(0xffffffff, 244);
  const record0 = Buffer.concat([header, ext, title, Buffer.alloc(4)]);
  const all = [record0, ...records, ...huff, ...(options.cover ? [options.cover] : []), Buffer.from([0xe9, 0x8e, 0x0d, 0x0a])];
  const pdbHeader = Buffer.alloc(78);
  pdbHeader.write("fixture", 0, "latin1");
  pdbHeader.write("BOOKMOBI", 60, "latin1");
  pdbHeader.writeUInt16BE(all.length, 76);
  const table = Buffer.alloc(all.length * 8);
  let offset = 78 + table.length + 2;
  all.forEach((record, index) => {
    table.writeUInt32BE(options.badTable && index === 1 ? 10 : offset, index * 8);
    offset += record.length;
  });
  return Buffer.concat([pdbHeader, table, Buffer.alloc(2), ...all]);
}
