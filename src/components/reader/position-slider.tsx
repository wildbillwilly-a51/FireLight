"use client";

// The position slider in the reader's expanded footer. Drag (or tap) anywhere
// on the bar to choose a place in the book; while dragging, a bubble above the
// thumb shows the chapter there. The place is opened when the finger lifts.
// The bar takes the whole gesture (touch-action: none), so a drag never starts
// a text selection or a page swipe.

import { useRef, useState } from "react";
import { placeAtProgress } from "@/lib/reader/anchor.ts";

export type SliderChapter = { number: number; words: number; title: string };

function chapterName(chapter: SliderChapter): { label: string; name: string | null } {
  const match = /^chapter\s+\d+\s*[:.\-–—]\s*(.+)$/i.exec(chapter.title.trim());
  if (match) return { label: `Chapter ${chapter.number}`, name: match[1] };
  if (/^chapter\s+\d+$/i.test(chapter.title.trim()) || !chapter.title.trim()) return { label: `Chapter ${chapter.number}`, name: null };
  return { label: `Chapter ${chapter.number}`, name: chapter.title.trim() };
}

export function PositionSlider({
  value,
  chapters,
  onSeek,
}: {
  /** Where the reader is, as a share of the book (0..1). */
  value: number;
  chapters: SliderChapter[];
  /** Opens the book at a share of it. */
  onSeek: (progress: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);

  const shown = drag ?? value;
  const percent = Math.round(shown * 100);
  const target = placeAtProgress(chapters, shown);
  const chapter = target ? chapters.find((item) => item.number === target.chapter) : undefined;
  const name = chapter ? chapterName(chapter) : null;

  const at = (clientX: number) => {
    const rect = bar.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    pointer.current = event.pointerId;
    setDrag(at(event.clientX));
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointer.current !== event.pointerId) return;
    setDrag(at(event.clientX));
  };

  const finish = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    const progress = at(event.clientX);
    setDrag(null);
    if (!cancelled) onSeek(progress);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = { ArrowRight: 0.01, ArrowUp: 0.01, ArrowLeft: -0.01, ArrowDown: -0.01, PageUp: 0.1, PageDown: -0.1 };
    let next: number | null = null;
    if (event.key in steps) next = value + steps[event.key];
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = 1;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    onSeek(Math.max(0, Math.min(1, next)));
  };

  return (
    <div
      ref={bar}
      className={drag === null ? "fl-slider" : "fl-slider fl-slider-dragging"}
      role="slider"
      tabIndex={0}
      aria-label="Position in book"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${name ? name.label : ""}${name?.name ? `, ${name.name}` : ""} · ${percent}% of book`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, false)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => finish(event, true)}
    >
      <div className="fl-slider-track" aria-hidden>
        <div className="fl-slider-fill" style={{ width: `${shown * 100}%` }} />
      </div>
      <span className="fl-slider-thumb" style={{ left: `${shown * 100}%` }} aria-hidden />
      {drag !== null && name ? (
        <div className="fl-slider-pop" style={{ left: `clamp(70px, ${shown * 100}%, calc(100% - 70px))` }} aria-hidden>
          <strong>{name.label}</strong>
          {name.name ? <span className="fl-slider-pop-name">{name.name}</span> : null}
          <span>{percent}% of book</span>
        </div>
      ) : null}
    </div>
  );
}
