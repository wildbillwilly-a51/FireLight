"use client";

// Contents and bookmarks (docs/mockups/Navigate.dc.html). Jumping is possible
// but never needed: the reader flows from chapter to chapter on its own.

import { BookX, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ManifestBook } from "@/lib/library/queries.ts";
import type { Bookmark } from "@/lib/reader/marks.ts";
import { splitTitle } from "./chapter.tsx";
import { Sheet } from "./sheet.tsx";

/** "Today", "Yesterday" or a short date. */
export function dayLabel(iso: string, now = new Date()): string {
  const day = new Date(iso);
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(now) - start(day)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function NavigateSheet({
  note = null,
  onRemoveDownload,
  onRemoveFromLibrary,
  book,
  seriesTitle,
  percent,
  current,
  readingNote,
  available,
  bookmarks,
  next,
  initialTab = "contents",
  onChapter,
  onBookmark,
  onRemoveBookmark,
  onNext,
  onClose,
}: {
  book: ManifestBook;
  /** The story (collection) the book belongs to. */
  seriesTitle: string;
  percent: number;
  /** The chapter being read. */
  current: number | null;
  /** "page 2 of 9" or "40%": where in the current chapter. */
  readingNote: string;
  /** Chapters on this device. */
  available: Set<number>;
  bookmarks: Bookmark[];
  next: ManifestBook | null;
  initialTab?: "contents" | "bookmarks";
  onChapter: (chapter: number) => void;
  onBookmark: (bookmark: Bookmark) => void;
  onRemoveBookmark: (bookmark: Bookmark) => void;
  onNext: () => void;
  onClose: () => void;
  /** Book files: author, and notes such as "New edition, 13 Nov". */
  note?: string | null;
  /** "Remove from my library" (asks first). */
  onRemoveFromLibrary?: () => void;
  /** Book files: remove this one book from the device. */
  onRemoveDownload?: () => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const list = useRef<HTMLDivElement>(null);

  // Open the contents at the chapter being read.
  useEffect(() => {
    if (tab !== "contents") return;
    const row = list.current?.querySelector<HTMLElement>("[aria-current='true']");
    if (row && list.current) list.current.scrollTop = Math.max(0, row.offsetTop - list.current.clientHeight / 3);
  }, [tab]);

  const chapters = book.chapters.length;
  return (
    <Sheet label="Contents and bookmarks" onClose={onClose} className="fl-navigate-sheet" dim>
      <div className="fl-sheet-head">
        <div className="fl-navigate-title">
          <span>{book.title}</span>
          <span className="fl-muted-small">
            {seriesTitle !== book.title ? `${seriesTitle} · ` : ""}
            {chapters} {chapters === 1 ? "chapter" : "chapters"} · {percent}% read
          </span>
          {note ? <span className="fl-muted-small fl-navigate-note">{note}</span> : null}
        </div>
        <button type="button" className="fl-sheet-done" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="fl-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "contents"} onClick={() => setTab("contents")}>
          Contents
        </button>
        <button type="button" role="tab" aria-selected={tab === "bookmarks"} onClick={() => setTab("bookmarks")}>
          Bookmarks ({bookmarks.length})
        </button>
      </div>

      {tab === "contents" ? (
        <div className="fl-navigate-list" ref={list} role="tabpanel" aria-label="Contents">
          {book.chapters.map((chapter) => {
            const reading = chapter.number === current;
            const read = current !== null && chapter.number < current;
            const name = splitTitle(chapter.title, chapter.number).name;
            const here = available.has(chapter.number);
            return (
              <button
                key={chapter.number}
                type="button"
                className="fl-contents-row"
                aria-current={reading ? "true" : undefined}
                data-read={read ? "" : undefined}
                disabled={!here}
                onClick={() => onChapter(chapter.number)}
              >
                <span className="fl-contents-number">{chapter.number}</span>
                <span className="fl-contents-name">{name ?? `Chapter ${chapter.number}`}</span>
                <span className="fl-contents-state">{reading ? `Reading · ${readingNote}` : read ? "Read" : here ? "" : "Not downloaded"}</span>
              </button>
            );
          })}
          {next ? (
            <button type="button" className="fl-next-in-series" onClick={onNext}>
              <span className="fl-sheet-label">Next in series</span>
              <span>{next.title}</span>
            </button>
          ) : null}
          {onRemoveDownload ? (
            <button type="button" className="fl-text-button fl-remove-book" onClick={onRemoveDownload}>
              <Trash2 size={16} strokeWidth={1.75} aria-hidden /> Remove download from this device
            </button>
          ) : null}
          {onRemoveFromLibrary ? (
            <button type="button" className="fl-text-button fl-remove-book" onClick={onRemoveFromLibrary}>
              <BookX size={16} strokeWidth={1.75} aria-hidden /> Remove from library
            </button>
          ) : null}
        </div>
      ) : (
        <div className="fl-navigate-list fl-bookmark-list" role="tabpanel" aria-label="Bookmarks">
          {bookmarks.length === 0 ? (
            <p className="fl-muted-small">No bookmarks in this book yet. Use the ribbon button at the top of the page to add one.</p>
          ) : (
            bookmarks.map((mark) => (
              <div key={mark.id} className="fl-bookmark-card">
                <button type="button" className="fl-bookmark-open" onClick={() => onBookmark(mark)}>
                  <span className="fl-bookmark-where">
                    Chapter {mark.anchor.chapter} · {Math.round(mark.anchor.fraction * 100)}%
                  </span>
                  {mark.quote ? <span className="fl-bookmark-quote">“{mark.quote}”</span> : null}
                  <span className="fl-muted-small">
                    {dayLabel(mark.createdAt)} · from {mark.deviceLabel}
                  </span>
                </button>
                <button
                  type="button"
                  className="fl-icon-button"
                  aria-label={`Remove bookmark in chapter ${mark.anchor.chapter}`}
                  onClick={() => onRemoveBookmark(mark)}
                >
                  <Trash2 size={18} strokeWidth={1.75} aria-hidden />
                </button>
              </div>
            ))
          )}
          <p className="fl-muted-small fl-bookmark-note">
            Bookmarks are saved on this device straight away and sync to your other devices when you are online.
          </p>
        </div>
      )}
    </Sheet>
  );
}
