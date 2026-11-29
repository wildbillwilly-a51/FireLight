"use client";

import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { DEFAULT_EXPLORE, EXPLORE_AUDIENCES, EXPLORE_BOOK_TYPES, EXPLORE_GENRES, EXPLORE_LANGUAGES, EXPLORE_LITERARY_TYPES, EXPLORE_MOODS,
  EXPLORE_NUMBERS, EXPLORE_PACES, EXPLORE_SERIES, EXPLORE_SORTS, EXPLORE_SPECIFIC_MOODS, EXPLORE_TAG_FILTERS, EXPLORE_TAG_LIMIT,
  exploreFrom, exploreLabel, exploreParams, removeExploreValue, type ExploreFilters } from "@/lib/explore.ts";
import { Sheet } from "./reader/sheet.tsx";

type FilterProps = { filters: ExploreFilters; onApply: (filters: ExploreFilters) => void };
type TagField = typeof EXPLORE_TAG_FILTERS[number];
const suggestedTopics = ["found family", "space exploration", "slow burn", "small town", "coming of age", "mythology"];
const groupNames: Record<TagField, string> = { genres: "Genre", moods: "Mood", topics: "Interest" };

export function ExploreSidebar(props: FilterProps) {
  return <aside className="fl-explore-sidebar" aria-label="Explore filters">
    <h2>Filters</h2>
    <FilterForm {...props} />
  </aside>;
}

export function ExploreToolbar({ filters, onApply }: FilterProps) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const query = window.matchMedia("(min-width: 1024px)");
    const changed = () => { if (query.matches) setOpen(false); };
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, [open]);
  const applied = [...exploreParams(filters)].filter(([name]) => name !== "sort");
  return (
    <div className="fl-explore-toolbar">
      <button type="button" ref={opener} className="fl-chip fl-explore-launch" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal size={16} aria-hidden /> Filters{applied.length ? " (" + applied.length + ")" : ""}
      </button>
      {applied.length ? <div className="fl-explore-chips" role="group" aria-label="Applied filters">
        {applied.map(([name, value]) => {
          const label = filterLabel(name, value);
          return <button key={name + value} type="button" className="fl-chip" aria-label={`Remove ${label}`} onClick={() => {
            const parsed = exploreFrom(removeExploreValue(exploreParams(filters), name, value));
            if (parsed) onApply(parsed);
          }}>{label}<X size={14} aria-hidden /></button>;
        })}
      </div> : null}
      {open ? <Sheet label="Explore filters" dim fitVisibleViewport className="fl-find-sheet fl-explore-sheet"
        backdropClassName="fl-find-backdrop" onClose={() => setOpen(false)} returnTo={() => opener.current}>
        <div className="fl-sheet-head">
          <h2>Filters</h2>
          <button type="button" className="fl-sheet-done" onClick={() => setOpen(false)}>Close</button>
        </div>
        <FilterForm filters={filters} onApply={(next) => { setOpen(false); onApply(next); }} />
      </Sheet> : null}
    </div>
  );
}

function filterLabel(name: string, value: string): string {
  if (Object.hasOwn(groupNames, name)) return value;
  if (name === "literaryType") return EXPLORE_LITERARY_TYPES[value as keyof typeof EXPLORE_LITERARY_TYPES].label;
  if (name === "bookType") return EXPLORE_BOOK_TYPES[value as keyof typeof EXPLORE_BOOK_TYPES].label;
  if (name === "pace") return EXPLORE_PACES[value as keyof typeof EXPLORE_PACES] + " pace";
  if (name === "audience") return EXPLORE_AUDIENCES[value as keyof typeof EXPLORE_AUDIENCES].label;
  if (name === "language") return EXPLORE_LANGUAGES[value as keyof typeof EXPLORE_LANGUAGES];
  if (name === "series") return EXPLORE_SERIES[value as keyof typeof EXPLORE_SERIES];
  if (name === "hideOwned") return "Hide books I own";
  if (name === "formats") return "All formats";
  return EXPLORE_NUMBERS[name as keyof typeof EXPLORE_NUMBERS].label + " " + value;
}

function FilterForm({ filters, onApply }: FilterProps) {
  const [draft, setDraft] = useState(() => exploreParams(filters));
  const [topic, setTopic] = useState("");
  const [error, setError] = useState("");
  const listId = useId();
  const current = (name: string) => draft.get(name) ?? "";
  const selected = (name: TagField) => draft.getAll(name);
  function change(name: string, value: string) {
    setError("");
    setDraft((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    });
  }
  function withTag(params: URLSearchParams, field: TagField, value: string): URLSearchParams | null {
    const label = exploreLabel(value);
    if (!label) {
      setError("Use letters, numbers, spaces, apostrophes or hyphens in an interest.");
      return null;
    }
    const next = new URLSearchParams(params);
    const tags = next.getAll(field);
    if (tags.some((tag) => tag.toLowerCase() === label.toLowerCase())) return next;
    if (tags.length === EXPLORE_TAG_LIMIT) {
      setError(`Choose up to ${EXPLORE_TAG_LIMIT} values per filter.`);
      return null;
    }
    next.append(field, label);
    return next;
  }
  function addTag(field: TagField, value: string) {
    setError("");
    const next = withTag(draft, field, value);
    if (!next) return;
    setDraft(next);
    if (field === "topics") setTopic("");
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const next = topic.trim() ? withTag(draft, "topics", topic) : draft;
    if (!next) return;
    const parsed = exploreFrom(next);
    if (!parsed) {
      setError("Enter valid numbers. Minimums must be at or below maximums.");
      return;
    }
    setDraft(exploreParams(parsed));
    setTopic("");
    onApply(parsed);
  }
  function chips(field: TagField) {
    return selected(field).length ? <div className="fl-explore-chips">
      {selected(field).map((value) => <button key={value} type="button" className="fl-chip" aria-label={`Remove ${value} from ${groupNames[field]}`}
        onClick={() => setDraft(removeExploreValue(draft, field, value))}>{value}<X size={14} aria-hidden /></button>)}
    </div> : null;
  }
  function selector(field: "genres" | "moods", options: readonly string[]) {
    return <div className="fl-explore-field">
      <label>{groupNames[field]}
        <select value="" disabled={selected(field).length >= EXPLORE_TAG_LIMIT}
          onChange={(event) => addTag(field, event.target.value)}>
          <option value="" disabled>Add {groupNames[field].toLowerCase()}</option>
          {options.filter((option) => !selected(field).includes(option)).map((option) => <option key={option}>{option}</option>)}
          {field === "moods" ? <optgroup label="More specific moods">
            {EXPLORE_SPECIFIC_MOODS.filter((option) => !selected(field).includes(option))
              .map((option) => <option key={option}>{option}</option>)}
          </optgroup> : null}
        </select>
      </label>
      {chips(field)}
    </div>;
  }
  function numeric(name: keyof typeof EXPLORE_NUMBERS) {
    const { label } = EXPLORE_NUMBERS[name];
    return <label>{label}<input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={7}
      value={current(name)} onChange={(event) => change(name, event.target.value)} /></label>;
  }
  return (
    <form className="fl-explore-form" onSubmit={submit}>
      <div className="fl-explore-fields">
        <label>Fiction or nonfiction
          <select value={current("literaryType")} onChange={(event) => change("literaryType", event.target.value)}>
            <option value="">Any</option>
            {Object.entries(EXPLORE_LITERARY_TYPES).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>Book type
          <select value={current("bookType")} onChange={(event) => change("bookType", event.target.value)}>
            <option value="">Any</option>
            {Object.entries(EXPLORE_BOOK_TYPES).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {selector("genres", EXPLORE_GENRES)}
        {selector("moods", EXPLORE_MOODS)}
        <label>Pace
          <select value={current("pace")} onChange={(event) => change("pace", event.target.value)}>
            <option value="">Any</option>
            {Object.entries(EXPLORE_PACES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="fl-explore-field">
          <div className="fl-explore-topic">
            <label>Interest
              <input type="text" value={topic} maxLength={48} list={listId} placeholder="e.g. found family"
                onChange={(event) => setTopic(event.target.value)} />
            </label>
            <button type="button" className="fl-chip" disabled={!topic.trim()} onClick={() => addTag("topics", topic)}>Add</button>
          </div>
          <datalist id={listId}>{suggestedTopics.map((value) => <option key={value} value={value} />)}</datalist>
          {chips("topics")}
        </div>
        <label>Audience
          <select value={current("audience")} onChange={(event) => change("audience", event.target.value)}>
            <option value="">Any</option>
            {Object.entries(EXPLORE_AUDIENCES).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="fl-explore-range">{numeric("minPages")}{numeric("maxPages")}</div>
        <p className="fl-muted-small">Page counts use the catalog’s print edition. Number filters exclude books with unknown values.</p>
        <div className="fl-explore-range">{numeric("fromYear")}{numeric("toYear")}</div>
        <div className="fl-explore-range">
          <label>Minimum rating
            <select value={current("minRating")} onChange={(event) => change("minRating", event.target.value)}>
              <option value="">Any</option>
              {[1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map((rating) => <option key={rating}>{rating}</option>)}
            </select>
          </label>
          {numeric("minRatings")}
        </div>
        <label>Edition language
          <select value={current("language")} onChange={(event) => change("language", event.target.value)}>
            <option value="">Any</option>
            {Object.entries(EXPLORE_LANGUAGES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>Series
          <select value={current("series")} onChange={(event) => change("series", event.target.value)}>
            {Object.entries(EXPLORE_SERIES).map(([key, label]) => <option key={key} value={key === "any" ? "" : key}>{label}</option>)}
          </select>
        </label>
        <label>Sort by
          <select value={current("sort")} onChange={(event) => change("sort", event.target.value)}>
            {Object.entries(EXPLORE_SORTS).map(([key, label]) => <option key={key} value={key === "popular" ? "" : key}>{label}</option>)}
          </select>
        </label>
        <label className="fl-prompt-check"><input type="checkbox" checked={current("formats") !== "all"}
          onChange={(event) => change("formats", event.target.checked ? "" : "all")} /> Known ebooks only</label>
        <label className="fl-prompt-check"><input type="checkbox" checked={current("hideOwned") === "yes"}
          onChange={(event) => change("hideOwned", event.target.checked ? "yes" : "")} /> Hide books I own</label>
        {error ? <p className="fl-find-error" role="alert">{error}</p> : null}
      </div>
      <div className="fl-explore-footer">
        <button type="button" className="fl-text-button" onClick={() => {
          setDraft(exploreParams(DEFAULT_EXPLORE));
          setTopic("");
          setError("");
        }}>Reset filters</button>
        <button type="submit" className="fl-primary">Apply filters</button>
      </div>
    </form>
  );
}
