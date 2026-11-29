// A small, tolerant XML/XHTML tokenizer for book files. It only reports tags,
// attributes and text. There is no DTD processing: <!DOCTYPE> and <!ENTITY>
// are skipped, never expanded, so entity bombs and external entities cannot
// happen. Nothing it returns is ever rendered as HTML.

import { BookError } from "./errors.ts";
import { NAMED_ENTITIES } from "./entities.ts";

export type Token =
  | { type: "open"; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: "close"; name: string }
  | { type: "text"; text: string };

export const MAX_TAGS = 200_000;

/** Tokens of a document, in order. Names are lower-case, prefixes kept ("dc:title"). */
export function tokenize(source: string, maxTags = MAX_TAGS): Token[] {
  const tokens: Token[] = [];
  let tags = 0;
  let at = 0;
  const length = source.length;
  while (at < length) {
    const lt = source.indexOf("<", at);
    if (lt < 0) {
      pushText(tokens, source.slice(at));
      break;
    }
    if (lt > at) pushText(tokens, source.slice(at, lt));
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      at = end < 0 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      const text = source.slice(lt + 9, end < 0 ? length : end);
      if (text) tokens.push({ type: "text", text });
      at = end < 0 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      at = skipDeclaration(source, lt);
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      at = end < 0 ? length : end + 2;
      continue;
    }
    const tag = readTag(source, lt);
    if (!tag) {
      // A stray "<" is text.
      pushText(tokens, "<");
      at = lt + 1;
      continue;
    }
    tags += 1;
    if (tags > maxTags) throw new BookError("too_complex", "A part of the book has too many tags.");
    tokens.push(tag.token);
    at = tag.end;
  }
  return tokens;
}

/** Skips <!DOCTYPE …> including an internal subset in [ … ]. */
function skipDeclaration(source: string, start: number): number {
  let depth = 0;
  let quote = "";
  for (let at = start + 2; at < source.length; at += 1) {
    const char = source[at];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "[") depth += 1;
    else if (char === "]") depth = Math.max(0, depth - 1);
    else if (char === ">" && depth === 0) return at + 1;
  }
  return source.length;
}

const NAME = /[A-Za-z_][-A-Za-z0-9_.:]*/y;
const SPACE = /\s*/y;

function readTag(source: string, lt: number): { token: Token; end: number } | null {
  let at = lt + 1;
  const closing = source[at] === "/";
  if (closing) at += 1;
  NAME.lastIndex = at;
  const nameMatch = NAME.exec(source);
  if (!nameMatch) return null;
  const name = nameMatch[0].toLowerCase();
  at = NAME.lastIndex;
  const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
  let selfClosing = false;
  while (at < source.length) {
    SPACE.lastIndex = at;
    SPACE.exec(source);
    at = SPACE.lastIndex;
    const char = source[at];
    if (char === ">") {
      at += 1;
      break;
    }
    if (char === "/" && source[at + 1] === ">") {
      selfClosing = true;
      at += 2;
      break;
    }
    NAME.lastIndex = at;
    const attrMatch = NAME.exec(source);
    if (!attrMatch) {
      // Junk inside a tag: skip one character.
      at += 1;
      continue;
    }
    const attrName = attrMatch[0].toLowerCase();
    at = NAME.lastIndex;
    SPACE.lastIndex = at;
    SPACE.exec(source);
    let value = "";
    if (source[SPACE.lastIndex] === "=") {
      at = SPACE.lastIndex + 1;
      SPACE.lastIndex = at;
      SPACE.exec(source);
      at = SPACE.lastIndex;
      const quote = source[at];
      if (quote === '"' || quote === "'") {
        const end = source.indexOf(quote, at + 1);
        value = source.slice(at + 1, end < 0 ? source.length : end);
        at = end < 0 ? source.length : end + 1;
      } else {
        const match = /[^\s>]*/y;
        match.lastIndex = at;
        value = match.exec(source)?.[0] ?? "";
        at = match.lastIndex;
      }
    }
    if (!Object.hasOwn(attrs, attrName)) attrs[attrName] = decodeEntities(value);
  }
  if (closing) return { token: { type: "close", name }, end: at };
  return { token: { type: "open", name, attrs, selfClosing }, end: at };
}

function pushText(tokens: Token[], raw: string) {
  const text = decodeEntities(raw);
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === "text") last.text += text;
  else tokens.push({ type: "text", text });
}

/** Decodes numeric references and a fixed table of named entities; unknown names stay as written. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
      return String.fromCodePoint(code);
    }
    return Object.hasOwn(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : whole;
  });
}

/** The local part of a prefixed name ("dc:title" → "title"). */
export function localName(name: string): string {
  const colon = name.lastIndexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
}
