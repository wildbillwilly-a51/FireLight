// Which book a new file belongs to (docs/architecture.md, "Identity and
// editions"). Keys come from the book's own metadata: ISBN and UUID, and the
// normalised title with the first author. Matching is deliberately cautious:
// two different books must never be merged.

import type { Metadata } from "./chapters.ts";

export type IdentityKeys = { strong: string[]; titleAuthor: string | null; title: string };

export function normalizeText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Bracketed release tags that say nothing about which book it is. */
const RELEASE_TAG = /^\s*(?:retail|epub|mobi|azw3?|pdf|kindle|ebook|e-book|txt|rtf|scan(?:ned)?|ocr|proofed|v\d+(?:\.\d+)?|unabridged|digital|illustrated)\s*$/i;

/**
 * The title as an identity: the whole title counts (two books by one author
 * often share the part before a colon, or differ only inside brackets: "Saga
 * (Book One)"). Only punctuation, case, accents, a leading article and known
 * release tags in brackets ("(retail)", "[epub]") are ignored.
 * "Diablo®: The Kingdom of Shadow (retail)" → "diablo the kingdom of shadow".
 */
export function normalizeTitle(title: string): string {
  const base = title.replace(/[([{]([^)\]}]*)[)\]}]/g, (whole, inner: string) => (RELEASE_TAG.test(inner) ? " " : ` ${inner} `));
  return normalizeText(base.replace(/[®™©]/g, "")).replace(/^(?:the|a|an) /, "");
}

/** Identity keys version: bumped when keys are computed differently (scan.ts repairs). */
export const IDENTITY_VERSION = 2;

/** "Quill, Ada" and "Ada Quill" give the same key. */
export function normalizeAuthor(author: string): string {
  const parts = author.split(",");
  const ordered = parts.length === 2 ? `${parts[1]} ${parts[0]}` : author;
  return normalizeText(ordered);
}

export function identityKeys(metadata: Metadata, fallbackTitle: string): IdentityKeys {
  const strong = new Set<string>();
  for (const { value, scheme } of metadata.identifiers) {
    if (/^(?:mobi-)?asin$|^amazon$/i.test(scheme ?? "") || /^urn:asin:/i.test(value)) {
      const asin = value.replace(/^urn:asin:/i, "").trim().toUpperCase();
      if (/^[A-Z0-9]{10}$/.test(asin)) strong.add(`asin:${asin}`);
      continue;
    }
    const isbn = toIsbn13(value, scheme);
    if (isbn) {
      strong.add(`isbn:${isbn}`);
      continue;
    }
    const uuid = /^(?:urn:uuid:)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value.trim());
    // An all-zero or all-same UUID is a placeholder, not an identity.
    if (uuid && !/^([0-9a-f])\1{7}-\1{4}-\1{4}-\1{4}-\1{12}$/i.test(uuid[1])) strong.add(`uuid:${uuid[1].toLowerCase()}`);
  }
  const title = normalizeTitle(metadata.title ?? fallbackTitle);
  const author = metadata.authors[0] ? normalizeAuthor(metadata.authors[0]) : "";
  return { strong: [...strong], titleAuthor: title && author ? `ta:${title}|${author}` : null, title };
}

/** Titles that plausibly name the same book (equal, or one extends the other). */
export function titlesAgree(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

function toIsbn13(value: string, scheme: string | null): string | null {
  const raw = value.trim().replace(/^urn:isbn:/i, "");
  const looksIsbn = (scheme ?? "").toLowerCase() === "isbn" || /^urn:isbn:/i.test(value.trim()) || /^[\d\s-]{9,17}[\dXx]$/.test(raw);
  if (!looksIsbn) return null;
  const digits = raw.replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(digits)) {
    if (!isbn10Valid(digits)) return null;
    const core = `978${digits.slice(0, 9)}`;
    return core + isbn13Check(core);
  }
  if (/^97[89]\d{10}$/.test(digits) && isbn13Check(digits.slice(0, 12)) === digits[12]) return digits;
  return null;
}

function isbn10Valid(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const value = digits[index] === "X" ? 10 : Number(digits[index]);
    sum += value * (10 - index);
  }
  return sum % 11 === 0;
}

function isbn13Check(first12: string): string {
  let sum = 0;
  for (let index = 0; index < 12; index += 1) sum += Number(first12[index]) * (index % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}
