"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "@/lib/client/library-store.ts";
import type { BookSuggestion } from "@/lib/book-suggestions.ts";
import type { CatalogResults } from "@/lib/discover.ts";
import { MAX_READING_GOAL, type ReadingGoals } from "@/lib/my-reads.ts";
import { Prompt } from "./prompt.tsx";
import { Sheet } from "./reader/sheet.tsx";

type Lookup = { query: string; books: BookSuggestion[]; unavailable: boolean };

export function useTitleMatches(query: string, enabled: boolean): Lookup | null {
  const [lookup, setLookup] = useState<Lookup | null>(null);
  useEffect(() => {
    if (!enabled || query.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ kind: "book", q: query });
        const response = await api("/api/discover?" + params, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const result: CatalogResults = await response.json();
        if (!controller.signal.aborted) setLookup({ query, books: result.books.slice(0, 5), unavailable: false });
      } catch {
        if (!controller.signal.aborted) setLookup({ query, books: [], unavailable: true });
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query]);
  return enabled && lookup?.query === query ? lookup : null;
}

export function ReadingYear({ year, years, goals, finished, error, onYear, onGoal, onClose, returnTo }: {
  year: number;
  years: number[];
  goals: ReadingGoals;
  finished: { id: string; title: string; date: string; stars: number | null }[];
  error: string | null;
  onYear: (year: number) => void;
  onGoal: (target: number | null) => Promise<boolean>;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  const savedGoal = String(goals[year] ?? "");
  const [target, setTarget] = useState(savedGoal);
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const dirty = target !== savedGoal;
  const initial = useRef<HTMLSelectElement>(null);
  const goal = goals[year];
  const rated = finished.filter(({ stars }) => stars !== null);
  const average = rated.length ? rated.reduce((sum, { stars }) => sum + (stars ?? 0), 0) / rated.length : null;

  const close = () => {
    if (saving) return;
    if (dirty) setDiscard(true);
    else onClose();
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const value = target ? Number(target) : null;
    setSaving(true);
    try { await onGoal(value); } finally { setSaving(false); }
  };
  return <>
    <Sheet label="Reading year" onClose={close} returnTo={returnTo} initial={() => initial.current}
      className="fl-my-reads-sheet fl-my-reads-form" fitVisibleViewport>
      <div className="fl-my-reads-heading"><h2>Reading year</h2><button type="button" className="fl-text-button" onClick={close}>Close</button></div>
      <form onSubmit={save}>
        <label>Year<select aria-label="Year" ref={initial} value={year} disabled={saving || dirty} onChange={(event) => onYear(Number(event.target.value))}>
          {years.map((item) => <option key={item} value={item}>{item}</option>)}
        </select></label>
        <div aria-live="polite">
          <strong>{goal ? finished.length + " of " + goal + " finished" : finished.length + (finished.length === 1 ? " book finished" : " books finished")}</strong>
          {goal ? <div className="fl-progress fl-reading-goal" role="progressbar" aria-label="Reading goal progress"
            aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(finished.length, goal)}>
            <div style={{ width: Math.min(100, finished.length / goal * 100) + "%" }} />
          </div> : null}
          {average !== null ? <p className="fl-muted-small">{average.toFixed(1)} average rating</p> : null}
        </div>
        <label>Book goal <span>Optional</span><input type="number" value={target} min={1} max={MAX_READING_GOAL}
          inputMode="numeric" onChange={(event) => setTarget(event.target.value)} /></label>
        <div className="fl-my-reads-controls">
          <button type="submit" className="fl-primary" disabled={!dirty || saving}>{saving ? "Saving…" : "Save goal"}</button>
          {dirty ? <button type="button" className="fl-text-button" disabled={saving} onClick={() => setTarget(savedGoal)}>Reset</button> : null}
        </div>
        {error ? <p className="fl-my-reads-error" role="alert">{error}</p> : null}
      </form>
      {finished.length ? <ul className="fl-reading-year-books" aria-label="Finished this year">
        {finished.map((reading) => <li className="fl-my-reads-history" key={reading.id}>
          <strong>{reading.title}</strong>
          <p className="fl-muted-small">{reading.date}{reading.stars ? " · " + reading.stars + "/5 stars" : ""}</p>
        </li>)}
      </ul> : <p className="fl-muted-small">Books with a finish date in {year} will appear here.</p>}
    </Sheet>
    {discard ? <Prompt alert title="Discard this goal change?" primary="Discard" secondary="Keep editing"
      onPrimary={onClose} onSecondary={() => setDiscard(false)} /> : null}
  </>;
}

type Suggestions = { seed: string | null; books: BookSuggestion[] };

export function ReadSuggestions({ onOpen, onClose, returnTo }: {
  onOpen: (id: number) => void;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  const [result, setResult] = useState<Suggestions | null>(null);
  const [failed, setFailed] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await api("/api/my-reads/suggestions", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: Suggestions = await response.json();
        if (!controller.signal.aborted) setResult(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, []);
  return (
    <Sheet label="Ideas for your next read" onClose={onClose} returnTo={returnTo} initial={() => closeButton.current}
      className="fl-my-reads-sheet fl-my-reads-form" fitVisibleViewport>
      <div className="fl-my-reads-heading"><h2>Ideas for your next read</h2><button ref={closeButton} type="button" className="fl-text-button" onClick={onClose}>Close</button></div>
      {failed ? <p role="alert">Couldn’t load Hardcover suggestions. Try again shortly.</p>
        : !result ? <p role="status">Looking up suggestions…</p>
        : !result.seed ? <p>Finish and rate a book to get suggestions based on your reading.</p>
        : result.books.length ? <>
          <p className="fl-muted-small">Based on {result.seed}</p>
          <ul className="fl-read-matches">{result.books.map((book) => <li key={book.id}>
            <button className="fl-my-read-title" type="button" onClick={() => onOpen(book.id)}>
              <strong>{book.title}</strong><span className="fl-muted-small">{book.author}</span>
            </button>
          </li>)}</ul>
        </> : <p>Hardcover didn’t find any new suggestions for {result.seed}.</p>}
    </Sheet>
  );
}
