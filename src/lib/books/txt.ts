// Plain-text books: blank lines separate paragraphs, lines like "Chapter 12"
// start chapters, and the title and author come from the file name
// ("<Title> - <Author>.txt", the downloader's naming).

import { isSceneBreak } from "../text/prose.ts";
import { buildChapters, type ImportedBook, type Target } from "./chapters.ts";
import type { Block } from "./convert.ts";
import { BookError } from "./errors.ts";
import { decodeText } from "./zip.ts";

import { MAX_TEXT_BYTES } from "./contract.ts";

export { MAX_TEXT_BYTES };

const HEADING = /^(?:chapter|part|book|prologue|epilogue|interlude)\b[^\n]{0,70}$/i;

export function importText(data: Buffer, fileName: string): ImportedBook {
  if (data.length > MAX_TEXT_BYTES) throw new BookError("too_large", "The text file is too large.");
  const text = decodeText(data).replace(/\r\n?/g, "\n").replace(/^﻿/, "");
  const paragraphs = /\n[ \t]*\n/.test(text)
    ? text.split(/\n[ \t]*\n+/).map((part) => part.replace(/\s*\n\s*/g, " "))
    : text.split("\n");
  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  const toc: Target[] = [];
  for (const raw of paragraphs) {
    const line = raw.replace(/[ \t\f\v]+/g, " ").trim();
    if (!line) continue;
    if (isSceneBreak(line)) {
      if (blocks.length && blocks[blocks.length - 1].style !== "br") blocks.push({ style: "br" });
      continue;
    }
    if (HEADING.test(line)) {
      const id = `h${toc.length}`;
      ids.set(id, blocks.length);
      toc.push({ key: "text", fragment: id, title: line });
      blocks.push({ style: "h2", spans: [{ text: line }], text: line });
      continue;
    }
    blocks.push({ style: "p", spans: [{ text: line }], text: line });
  }
  const { title, author } = namesFromFile(fileName);
  return buildChapters({
    format: "txt",
    metadata: { title, authors: author ? [author] : [], series: null, seriesIndex: null, language: null, identifiers: [] },
    documents: [{ key: "text", blocks, ids }],
    toc,
    start: null,
  });
}

/** "Persuasion - Jane Austen.txt" → title "Persuasion", author "Jane Austen". */
export function namesFromFile(fileName: string): { title: string; author: string | null } {
  const base = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  const at = base.lastIndexOf(" - ");
  if (at > 0) return { title: base.slice(0, at).trim() || base, author: base.slice(at + 3).trim() || null };
  return { title: base || "Untitled", author: null };
}
