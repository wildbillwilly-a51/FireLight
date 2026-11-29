// Builds EPUB (ZIP) files in memory for tests, including deliberately broken
// and hostile ones. No real book text: everything is generated here.

import { crc32, deflateRawSync } from "node:zlib";

export type ZipFile = {
  name: string;
  data: Buffer | string;
  /** 0 stored, 8 deflate (default). */
  method?: number;
  /** Lie about the inflated size in both headers. */
  declaredSize?: number;
  encrypted?: boolean;
  /** Write a different method in the local header than in the central directory. */
  localMethod?: number;
};

export function makeZip(files: ZipFile[], options: { truncateCentral?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, "utf8");
    const method = file.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(file.name, "utf8");
    const flags = 0x800 | (file.encrypted ? 1 : 0);
    const size = file.declaredSize ?? data.length;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(file.localMethod ?? method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(options.truncateCentral ? offset + 10_000 : offset, 16);
  return Buffer.concat([...locals, central, end]);
}

export type FixtureChapter = { file: string; title?: string; body: string; linear?: boolean; inToc?: boolean };

export type EpubOptions = {
  title?: string;
  authors?: string[];
  series?: string;
  seriesIndex?: number;
  /** EPUB 3 collection instead of calibre:series. */
  collection?: boolean;
  identifiers?: Array<{ value: string; scheme?: string }>;
  /** Extra package metadata, as written (dates, file-as refinements). */
  metadataExtra?: string;
  cover?: { bytes: Buffer; declaration?: "epub2" | "epub3" };
  /** Attributes added to the first author's dc:creator, as written. */
  creatorAttributes?: string;
  chapters: FixtureChapter[];
  toc?: "nav" | "ncx" | "none";
  /** Extra table-of-contents entries (href relative to the package folder). */
  tocExtra?: Array<{ href: string; title: string }>;
  bodymatter?: string;
  extraFiles?: ZipFile[];
  /** Replace the generated files of these names. */
  override?: Record<string, string | Buffer>;
};

const XHTML = (title: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title><style>p{color:red}</style></head><body>${body}</body></html>`;

export function makeEpub(options: EpubOptions): Buffer {
  const toc = options.toc ?? "nav";
  const authors = options.authors ?? ["Ada Quill"];
  const ids = (options.identifiers ?? [{ value: "urn:uuid:3f1a8c52-1b7e-4d1a-9c55-0a1b2c3d4e5f" }])
    .map((item, index) => `<dc:identifier id="id${index}"${item.scheme ? ` opf:scheme="${item.scheme}"` : ""}>${item.value}</dc:identifier>`)
    .join("");
  const series = options.series
    ? options.collection
      ? `<meta property="belongs-to-collection" id="c1">${options.series}</meta><meta refines="#c1" property="collection-type">series</meta>${options.seriesIndex !== undefined ? `<meta refines="#c1" property="group-position">${options.seriesIndex}</meta>` : ""}`
      : `<meta name="calibre:series" content="${options.series}"/>${options.seriesIndex !== undefined ? `<meta name="calibre:series_index" content="${options.seriesIndex}"/>` : ""}`
    : "";
  const manifest = options.chapters.map((chapter, index) => `<item id="c${index}" href="${chapter.file}" media-type="application/xhtml+xml"/>`).join("");
  const cover = options.cover
    ? `<item id="cover" href="images/cover%20art.png" media-type="image/png"${options.cover.declaration === "epub2" ? "" : ' properties="cover-image"'}/>`
    : "";
  const spine = options.chapters.map((chapter, index) => `<itemref idref="c${index}"${chapter.linear === false ? ' linear="no"' : ""}/>`).join("");
  const tocEntries = [
    ...options.chapters.filter((chapter) => chapter.inToc !== false && chapter.title).map((chapter) => ({ href: chapter.file, title: chapter.title as string })),
    ...(options.tocExtra ?? []),
  ];
  const navDoc = XHTML(
    "Contents",
    `<nav epub:type="toc"><ol>${tocEntries.map((entry) => `<li><a href="${entry.href}">${entry.title}</a></li>`).join("")}</ol></nav>` +
      (options.bodymatter ? `<nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="${options.bodymatter}">Start</a></li></ol></nav>` : ""),
  );
  const ncxDoc = `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${tocEntries
    .map((entry, index) => `<navPoint id="n${index}" playOrder="${index + 1}"><navLabel><text>${entry.title}</text></navLabel><content src="${entry.href}"/></navPoint>`)
    .join("")}</navMap></ncx>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id0" xmlns:opf="http://www.idpf.org/2007/opf">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${options.title !== undefined ? `<dc:title>${options.title}</dc:title>` : ""}
${authors.map((author, index) => `<dc:creator opf:role="aut"${index === 0 && options.creatorAttributes ? ` ${options.creatorAttributes}` : ""}>${author}</dc:creator>`).join("")}
${ids}<dc:language>en</dc:language>${series}${options.metadataExtra ?? ""}${options.cover?.declaration === "epub2" ? '<meta name="cover" content="cover"/>' : ""}
</metadata>
<manifest>${manifest}${cover}${toc === "nav" ? '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' : ""}${toc === "ncx" ? '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : ""}</manifest>
<spine${toc === "ncx" ? ' toc="ncx"' : ""}>${spine}</spine>
</package>`;
  const files: ZipFile[] = [
    { name: "mimetype", data: "application/epub+zip", method: 0 },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    { name: "OEBPS/content.opf", data: opf },
    ...options.chapters.map((chapter) => ({ name: `OEBPS/${chapter.file}`, data: XHTML(chapter.title ?? "Part", chapter.body) })),
  ];
  if (toc === "nav") files.push({ name: "OEBPS/nav.xhtml", data: navDoc });
  if (toc === "ncx") files.push({ name: "OEBPS/toc.ncx", data: ncxDoc });
  if (options.cover) files.push({ name: "OEBPS/images/cover art.png", data: options.cover.bytes });
  for (const [name, data] of Object.entries(options.override ?? {})) {
    const existing = files.find((file) => file.name === name);
    if (existing) existing.data = data;
    else files.push({ name, data });
  }
  files.push(...(options.extraFiles ?? []));
  return makeZip(files);
}

/** Generated prose: n paragraphs of filler words with a marker word. */
export function filler(marker: string, paragraphs: number, words = 60): string {
  const vocabulary = ["lantern", "harbour", "quiet", "river", "stone", "window", "morning", "letter", "garden", "candle", "road", "evening"];
  const result: string[] = [];
  for (let p = 0; p < paragraphs; p += 1) {
    const list: string[] = [];
    for (let w = 0; w < words; w += 1) list.push(vocabulary[(p * 7 + w * 3) % vocabulary.length]);
    list[0] = `${marker}${p}`;
    result.push(`<p>${list.join(" ")}.</p>`);
  }
  return result.join("\n");
}
