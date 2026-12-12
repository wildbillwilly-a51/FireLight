"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useState } from "react";
import type { RatingReview } from "@/lib/accounts/content-ratings.ts";
import { api } from "@/lib/client/library-store.ts";
import { ContentLabelFields } from "./content-label-fields.tsx";

const endpoint = "/api/settings/content-ratings";

async function read(response: Response): Promise<RatingReview> {
  const body = await response.json() as RatingReview & { error?: string };
  if (!response.ok) throw new Error(body.error || "Content ratings could not be opened.");
  return body;
}

export function RatingReviewPage({ onLibrary, onOpen }: { onLibrary: () => void; onOpen: (bookId: string) => void }) {
  const [data, setData] = useState<RatingReview>();
  const [filter, setFilter] = useState("unreviewed");
  const [query, setQuery] = useState("");
  const [editionId, setEditionId] = useState("");
  const [returning, setReturning] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void api(endpoint, { signal: controller.signal }).then(read).then(setData).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Content ratings could not be opened.");
    });
    return () => controller.abort();
  }, []);

  async function update(body: object, success: string, nextFilter?: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setData(await read(await api(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      })));
      if (nextFilter) setFilter(nextFilter);
      setMessage(success);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The rating could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  const term = query.trim().toLowerCase();
  const editions = (data?.editions ?? []).filter((item) => (filter === "all" || !item.rating) &&
    [item.title, item.author, item.shelf].some((value) => value?.toLowerCase().includes(term)));
  const edition = editions.find((item) => item.id === editionId) ?? editions[0];

  return <div className="fl-app">
    <header className="fl-top"><div className="fl-top-row">
      <button type="button" className="fl-text-button fl-back" aria-label="Back to library" onClick={onLibrary}><ChevronLeft size={20} aria-hidden /> Library</button>
      <h1>Ratings and review</h1>
    </div></header>
    <main className="fl-scroll"><div className="fl-connection-settings fl-reader-settings">
      {data ? <section className="fl-connection-form" aria-label="Review queue">
        <p>Set the minimum age and content labels for an uploaded edition. Managed readers can only see reviewed books their rules allow.</p>
        <div className="fl-organize-fields">
          <label>Search uploaded editions<input type="search" value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
          <label>Show editions<select value={filter} onChange={(event) => setFilter(event.currentTarget.value)}>
            <option value="unreviewed">Needs review ({data.editions.filter((item) => !item.rating).length})</option>
            <option value="all">All editions</option>
          </select></label>
        </div>
        {edition ? <div className="fl-organize-fields">
          <label>Uploaded edition<select value={edition.id} disabled={busy} onChange={(event) => setEditionId(event.currentTarget.value)}>
            {editions.map((item) => <option key={item.id} value={item.id}>
              {[item.title, item.author, item.format.toUpperCase(), item.shelf].filter(Boolean).join(" · ")}
            </option>)}
          </select></label>
        </div> : <p className="fl-muted-small">{term ? "No editions match your search." : filter === "all" ? "Upload a book to begin reviewing editions." : "No editions need review."}</p>}
      </section> : !error ? <p role="status">Loading editions…</p> : null}
      {edition ? <section className="fl-connection-form fl-reader-entry" aria-label={edition.title}>
        <h2>{edition.title}</h2>
        {edition.bookId && <button className="fl-chip" type="button" onClick={() => onOpen(edition.bookId!)}>Open this edition</button>}
        <form key={edition.id + JSON.stringify(edition.rating)} className="fl-connection-form" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          setEditionId(edition.id);
          void update({ action: "rate", id: edition.id, minimumAge: Number(fields.get("age")), labels: fields.getAll("labels") }, "Rating saved.", "all");
        }}>
          <div className="fl-organize-fields">
            <label>Minimum age<input name="age" type="number" min={0} max={18} step={1} required disabled={busy}
              defaultValue={edition.rating?.minimumAge ?? ""} /></label>
          </div>
          <p className="fl-muted-small">Use 0 for all ages. Review the edition before saving a rating.</p>
          <ContentLabelFields legend="Content labels" selected={edition.rating?.labels ?? []} disabled={busy} />
          <button className="fl-primary" type="submit" disabled={busy}>Save rating</button>
        </form>
        {edition.rating ? (returning === edition.id ? <>
          <p>Return this edition to review and clear its reader exceptions?</p>
          <div className="fl-discover-actions">
            <button className="fl-chip" type="button" disabled={busy}
              onClick={() => { setReturning(""); void update({ action: "unrate", id: edition.id }, "Edition returned to review."); }}>Clear rating and exceptions</button>
            <button className="fl-chip" type="button" onClick={() => setReturning("")}>Cancel</button>
          </div>
        </> : <button className="fl-chip" type="button" disabled={busy}
          onClick={() => setReturning(edition.id)}>Return to review</button>) : null}
        {edition.rating && data?.readers.length ? <fieldset>
          <legend>Allow this edition for specific readers</legend>
          <p className="fl-muted-small">An exception overrides the age and content limits for this edition. Shelf access and feature switches still apply.</p>
          <div className="fl-discover-actions">
            {data.readers.map((reader) => <label className="fl-prompt-check" key={reader.id}>
              <input type="checkbox" checked={edition.exceptions.includes(reader.id)} disabled={busy}
                onChange={(event) => void update({ action: "exception", id: edition.id, readerId: reader.id, enabled: event.currentTarget.checked },
                  event.currentTarget.checked ? "Reader exception added." : "Reader exception removed.")} />
              {reader.username}
            </label>)}
          </div>
        </fieldset> : null}
      </section> : null}
      {message ? <p role="status">{message}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div></main>
  </div>;
}
