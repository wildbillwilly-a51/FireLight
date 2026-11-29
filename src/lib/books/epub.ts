// EPUB 2 and 3 import: package metadata, reading order and chapters from the
// table of contents (docs/architecture.md, "Chapters"). Text and the declared
// cover stay inside the archive.

import { convertDocument, type Block, type Converted } from "./convert.ts";
import { BookError } from "./errors.ts";
import { buildChapters, publicationDate, type DecodedBook, type Metadata } from "./chapters.ts";
import { coverRaster, MAX_COVER_INPUT_BYTES } from "./cover.ts";
import { localName, tokenize, type Token } from "./xml.ts";
import { ZipReader, type ByteSource } from "./zip.ts";

type ManifestItem = { id: string; href: string; path: string; mediaType: string; properties: string[] };
type TocEntry = { path: string; fragment: string | null; title: string };

const TEXT_TYPES = new Set(["application/xhtml+xml", "text/html", "application/xml", "text/xml", "application/x-dtbook+xml"]);

export function importEpub(data: ByteSource | Buffer): DecodedBook {
  const zip = new ZipReader(data);
  if (zip.has("META-INF/encryption.xml")) refuseIfEncrypted(zip);
  const opfPath = rootfile(zip);
  const opf = tokenize(zip.text(opfPath));
  const pkg = readPackage(opf, opfPath);

  // Reading order: linear spine items, then non-linear ones (notes).
  const spine = [...pkg.spine.filter((item) => item.linear), ...pkg.spine.filter((item) => !item.linear)]
    .map((item) => pkg.manifest.get(item.idref))
    .filter((item): item is ManifestItem => Boolean(item && TEXT_TYPES.has(item.mediaType) && zip.has(item.path)));
  const seen = new Set<string>();
  const documents: Array<{ path: string; converted: Converted }> = [];
  for (const item of spine) {
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    documents.push({ path: item.path, converted: convertDocument(tokenize(zip.text(item.path))) });
  }
  if (!documents.length) throw new BookError("no_text", "The book has no readable text.");

  const nav = [...pkg.manifest.values()].find((item) => item.properties.includes("nav"));
  const ncx = pkg.tocId ? pkg.manifest.get(pkg.tocId) : [...pkg.manifest.values()].find((item) => item.mediaType === "application/x-dtbncx+xml");
  let toc: TocEntry[] = [];
  let start: { path: string; fragment: string | null } | null = null;
  if (nav && zip.has(nav.path)) {
    const tokens = tokenize(zip.text(nav.path));
    toc = readNavList(tokens, nav.path, "toc");
    start = readNavList(tokens, nav.path, "landmarks", "bodymatter")[0] ?? null;
  }
  if (!toc.length && ncx && zip.has(ncx.path)) toc = readNcx(tokenize(zip.text(ncx.path)), ncx.path);
  start ??= pkg.guideText;

  const book = buildChapters({
    format: "epub",
    metadata: pkg.metadata,
    documents: documents.map((doc) => ({ key: doc.path, blocks: doc.converted.blocks, ids: doc.converted.ids })),
    toc: toc.map((entry) => ({ key: entry.path, fragment: entry.fragment, title: entry.title })),
    start: start ? { key: start.path, fragment: start.fragment } : null,
  });
  const coverImage = epubCover(zip, pkg.coverItems);
  return coverImage ? { ...book, coverImage } : book;
}

function epubCover(zip: ZipReader, items: ManifestItem[]): Buffer | undefined {
  for (const item of items) {
    const entry = zip.entries.get(item.path);
    if (!entry || entry.size > MAX_COVER_INPUT_BYTES) continue;
    try {
      const image = coverRaster(zip.read(item.path));
      if (image) return image;
    } catch {
      // A damaged or encrypted cover is optional.
    }
  }
}

function refuseIfEncrypted(zip: ZipReader) {
  const tokens = tokenize(zip.text("META-INF/encryption.xml"));
  for (const token of tokens) {
    if (token.type !== "open" || localName(token.name) !== "cipherreference") continue;
    const uri = (token.attrs.uri ?? "").toLowerCase();
    // Obfuscated fonts are allowed (fonts are never read); anything else is DRM.
    if (!/\.(?:otf|ttf|woff2?)$/.test(uri)) throw new BookError("drm", "The book is protected by DRM.");
  }
}

function rootfile(zip: ZipReader): string {
  if (!zip.has("META-INF/container.xml")) throw new BookError("bad_book", "This is not an EPUB (no container).");
  for (const token of tokenize(zip.text("META-INF/container.xml"))) {
    if (token.type === "open" && localName(token.name) === "rootfile" && token.attrs["full-path"]) {
      const type = token.attrs["media-type"];
      if (type && type !== "application/oebps-package+xml") continue;
      const path = resolvePath("", token.attrs["full-path"]);
      if (path && zip.has(path)) return path;
    }
  }
  throw new BookError("bad_book", "The EPUB's package file is missing.");
}

/**
 * Resolves a link inside the archive, relative to the folder of `base`.
 * Returns null for anything that leaves the archive: a scheme, an absolute
 * path, or climbing above the root.
 */
export function resolvePath(base: string, href: string): string | null {
  const raw = href.split("#")[0].trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/") || raw.startsWith("\\")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const parts = base.includes("/") ? base.slice(0, base.lastIndexOf("/")).split("/") : [];
  for (const part of decoded.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}

function fragmentOf(href: string): string | null {
  const at = href.indexOf("#");
  if (at < 0) return null;
  try {
    return decodeURIComponent(href.slice(at + 1)) || null;
  } catch {
    return href.slice(at + 1) || null;
  }
}

type Package = {
  metadata: Metadata;
  manifest: Map<string, ManifestItem>;
  coverItems: ManifestItem[];
  spine: Array<{ idref: string; linear: boolean }>;
  tocId: string | null;
  guideText: { path: string; fragment: string | null } | null;
};

function readPackage(tokens: Token[], opfPath: string): Package {
  const manifest = new Map<string, ManifestItem>();
  const spine: Array<{ idref: string; linear: boolean }> = [];
  let tocId: string | null = null;
  let guideText: Package["guideText"] = null;
  const titles: string[] = [];
  const creators: Array<{ id: string | null; name: string; role: string | null; fileAs: string | null }> = [];
  const identifiers: Array<{ value: string; scheme: string | null }> = [];
  let language: string | null = null;
  const dates: Array<{ text: string; event: string | null }> = [];
  const metas: Array<{ property: string | null; refines: string | null; id: string | null; name: string | null; content: string | null; text: string }> = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "open") continue;
    const name = localName(token.name);
    const attr = (key: string) => token.attrs[key] ?? token.attrs[`opf:${key}`] ?? null;
    const textUntilClose = () => (token.selfClosing ? "" : collectText(tokens, index, token.name));
    if (
      token.name.startsWith("dc:") ||
      token.name === "title" ||
      token.name === "creator" ||
      token.name === "identifier" ||
      token.name === "language" ||
      token.name === "date"
    ) {
      if (name === "title") titles.push(textUntilClose());
      else if (name === "date") dates.push({ text: textUntilClose(), event: attr("event")?.toLowerCase() ?? null });
      else if (name === "creator") creators.push({ id: token.attrs.id ?? null, name: textUntilClose(), role: attr("role"), fileAs: attr("file-as") });
      else if (name === "identifier") identifiers.push({ value: textUntilClose(), scheme: attr("scheme") });
      else if (name === "language") language ??= textUntilClose() || null;
      continue;
    }
    if (name === "meta") {
      metas.push({
        property: token.attrs.property ?? null,
        refines: token.attrs.refines ?? null,
        id: token.attrs.id ?? null,
        name: token.attrs.name ?? null,
        content: token.attrs.content ?? null,
        text: textUntilClose(),
      });
    } else if (name === "item" && token.attrs.id && token.attrs.href) {
      const path = resolvePath(opfPath, token.attrs.href);
      if (path) {
        manifest.set(token.attrs.id, {
          id: token.attrs.id,
          href: token.attrs.href,
          path,
          mediaType: (token.attrs["media-type"] ?? "").toLowerCase(),
          properties: (token.attrs.properties ?? "").split(/\s+/).filter(Boolean),
        });
      }
    } else if (name === "spine") {
      tocId = token.attrs.toc ?? null;
    } else if (name === "itemref" && token.attrs.idref) {
      spine.push({ idref: token.attrs.idref, linear: (token.attrs.linear ?? "yes").toLowerCase() !== "no" });
    } else if (name === "reference" && (token.attrs.type ?? "").toLowerCase() === "text" && token.attrs.href && !guideText) {
      const path = resolvePath(opfPath, token.attrs.href);
      if (path) guideText = { path, fragment: fragmentOf(token.attrs.href) };
    }
  }

  // EPUB 3 refinements: roles for creators, series from collections.
  const refines = (id: string | null, property: string) =>
    id ? metas.find((meta) => meta.refines === `#${id}` && meta.property === property)?.text.trim() || null : null;
  const authorCreators = creators
    .filter((creator) => creator.name.trim())
    .filter((creator) => {
      const role = (creator.role ?? refines(creator.id, "role") ?? "aut").toLowerCase();
      return role === "aut";
    });
  const authors = authorCreators.map((creator) => clean(creator.name));
  const first = authorCreators[0] ?? creators.find((creator) => clean(creator.name));
  const fileAs = first ? (first.fileAs ?? refines(first.id, "file-as")) : null;
  // EPUB 2 names the event; a plain date (EPUB 3's only kind) is the publication date.
  const dateOf = (events: Array<string | null>) =>
    dates.filter((date) => events.includes(date.event)).map((date) => publicationDate(date.text)).find(Boolean) ?? null;
  const issued = metas.filter((meta) => meta.property === "dcterms:issued" && !meta.refines).map((meta) => publicationDate(meta.text)).find(Boolean) ?? null;
  const published = dateOf(["original-publication"]) ?? dateOf(["publication"]) ?? dateOf([null, "issued"]) ?? issued;
  let series: string | null = null;
  let seriesIndex: number | null = null;
  const calibreSeries = metas.find((meta) => meta.name === "calibre:series")?.content;
  if (calibreSeries?.trim()) {
    series = clean(calibreSeries);
    seriesIndex = toNumber(metas.find((meta) => meta.name === "calibre:series_index")?.content);
  } else {
    const collection = metas.find(
      (meta) => meta.property === "belongs-to-collection" && meta.text.trim() && (refines(meta.id, "collection-type") ?? "series") === "series",
    );
    if (collection) {
      series = clean(collection.text);
      seriesIndex = toNumber(refines(collection.id, "group-position"));
    }
  }
  const cover2 = manifest.get(metas.find((meta) => meta.name?.toLowerCase() === "cover")?.content?.trim() ?? "");
  const cover3 = [...manifest.values()].find((item) => item.properties.includes("cover-image"));
  return {
    metadata: {
      title: titles.map(clean).find(Boolean) ?? null,
      authors: authors.length ? authors : creators.map((creator) => clean(creator.name)).filter(Boolean).slice(0, 1),
      series,
      seriesIndex,
      language: language ? clean(language).slice(0, 20) : null,
      identifiers: identifiers.map((item) => ({ value: clean(item.value), scheme: item.scheme })).filter((item) => item.value),
      published,
      authorSort: fileAs?.trim() ? clean(fileAs).slice(0, 200) : null,
    },
    manifest,
    coverItems: [...new Set([cover3, cover2])].filter((item): item is ManifestItem => item !== undefined),
    spine,
    tocId,
    guideText,
  };
}

function collectText(tokens: Token[], openIndex: number, name: string): string {
  let text = "";
  let depth = 0;
  for (let index = openIndex + 1; index < tokens.length && index < openIndex + 1000; index += 1) {
    const token = tokens[index];
    if (token.type === "text") text += token.text;
    else if (token.type === "open" && token.name === name && !token.selfClosing) depth += 1;
    else if (token.type === "close" && token.name === name) {
      if (depth === 0) break;
      depth -= 1;
    }
  }
  return text;
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 500);
}

function toNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const number = Number(value.trim());
  return Number.isFinite(number) && number >= 0 && number < 100_000 ? number : null;
}

/** Links in an EPUB 3 nav list of the given type ("toc", "landmarks"). */
function readNavList(tokens: Token[], navPath: string, type: string, onlyLinkType?: string): TocEntry[] {
  const entries: TocEntry[] = [];
  let inNav = 0;
  let navDepth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "open" && token.name === "nav" && !token.selfClosing) {
      if (inNav) navDepth += 1;
      else if ((token.attrs["epub:type"] ?? token.attrs.type ?? token.attrs.role ?? "").split(/\s+/).some((value) => value === type || value === `doc-${type}`)) {
        inNav = 1;
        navDepth = 0;
      }
      continue;
    }
    if (token.type === "close" && token.name === "nav" && inNav) {
      if (navDepth === 0) inNav = 0;
      else navDepth -= 1;
      continue;
    }
    if (!inNav || token.type !== "open" || token.name !== "a" || !token.attrs.href) continue;
    if (onlyLinkType && !(token.attrs["epub:type"] ?? "").split(/\s+/).includes(onlyLinkType)) continue;
    const path = resolvePath(navPath, token.attrs.href);
    if (!path) continue;
    entries.push({ path, fragment: fragmentOf(token.attrs.href), title: clean(collectText(tokens, index, "a")) });
  }
  return entries;
}

/** navPoints of an EPUB 2 NCX, in document order (nested ones included). */
function readNcx(tokens: Token[], ncxPath: string): TocEntry[] {
  const entries: TocEntry[] = [];
  const pending: Array<{ title: string; src: string | null }> = [];
  let inNavMap = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const name = token.type === "text" ? "" : localName(token.name);
    if (token.type === "open" && name === "navmap") inNavMap = true;
    if (token.type === "close" && name === "navmap") inNavMap = false;
    if (!inNavMap) continue;
    if (token.type === "open" && name === "navpoint") pending.push({ title: "", src: null });
    else if (token.type === "open" && name === "text" && pending.length && !pending[pending.length - 1].title) {
      pending[pending.length - 1].title = clean(collectText(tokens, index, token.name));
    } else if (token.type === "open" && name === "content" && pending.length && token.attrs.src) {
      const point = pending[pending.length - 1];
      if (!point.src) {
        point.src = token.attrs.src;
        // Emit when the point's own link is known, so parents come before children.
        const path = resolvePath(ncxPath, point.src);
        if (path) entries.push({ path, fragment: fragmentOf(point.src), title: point.title });
      }
    } else if (token.type === "close" && name === "navpoint") pending.pop();
  }
  return entries;
}

export type { Block };
