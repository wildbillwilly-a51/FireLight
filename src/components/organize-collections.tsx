"use client";

import { useEffect, useImperativeHandle, useRef, useState, type FormEvent, type Ref } from "react";
import { collectionRequest } from "@/lib/client/library-store.ts";
import type { CollectionAction, CollectionCatalog, CollectionSuggestion, NamedCollection } from "@/lib/library/collections.ts";
import type { ManifestBook } from "@/lib/library/queries.ts";
import { matchesSearch } from "@/lib/library/shelf-order.ts";
import { Prompt } from "./prompt.tsx";
import { Sheet } from "./reader/sheet.tsx";

type Panel = "list" | "review" | { id: string | null; parentId: string | null };
type EditorHandle = { dirty: boolean };

export function OrganizeCollections({ books, initial, onClose, returnTo }: {
  books: ManifestBook[];
  initial: string;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  const [panel, setPanel] = useState<Panel>(initial === "review" ? "review" : initial === "list" ? "list" : { id: initial, parentId: null });
  const [catalog, setCatalog] = useState<CollectionCatalog | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState<"close" | "list" | null>(null);
  const editor = useRef<EditorHandle>(null);

  useEffect(() => {
    let open = true;
    collectionRequest().then((result) => { if (open) setCatalog(result); })
      .catch((error: Error) => { if (open) setError(error.message); });
    return () => { open = false; };
  }, []);

  async function submit(action: CollectionAction): Promise<boolean> {
    setError("");
    setBusy(true);
    try {
      setCatalog(await collectionRequest(action));
      return true;
    } catch (error) {
      setError((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const choose = (next: Panel) => {
    setError("");
    setPanel(next);
  };
  const leave = (where: "close" | "list") => {
    setLeaving(null);
    if (where === "close") onClose();
    else choose("list");
  };
  const askToLeave = (where: "close" | "list") => {
    if (busy) return;
    if (editor.current?.dirty) setLeaving(where);
    else leave(where);
  };
  const close = () => askToLeave("close");
  const current = catalog && typeof panel === "object" ? catalog.collections.find((item) => item.id === panel.id) : undefined;
  const title = panel === "review" ? "Suggested collections" : typeof panel === "object"
    ? panel.id ? "Edit collection" : panel.parentId ? "New subcollection" : "New collection" : "Manage collections";

  return (
    <>
      <Sheet label={title} dim className="fl-navigate-sheet fl-organize" onClose={close} returnTo={returnTo}>
        <div className="fl-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="fl-sheet-done" aria-disabled={busy || undefined} onClick={close}>Close</button>
        </div>
        {error ? <p role="alert" className="fl-muted-small">{error}</p> : null}
        {!catalog ? (error ? null : <p role="status" className="fl-muted-small">Loading collections…</p>) : panel === "review" ? (
          <ReviewSuggestions suggestions={catalog.suggestions} busy={busy} submit={submit} onList={() => choose("list")} />
        ) : panel === "list" ? (
          <>
            <div className="fl-filter-row fl-organize-actions">
              <button type="button" className="fl-chip" onClick={() => choose("review")}>Suggestions{catalog.suggestions.length ? ` (${catalog.suggestions.length})` : ""}</button>
              <button type="button" className="fl-primary" onClick={() => choose({ id: null, parentId: null })}>New collection</button>
            </div>
            <div className="fl-navigate-list">
              {catalog.collections.filter((item) => !item.parentId).map((parent) => (
                <section key={parent.id} aria-label={parent.name}>
                  <button type="button" className="fl-contents-row" onClick={() => choose({ id: parent.id, parentId: null })}>{parent.name}</button>
                  {catalog.collections.filter((item) => item.parentId === parent.id).map((child) => (
                    <button type="button" key={child.id} className="fl-contents-row fl-organize-child" onClick={() => choose({ id: child.id, parentId: parent.id })}>{child.name}</button>
                  ))}
                  <button type="button" className="fl-text-button fl-organize-child" aria-label={`Add subcollection to ${parent.name}`} onClick={() => choose({ id: null, parentId: parent.id })}>Add subcollection</button>
                </section>
              ))}
              {!catalog.collections.length ? <p className="fl-muted-small fl-organize-inset">Create a collection or review suggestions to get started.</p> : null}
            </div>
          </>
        ) : panel.id && !current ? (
          <>
            <p className="fl-muted-small">This collection is no longer available.</p>
            <button type="button" className="fl-text-button" onClick={() => choose("list")}>Manage collections</button>
          </>
        ) : (
          <CollectionEditor
            key={panel.id ?? panel.parentId ?? "new"}
            ref={editor}
            current={current}
            books={books}
            parentId={current?.parentId ?? panel.parentId}
            hasChildren={Boolean(current && catalog.collections.some((item) => item.parentId === current.id))}
            busy={busy}
            onBack={() => askToLeave("list")}
            submit={async (action) => { if (await submit(action)) choose("list"); }}
          />
        )}
      </Sheet>
      {leaving ? (
        <Prompt
          title="Discard collection changes?"
          primary="Discard changes"
          secondary="Keep editing"
          alert
          onPrimary={() => leave(leaving)}
          onSecondary={() => setLeaving(null)}
          returnTo={() => document.querySelector<HTMLElement>(".fl-organize")}
        />
      ) : null}
    </>
  );
}

function ReviewSuggestions({ suggestions, busy, submit, onList }: {
  suggestions: CollectionSuggestion[];
  busy: boolean;
  submit: (action: CollectionAction) => Promise<boolean>;
  onList: () => void;
}) {
  const [selected, setSelected] = useState(new Set<string>());
  const picked = suggestions.filter((item) => selected.has(item.bookId));
  async function review(action: "approve" | "dismiss") {
    if (await submit({ action, items: picked.map(({ bookId, destination }) => ({ bookId, destination })) })) setSelected(new Set());
  }

  return (
    <>
      <div className="fl-filter-row fl-organize-actions">
        <button type="button" className="fl-text-button" disabled={busy} onClick={onList}>Manage collections</button>
        <span className="fl-grow" />
        {suggestions.length ? (
          <button type="button" className="fl-text-button" disabled={busy} onClick={() => setSelected(picked.length === suggestions.length ? new Set() : new Set(suggestions.map((item) => item.bookId)))}>
            {picked.length === suggestions.length ? "Clear selection" : "Select all"}
          </button>
        ) : null}
      </div>
      <div className="fl-navigate-list" aria-label="Book suggestions">
        {suggestions.map((item) => (
          <label key={item.bookId} className="fl-contents-row fl-organize-row">
            <input type="checkbox" checked={selected.has(item.bookId)} disabled={busy} onChange={(event) => {
              const checked = event.target.checked;
              setSelected((previous) => {
                const next = new Set(previous);
                if (checked) next.add(item.bookId);
                else next.delete(item.bookId);
                return next;
              });
            }} />
            <span className="fl-organize-book">
              <strong>{item.title}</strong>
              <span className="fl-muted-small">{item.author ? `${item.author} · ` : ""}{item.path}{item.position !== null ? ` · #${item.position}` : ""}</span>
              <span className="fl-muted-small">{item.reason}</span>
            </span>
          </label>
        ))}
        {!suggestions.length ? <p role="status" className="fl-muted-small fl-organize-inset">No new collection suggestions.</p> : null}
      </div>
      {suggestions.length ? (
        <div className="fl-filter-row fl-organize-actions fl-organize-footer">
          <button type="button" className="fl-text-button" disabled={busy || !picked.length} onClick={() => void review("dismiss")}>Dismiss selected</button>
          <button type="button" className="fl-primary" disabled={busy || !picked.length} onClick={() => void review("approve")}>Add selected{picked.length ? ` (${picked.length})` : ""}</button>
        </div>
      ) : null}
    </>
  );
}

function CollectionEditor({ current, parentId, books, hasChildren, busy, submit, onBack, ref }: {
  current?: NamedCollection;
  parentId: string | null;
  books: ManifestBook[];
  hasChildren: boolean;
  busy: boolean;
  submit: (action: CollectionAction) => Promise<void>;
  onBack: () => void;
  ref: Ref<EditorHandle>;
}) {
  const [name, setName] = useState(current?.name ?? "");
  const [query, setQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [original] = useState(() => new Map(current?.members.map(({ bookId, position }) => [bookId, position === null ? "" : String(position)])));
  const [members, setMembers] = useState(() => new Map(original));
  const filtered = query.trim() ? books.filter((book) => matchesSearch(query.trim(), [book.title, book.author])) : books;
  const ordered = [...filtered].sort((a, b) => Number(original.has(b.id)) - Number(original.has(a.id)) || a.title.localeCompare(b.title));
  const valid = [...members.values()].every((value) => !value || (Number(value) >= 0.001 && Number(value) <= 9999));
  const changed = [...new Set([...original.keys(), ...members.keys()])].filter((id) => original.get(id) !== members.get(id));
  const dirty = name !== (current?.name ?? "") || changed.length > 0;
  useImperativeHandle(ref, () => ({ dirty }), [dirty]);

  function change(bookId: string, value: string | null) {
    setMembers((previous) => {
      const next = new Map(previous);
      if (value === null) next.delete(bookId);
      else next.set(bookId, value);
      return next;
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid || !name.trim()) return;
    const edits = changed.map((bookId) => ({ bookId, include: members.has(bookId), position: Number(members.get(bookId)) || null }));
    void submit({ action: "save", edit: { id: current?.id ?? null, parentId, name, members: edits } });
  }

  return (
    <form className="fl-organize-form" onSubmit={save}>
      <div className="fl-organize-fields">
        <label>Collection name<input value={name} maxLength={80} required disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
        <label>Find books<input type="search" value={query} placeholder="Title or author" disabled={busy} onChange={(event) => setQuery(event.target.value)} /></label>
      </div>
      <div className="fl-navigate-list" aria-label="Choose books">
        {ordered.map((book) => (
          <div key={book.id} className="fl-contents-row fl-organize-row">
            <label className="fl-organize-choice">
              <input type="checkbox" checked={members.has(book.id)} disabled={busy} onChange={(event) => change(book.id, event.target.checked ? original.get(book.id) ?? "" : null)} />
              <span className="fl-organize-book"><strong>{book.title}</strong>{book.author ? <span className="fl-muted-small">{book.author}</span> : null}</span>
            </label>
            {members.has(book.id) ? <input className="fl-organize-position" type="number" min="0.001" max="9999" step="any" placeholder="Order" aria-label={`Reading order for ${book.title}`} value={members.get(book.id)} disabled={busy} onChange={(event) => change(book.id, event.target.value)} /> : null}
          </div>
        ))}
        {!ordered.length ? <p className="fl-muted-small fl-organize-inset">No matching books.</p> : null}
      </div>
      {confirmDelete && current ? (
        <div className="fl-filter-row fl-organize-actions fl-organize-footer">
          <span className="fl-muted-small">Books stay in your library.</span>
          <button type="button" className="fl-text-button" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</button>
          <button type="button" className="fl-text-button" disabled={busy} onClick={() => void submit({ action: "delete", id: current.id })}>Delete collection</button>
        </div>
      ) : (
        <div className="fl-filter-row fl-organize-actions fl-organize-footer">
          <button type="button" className="fl-text-button" disabled={busy} onClick={onBack}>Back</button>
          {current && !hasChildren ? <button type="button" className="fl-text-button" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete…</button> : null}
          <button type="submit" className="fl-primary" disabled={busy || !valid || !name.trim()}>Save</button>
        </div>
      )}
    </form>
  );
}
