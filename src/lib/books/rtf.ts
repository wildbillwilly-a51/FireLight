// RTF books (docs/architecture.md, "RTF"): a small tokenizer that keeps the
// words, paragraphs, italics and bold, and skips everything else (font and
// colour tables, pictures, headers and footers, and any \* destination).
// Bounded: nesting depth, control-word length, \bin payloads skipped by size.

import { isSceneBreak } from "../text/prose.ts";
import { buildChapters, type ImportedBook, type Target } from "./chapters.ts";
import type { Block } from "./convert.ts";
import { mergeSpans } from "./convert.ts";
import { MAX_TEXT_BYTES } from "./contract.ts";
import { BookError } from "./errors.ts";
import { namesFromFile } from "./txt.ts";
import type { InlineSpan } from "../text/prose.ts";

const MAX_DEPTH = 256;
const HEADING = /^(?:chapter|part|book|prologue|epilogue|interlude)\b[^\n]{0,70}$/i;
/** Destinations whose content is never text. */
const SKIP = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "header", "headerl", "headerr", "headerf", "footer", "footerl",
  "footerr", "footerf", "footnote", "object", "listtable", "listoverridetable", "rsidtbl", "generator", "xmlnstbl",
  "themedata", "colorschememapping", "latentstyles", "datastore", "fldinst", "pgdsctbl", "revtbl", "filetbl",
]);
const INFO_FIELDS = new Set(["title", "author"]);

type State = { italic: boolean; bold: boolean; skip: boolean; uc: number; info: string | null };

/** Windows code pages FireLight decodes \'hh escapes in; others fall back to 1252. */
function decoderFor(codepage: number): TextDecoder {
  const name = ({ 1250: "windows-1250", 1251: "windows-1251", 1252: "windows-1252", 1253: "windows-1253", 1254: "windows-1254", 437: "ibm866", 10000: "macintosh" } as Record<number, string>)[codepage];
  try {
    return new TextDecoder(name ?? "windows-1252");
  } catch {
    return new TextDecoder("windows-1252");
  }
}

export function importRtf(data: Buffer, fileName: string): ImportedBook {
  if (data.length > MAX_TEXT_BYTES) throw new BookError("too_large", "The file is too large.");
  const source = data.toString("latin1");
  if (!source.startsWith("{\\rtf")) throw new BookError("bad_book", "This is not an RTF file.");
  let decoder = decoderFor(1252);
  const stack: State[] = [];
  let state: State = { italic: false, bold: false, skip: false, uc: 1, info: null };
  const info: Record<string, string> = {};
  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  const toc: Target[] = [];
  let spans: InlineSpan[] = [];
  let pendingBytes: number[] = [];
  let skipChars = 0;

  const flushBytes = () => {
    if (!pendingBytes.length) return;
    emit(decoder.decode(Uint8Array.from(pendingBytes)));
    pendingBytes = [];
  };
  const emit = (text: string) => {
    if (!text) return;
    if (state.info !== null) {
      info[state.info] = (info[state.info] ?? "") + text;
      return;
    }
    if (state.skip) return;
    const span: InlineSpan = { text };
    if (state.italic) span.em = true;
    if (state.bold) span.strong = true;
    spans.push(span);
  };
  const paragraph = () => {
    flushBytes();
    const merged = mergeSpans(spans.map((span) => ({ ...span, text: span.text.replace(/[ \t\r\n]+/g, " ") })));
    spans = [];
    const text = merged.map((span) => span.text).join("");
    if (!text.trim()) return;
    if (isSceneBreak(text)) {
      if (blocks.length && blocks[blocks.length - 1].style !== "br") blocks.push({ style: "br" });
      return;
    }
    if (HEADING.test(text.trim())) {
      const id = `h${toc.length}`;
      ids.set(id, blocks.length);
      toc.push({ key: "rtf", fragment: id, title: text.trim() });
      blocks.push({ style: "h2", spans: merged, text });
      return;
    }
    blocks.push({ style: "p", spans: merged, text });
  };

  let at = 0;
  while (at < source.length) {
    const char = source[at];
    if (char === "{") {
      flushBytes();
      stack.push(state);
      if (stack.length > MAX_DEPTH) throw new BookError("too_complex", "The file is nested too deeply.");
      state = { ...state };
      at += 1;
      // "{\*\dest ...}" is skipped unless understood.
      if (source.startsWith("\\*", at)) {
        state.skip = true;
        at += 2;
      }
      continue;
    }
    if (char === "}") {
      flushBytes();
      state = stack.pop() ?? state;
      at += 1;
      continue;
    }
    if (char !== "\\") {
      if (char !== "\r" && char !== "\n") {
        if (skipChars > 0) skipChars -= 1;
        else {
          // Bytes from \'hh escapes come first, in order.
          flushBytes();
          emit(char);
        }
      }
      at += 1;
      continue;
    }
    // A control symbol or word.
    const next = source[at + 1];
    if (next === "'") {
      const hex = source.slice(at + 2, at + 4);
      at += 4;
      if (skipChars > 0) {
        skipChars -= 1;
        continue;
      }
      if (/^[0-9a-fA-F]{2}$/.test(hex)) pendingBytes.push(parseInt(hex, 16));
      continue;
    }
    flushBytes();
    // After \uN, the next \ucN characters are its fallback, escaped symbols included.
    if (skipChars > 0 && (next === "\\" || next === "{" || next === "}" || next === "~" || next === "-" || next === "_")) {
      skipChars -= 1;
      at += 2;
      continue;
    }
    if (next === "\\" || next === "{" || next === "}") {
      emit(next);
      at += 2;
      continue;
    }
    if (next === "~") {
      emit(" ");
      at += 2;
      continue;
    }
    if (next === "-" || next === "_") {
      emit(next === "_" ? "‑" : "");
      at += 2;
      continue;
    }
    if (next === "\r" || next === "\n") {
      paragraph();
      at += 2;
      continue;
    }
    const match = /^\\([a-zA-Z]{1,32})(-?\d{1,10})? ?/.exec(source.slice(at, at + 48));
    if (!match) {
      at += 2;
      continue;
    }
    at += match[0].length;
    const word = match[1];
    const param = match[2] === undefined ? null : Number(match[2]);
    // A control word inside a \uN fallback counts as one fallback character (RTF 1.9).
    if (skipChars > 0 && word !== "u" && word !== "bin") {
      skipChars -= 1;
      continue;
    }
    if (SKIP.has(word)) {
      // The rest of this group is not text ({\info} still yields its title and author).
      state.skip = true;
      continue;
    }
    if (INFO_FIELDS.has(word) && stack.length >= 2) {
      state.info = word;
      continue;
    }
    switch (word) {
      case "par":
      case "sect":
      case "page":
        paragraph();
        break;
      case "line":
        paragraph();
        break;
      case "tab":
        emit(" ");
        break;
      case "i":
        state.italic = param !== 0;
        break;
      case "b":
        state.bold = param !== 0;
        break;
      case "plain":
        state.italic = false;
        state.bold = false;
        break;
      case "uc":
        state.uc = Math.max(0, Math.min(param ?? 1, 8));
        break;
      case "u": {
        const code = param === null ? 0xfffd : param < 0 ? param + 65536 : param;
        emit(String.fromCharCode(code));
        skipChars = state.uc;
        break;
      }
      case "ansicpg":
        decoder = decoderFor(param ?? 1252);
        break;
      case "bin":
        // Binary data of the given length: skipped unread.
        at += Math.max(0, param ?? 0);
        break;
      case "emdash":
        emit("—");
        break;
      case "endash":
        emit("–");
        break;
      case "lquote":
        emit("‘");
        break;
      case "rquote":
        emit("’");
        break;
      case "ldblquote":
        emit("“");
        break;
      case "rdblquote":
        emit("”");
        break;
      case "bullet":
        emit("•");
        break;
      default:
        break;
    }
  }
  paragraph();
  if (!blocks.length) throw new BookError("no_text", "The book has no readable text.");
  const names = namesFromFile(fileName);
  const title = info.title?.replace(/\s+/g, " ").trim() || names.title;
  const author = info.author?.replace(/\s+/g, " ").trim() || names.author;
  return buildChapters({
    format: "rtf",
    metadata: { title, authors: author ? [author] : [], series: null, seriesIndex: null, language: null, identifiers: [] },
    documents: [{ key: "rtf", blocks, ids }],
    toc,
    start: null,
  });
}
