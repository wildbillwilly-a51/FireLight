"use client";

import { useEffect, useRef, useState } from "react";
import type { BookDestination } from "@/lib/books/destination.ts";
import { api, syncNow } from "@/lib/client/library-store.ts";
import { BookDestinationPicker } from "./book-destination-picker.tsx";

type Download = { id: string; name: string; destination?: BookDestination };
const ROUTE = "/api/books/downloads";

export function DownloadInbox({ shared }: { shared: boolean }) {
  const [books, setBooks] = useState<Download[]>();
  const [selected, setSelected] = useState<string>();
  const [destination, setDestination] = useState<BookDestination>("private");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api(ROUTE, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const result = await response.json() as { books: Download[] };
      if (!controller.signal.aborted) setBooks(result.books);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Couldn’t load completed downloads.");
    });
    return () => {
      controller.abort();
      sending.current?.abort();
    };
  }, []);

  const book = books?.find(item => item.id === selected);
  const target = book?.destination ?? destination;
  async function add() {
    if (!book || sending.current) return;
    const controller = new AbortController();
    sending.current = controller;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const response = await api(ROUTE, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: book.id, destination: target }),
      }, 75_000);
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(result?.error || "Couldn’t add this book.");
      }
      if (controller.signal.aborted) return;
      setBooks(current => current?.filter(item => item.id !== book.id));
      setSelected(undefined);
      setNotice(target === "private" ? "Added to Private." : "Added to Shared library.");
      void syncNow();
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message || "Couldn’t add this book.");
    } finally {
      sending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form className="fl-explore-form" onSubmit={event => { event.preventDefault(); void add(); }}>
    <div className="fl-explore-fields">
      <BookDestinationPicker value={target} onChange={setDestination} shared={shared} disabled={busy || Boolean(book?.destination)} />
      {!books && !error ? <p role="status" className="fl-muted-small">Loading completed downloads…</p> : null}
      {books?.length === 0 ? <p className="fl-muted-small">No completed books to import.</p> : null}
      {books?.length ? <ul className="fl-find-results" aria-label="Completed books">
        {books.map(item => <li key={item.id}>
          <label className="fl-find-release fl-prompt-check">
            <input type="radio" name="completed-book" checked={item.id === selected} disabled={busy}
              onChange={() => { setSelected(item.id); setError(""); setNotice(""); }} />
            <span>{item.name}</span>
          </label>
        </li>)}
      </ul> : null}
      {error ? <p role="alert" className="fl-find-error">{error}</p> : null}
      {notice ? <p role="status" className="fl-muted-small">{notice}</p> : null}
    </div>
    <div className="fl-explore-footer">
      <span />
      <button type="submit" className="fl-primary" disabled={!book || busy}>{busy ? "Adding…" : "Add to library"}</button>
    </div>
  </form>;
}
