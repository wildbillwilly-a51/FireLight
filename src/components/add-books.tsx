"use client";

import { Upload } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { BOOK_FORMATS } from "@/lib/books/contract.ts";
import { UPLOAD_CHUNK_BYTES, type UploadDestination } from "@/lib/books/destination.ts";
import { api, syncNow, Unreachable } from "@/lib/client/library-store.ts";
import { BookDestinationPicker } from "./book-destination-picker.tsx";
import { DownloadInbox } from "./download-inbox.tsx";
import { Sheet } from "./reader/sheet.tsx";

const ROUTE = "/api/books/add";

async function responseBody<T>(response: Response): Promise<T> {
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "Couldn’t add this book.");
  return body;
}

type Outcome = { name: string; message: string };

async function sendPart(id: string, offset: number, body: Blob, signal: AbortSignal) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await api(`${ROUTE}?id=${id}&offset=${offset}`, { method: "PUT", signal, body }, 90_000);
      await responseBody(response);
      return;
    } catch (error) {
      if (signal.aborted || !(error instanceof Unreachable) || attempt === 2) throw error;
    }
  }
}

export function AddBooks({ shared, family, fromDownloads, onClose, returnTo }: {
  shared: boolean;
  family?: boolean;
  fromDownloads?: boolean;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  const [destination, setDestination] = useState<UploadDestination>("private");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!files.length || active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setOutcomes([]);
    let added = false;
    const jsonRequest = (body: object, timeout?: number) => api(ROUTE, {
      method: "POST", signal, body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
    }, timeout);
    for (const file of files) {
      if (signal.aborted) break;
      let id = "";
      let finishing = false;
      try {
        setProgress(`Uploading ${file.name}…`);
        const started = await responseBody<{ id: string }>(await jsonRequest({ name: file.name, bytes: file.size, destination }));
        id = started.id;
        for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_BYTES) {
          const part = file.slice(offset, offset + UPLOAD_CHUNK_BYTES);
          await sendPart(id, offset, part, signal);
        }
        finishing = true;
        setProgress(`Reading ${file.name}…`);
        const result = await responseBody<{ duplicate: boolean }>(await jsonRequest({ id }, 75_000));
        added ||= !result.duplicate;
        setOutcomes((current) => [...current, { name: file.name, message: result.duplicate
          ? "Already in this library." : destination === "family" ? "Added to Family shelf." : destination === "private" ? "Added to Private." : "Added to Shared library." }]);
      } catch (failure) {
        const unknown = finishing && failure instanceof Unreachable && !signal.aborted;
        if (id && !unknown) await api(`${ROUTE}?id=${id}`, { method: "DELETE" }, 2500).catch(() => undefined);
        if (!signal.aborted) {
          const message = unknown ? "Import may still be finishing. Check your library in a moment."
            : failure instanceof Unreachable ? "Connection lost. Try adding this file again."
            : failure instanceof Error ? failure.message : "Couldn’t add this book.";
          setOutcomes((current) => [...current, { name: file.name, message }]);
        }
      }
    }
    active.current = null;
    if (added) void syncNow();
    if (signal.aborted) return;
    setFiles([]);
    if (picker.current) picker.current.value = "";
    setProgress("");
    setBusy(false);
  }

  const select = (input: FileList | null) => {
    if (!busy) setFiles(Array.from(input ?? []));
  };

  function close() {
    active.current?.abort();
    onClose();
  }

  return <Sheet label={fromDownloads ? "Import downloads" : "Add books"} dim fitVisibleViewport className="fl-find-sheet fl-explore-sheet" backdropClassName="fl-find-backdrop"
    onClose={close} returnTo={returnTo}>
    <div className="fl-sheet-head">
      <h2>{fromDownloads ? "Import downloads" : "Add books"}</h2>
      <button type="button" className="fl-sheet-done" onClick={close}>Close</button>
    </div>
    {fromDownloads ? <DownloadInbox shared={shared} /> : <form className="fl-explore-form" onSubmit={(event) => void add(event)}
      onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); select(event.dataTransfer.files); }}>
      <div className="fl-explore-fields">
        <BookDestinationPicker value={destination} onChange={setDestination} shared={shared} disabled={busy}
          onFamily={family ? () => setDestination("family") : undefined} />
        <p className="fl-muted-small">{destination === "private"
          ? "Only you can see these books in FireLight." : destination === "family"
            ? "Readers with access to the Family shelf can see these books."
            : "Readers with access to the shared library can see these books."}</p>
        {!shared ? <p className="fl-muted-small">Ask an administrator for shared library access.</p> : null}
        <label className="fl-explore-field">Book files
          <input ref={picker} type="file" multiple accept={Object.keys(BOOK_FORMATS).join(",")} disabled={busy}
            onChange={(event) => select(event.currentTarget.files)} />
        </label>
        {files.length ? <p className="fl-muted-small">{files.length} {files.length === 1 ? "file" : "files"} selected</p> : null}
        <p className="fl-muted-small">EPUB, text-based PDF, TXT, RTF, MOBI and AZW3</p>
        {progress ? <p role="status"><Upload size={14} aria-hidden /> {progress}</p> : null}
        {outcomes.length ? <ul aria-live="polite" className="fl-upload-outcomes">
          {outcomes.map((result, index) => <li key={index}><strong>{result.name}</strong> {result.message}</li>)}
        </ul> : null}
      </div>
      <div className="fl-explore-footer">
        <span />
        <button type="submit" className="fl-primary" disabled={busy || !files.length}>Add to library</button>
      </div>
    </form>}
  </Sheet>;
}
