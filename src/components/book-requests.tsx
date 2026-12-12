"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { BookRequestView, RequestStatus, RequestTitle } from "@/lib/accounts/book-request.ts";
import { api } from "@/lib/client/library-store.ts";
import type { SearchBook } from "./find-books.tsx";

const labels: Record<RequestStatus, string> = {
  pending: "Requested", approved: "Approved", declined: "Declined",
  available: "Available", withdrawn: "Withdrawn", revoked: "Access removed",
};

async function read(response: Response): Promise<BookRequestView> {
  const payload = await response.json() as BookRequestView & { error?: string };
  if (!response.ok) throw new Error(payload.error || "Book requests could not be opened.");
  return payload;
}

export function BookRequests({ admin, initialTitle, onLibrary, onOpen, onReview, onSearch }: {
  admin: boolean; initialTitle: string; onLibrary: () => void; onOpen: (bookId: string) => void; onReview?: () => void;
  onSearch?: (book: SearchBook, opener: HTMLButtonElement) => void;
}) {
  const [data, setData] = useState<BookRequestView>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [title, setTitle] = useState(initialTitle);
  const [author, setAuthor] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void api("/api/book-requests", { signal: controller.signal }).then(read).then(setData).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Book requests could not be opened.");
    });
    return () => controller.abort();
  }, []);

  async function change(body: object, success: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setData(await read(await api("/api/book-requests", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }, 80_000)));
      setNotice(success);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The request could not be updated.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function requestBook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await change({ action: "create", title, author, note: new FormData(form).get("note") }, "Book requested.")) {
      form.reset();
      setTitle("");
      setAuthor("");
    }
  }

  function pick(book: RequestTitle) {
    setTitle(book.title);
    setAuthor(book.author ?? "");
    document.getElementById("request-title")?.focus();
  }

  const query = search.trim().toLowerCase();
  const catalog = data?.catalog.filter((book) => (book.title + " " + (book.author ?? "")).toLowerCase().includes(query)) ?? [];
  return <div className="fl-app">
    <header className="fl-top"><div className="fl-top-row">
      <button type="button" className="fl-text-button fl-back" aria-label="Back to library" onClick={onLibrary}><ChevronLeft size={20} aria-hidden /> Library</button>
      <h1>Book requests</h1>
    </div></header>
    <main className="fl-scroll"><div className="fl-connection-settings fl-reader-settings">
      {data?.canRequest ? <form className="fl-connection-form" onSubmit={(event) => void requestBook(event)}>
        <h2>Request a book</h2>
        <div className="fl-organize-fields">
          <label>Book title<input id="request-title" value={title} onChange={(event) => setTitle(event.currentTarget.value)} required maxLength={160} /></label>
          <label>Author<input value={author} onChange={(event) => setAuthor(event.currentTarget.value)} maxLength={120} /></label>
          <label>Note for your administrator<input name="note" maxLength={500} /></label>
        </div>
        <button className="fl-primary" disabled={busy} type="submit">Send request</button>
      </form> : null}
      {data?.catalog.length ? <section className="fl-connection-form" aria-label="Family catalogue">
        <h2>Family catalogue</h2>
        <div className="fl-organize-fields"><label>Search Family catalogue
          <input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
        </label></div>
        {catalog.length ? <ul className="fl-connection-form">{catalog.map((book, index) => <li className="fl-discover-actions" key={book.title + index}>
          <span><strong>{book.title}</strong>{book.author ? ` · ${book.author}` : ""}</span>
          {data.canRequest ? <button className="fl-chip" type="button" onClick={() => pick(book)}>Request this book</button> : null}
        </li>)}</ul> : <p className="fl-muted-small">No books match your search.</p>}
      </section> : null}
      {data ? <section className="fl-connection-form" aria-label={admin ? "Request inbox" : "My requests"}>
        <h2>{admin ? "Request inbox" : "My requests"}</h2>
        {onReview && data.requests.some((item) => item.status === "approved" && item.requiresRating) ? (
          <button className="fl-chip" type="button" onClick={onReview}>Ratings and review</button>
        ) : null}
        {data.requests.length ? data.requests.map((item) => <article className="fl-connection-form fl-reader-entry" aria-label={item.title} key={item.id}>
          <h3>{item.title}</h3>
          <p className="fl-muted-small">{[item.author, item.reader, !admin && item.status === "available" && !item.bookId
            ? "Access limited" : labels[item.status], item.destination === "shared" ? "Shared library" : ""].filter(Boolean).join(" · ")}</p>
          {item.note ? <p>{item.note}</p> : null}
          {item.decisionNote ? <p>{item.decisionNote}</p> : null}
          {admin && (item.status === "pending" || item.status === "approved") ? <form className="fl-connection-form" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const opener = (event.nativeEvent as SubmitEvent).submitter;
            const action = opener instanceof HTMLButtonElement ? opener.value : null;
            if (action === "approve" || action === "decline") {
              void change({ action, id: item.id, note: fields.get("reply"), destination: fields.get("destination") },
                action === "approve" ? "Request approved." : "Request declined.").then((ok) => {
                if (ok && action === "approve" && opener instanceof HTMLButtonElement) onSearch?.(item, opener);
              });
            }
          }}>
            <div className="fl-organize-fields">
              <label>Reply<input name="reply" maxLength={500} defaultValue={item.decisionNote} /></label>
              <label>Add to<select name="destination" key={item.status} disabled={busy && item.status === "pending"}
                defaultValue={item.status === "pending" ? item.destination : undefined}
                value={item.status === "approved" ? item.destination : undefined}
                onChange={item.status === "approved" ? (event) =>
                  void change({ action: "destination", id: item.id, destination: event.currentTarget.value }, "Destination updated.") : undefined}>
                <option value="private">Requester’s library</option>
                <option value="shared" disabled={!item.canShare}>Shared library</option>
              </select></label>
            </div>
            {!item.canShare ? <p className="fl-muted-small">This reader can’t access the Shared library.</p> : null}
            <div className="fl-discover-actions">
              {item.status === "pending" || onSearch ? (
                <button className="fl-chip" type={item.status === "pending" ? "submit" : "button"} value="approve" disabled={busy}
                  onClick={item.status === "approved" ? (event) => onSearch?.(item, event.currentTarget) : undefined}>
                  {item.status === "approved" ? "Search releases" : onSearch ? "Approve and search" : "Approve request"}
                </button>
              ) : null}
              <button className="fl-chip" type="submit" value="decline" disabled={busy}>Decline request</button>
            </div>
          </form> : null}
          {admin && item.status === "approved" ? (
            data.editions.length ? <form className="fl-connection-form" onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get("edition") ?? "");
              const [bookId, editionId] = value.split("/");
              if (bookId && editionId) void change({ action: "deliver", id: item.id, bookId, editionId },
                item.destination === "shared" ? "Added to Shared library." : "Book delivered.");
            }}>
              <div className="fl-organize-fields"><label>Uploaded edition
                <select name="edition" defaultValue="" required>
                  <option value="" disabled>Choose an edition</option>
                  {data.editions.map((edition) => <option key={edition.editionId} value={edition.bookId + "/" + edition.editionId}
                    disabled={Boolean(item.requiresRating && !edition.reviewed)}>
                    {[edition.title, edition.author, edition.shelf, item.requiresRating && !edition.reviewed ? "Needs rating" : ""].filter(Boolean).join(" · ")}
                  </option>)}
                </select>
              </label></div>
              <button className="fl-primary" type="submit" disabled={busy || item.destination === "shared" && !item.canShare}>
                {item.destination === "shared" ? "Add to Shared library" : "Deliver to reader"}
              </button>
            </form> : <p className="fl-muted-small">Add a copy to your library, then return to deliver it.</p>
          ) : null}
          {admin && item.status === "available" && item.destination === "private" ? <button className="fl-chip" type="button" disabled={busy}
            onClick={() => void change({ action: "revoke", id: item.id }, "Reader access removed.")}>Remove reader access</button> : null}
          {!admin && (item.status === "pending" || item.status === "approved") ? <button className="fl-chip" type="button" disabled={busy}
            onClick={() => void change({ action: "withdraw", id: item.id }, "Request withdrawn.")}>Withdraw request</button> : null}
          {item.bookId ? <button className="fl-primary" type="button" onClick={() => onOpen(item.bookId!)}>Read book</button> : null}
        </article>) : <p className="fl-muted-small">No requests yet.</p>}
      </section> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div></main>
  </div>;
}
