"use client";

// A chapter's display blocks, shared by scroll and page mode.

import { memo } from "react";
import type { StoredChapter } from "@/lib/client/idb.ts";
import type { ChapterBlocks } from "@/lib/reader/anchor.ts";
import { decodeBlocks } from "@/lib/text/blocks.ts";
import { toBlocks, withoutDuplicateHeading, type InlineSpan, type ProseBlock } from "@/lib/text/prose.ts";

export type Parsed = ChapterBlocks & {
  title: string;
  /** FireLight's own chapter heading; null for a book file, whose own headings show instead. */
  heading: { label: string; name: string | null } | null;
  /** Paragraphs that start the chapter or follow a scene break: no first-line indent. */
  unindented: Set<number>;
};

export function splitTitle(title: string, number: number): { label: string; name: string | null } {
  const match = /^chapter\s+\d+\s*[:.\-–—]\s*(.+)$/i.exec(title.trim());
  return { label: `Chapter ${number}`, name: match ? match[1] : /^chapter\s+\d+$/i.test(title.trim()) ? null : title };
}

export function parse(chapter: StoredChapter): Parsed {
  const file = chapter.format === "blocks1";
  const blocks = file ? decodeBlocks(chapter.text) : toBlocks(withoutDuplicateHeading(chapter.text, chapter.title));
  const unindented = new Set<number>();
  let afterBreak = true;
  for (const block of blocks) {
    if (block.kind === "break") afterBreak = true;
    else if (block.style && block.style !== "quote") {
      // Headings and verse lines are never indented; text after a heading starts flush.
      unindented.add(block.index);
      afterBreak = block.style !== "line";
    } else {
      if (afterBreak) unindented.add(block.index);
      afterBreak = false;
    }
  }
  return {
    number: chapter.number,
    sha256: chapter.sha256,
    title: chapter.title,
    heading: file ? null : splitTitle(chapter.title, chapter.number),
    blocks,
    unindented,
  };
}

function Spans({ spans }: { spans: InlineSpan[] }) {
  return (
    <>
      {spans.map((span, index) => {
        let node: React.ReactNode = span.text;
        if (span.em) node = <em>{node}</em>;
        if (span.strong) node = <strong>{node}</strong>;
        return <span key={index}>{node}</span>;
      })}
    </>
  );
}

/** One chapter. In page mode it is a strip of columns (`strip`). */
export const ChapterSection = memo(function ChapterSection({ chapter, strip = false }: { chapter: Parsed; strip?: boolean }) {
  return (
    <section
      className={strip ? "fl-chapter fl-page-strip" : "fl-chapter"}
      data-chapter={chapter.number}
      data-strip={strip ? chapter.number : undefined}
      aria-label={chapter.title}
    >
      {chapter.heading ? (
        <header className="fl-chapter-head">
          <div className="fl-chapter-rule">
            <span />
            <span className="fl-chapter-label">{chapter.heading.label.toUpperCase()}</span>
            <span />
          </div>
          {chapter.heading.name ? <h2 className="fl-chapter-name">{chapter.heading.name}</h2> : null}
        </header>
      ) : (
        <div className="fl-file-chapter-top" aria-hidden />
      )}
      {chapter.blocks.map((block: ProseBlock) => {
        if (block.kind === "break") {
          return (
            <div key={block.index} className="fl-scene-break" data-c={chapter.number} data-p={block.index} aria-hidden>
              * * *
            </div>
          );
        }
        // Every block stays a <p data-c data-p>, so page view, scroll view and places work unchanged.
        const classes = [chapter.unindented.has(block.index) ? "fl-first" : "", block.style ? `fl-${block.style}` : ""].filter(Boolean).join(" ");
        const heading = block.style === "h1" || block.style === "h2" || block.style === "h3";
        return (
          <p
            key={block.index}
            className={classes || undefined}
            data-c={chapter.number}
            data-p={block.index}
            role={heading ? "heading" : undefined}
            aria-level={heading ? Number(block.style?.slice(1)) + 1 : undefined}
          >
            <Spans spans={block.spans} />
          </p>
        );
      })}
    </section>
  );
});
