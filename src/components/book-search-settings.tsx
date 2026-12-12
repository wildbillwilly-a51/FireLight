"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "@/lib/client/library-store.ts";

type Connection = {
  connected: boolean;
  managed: boolean;
  canSave: boolean;
  needsKeys: boolean;
  intakeReady: boolean;
  hydraUrl?: string;
  sabUrl?: string;
};

async function loadConnection(init: RequestInit): Promise<Connection> {
  const response = await api("/api/settings/book-search", init);
  const body = await response.json() as Connection & { error?: string };
  if (!response.ok) throw new Error(body.error || "Couldn’t reach the book search settings.");
  return body;
}

export function BookSearchSettings({ onLibrary, onConnectionChanged }: {
  onLibrary: () => void;
  onConnectionChanged: (connected: boolean) => void;
}) {
  const [connection, setConnection] = useState<Connection>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadConnection({ signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setConnection(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Couldn’t load the book search settings.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, []);

  async function change(method: "PUT" | "POST" | "DELETE", body?: string): Promise<boolean> {
    if (active.current) return false;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await loadConnection({
        method,
        signal: controller.signal,
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body }),
      });
      if (controller.signal.aborted) return false;
      onConnectionChanged(result.connected);
      setConnection(result);
      setDisconnecting(false);
      setMessage(method === "DELETE" ? "Book search disconnected." : method === "PUT"
        ? "Book search connected." : "Both connections verified.");
      return true;
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t update book search.");
      return false;
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = JSON.stringify(Object.fromEntries(new FormData(form)));
    void change("PUT", body).then((saved) => {
      if (saved) form.reset();
    });
  }

  return (
    <div className="fl-app">
      <header className="fl-top">
        <div className="fl-top-row">
          <button type="button" className="fl-text-button fl-back" aria-label="Back to library" onClick={onLibrary}>
            <ChevronLeft size={20} aria-hidden /> Library
          </button>
          <h1>Book search setup</h1>
        </div>
      </header>
      <main className="fl-scroll">
        <div className="fl-connection-settings">
          <p>Connect NZBHydra2 to find releases and SABnzbd to download them. Both services are optional for reading and adding your own files.</p>
          {loading ? <p role="status">Checking connections…</p> : null}
          {connection?.managed ? <p>{connection.connected
            ? "These connections are managed by the server."
            : "The server’s book search addresses or keys are incomplete."}</p> : null}
          {connection && !connection.managed && !connection.canSave
            ? <p>Configure FireLight’s server secret to save connections here.</p> : null}
          {connection?.needsKeys && connection.canSave
            ? <p>FireLight couldn’t read the saved connections. Enter the addresses and keys again to reconnect.</p> : null}
          {connection?.connected && !connection.intakeReady
            ? <p className="fl-muted-small">To send and import downloads, mount the completed-download folders in FireLight and configure the firelight category in SABnzbd.</p>
            : null}
          {connection?.canSave ? (
            <form key={JSON.stringify([connection.hydraUrl, connection.sabUrl])} onSubmit={save} className="fl-connection-form fl-book-search-form">
              <div className="fl-organize-fields">
                <label>NZBHydra2 address
                  <input name="hydraUrl" type="url" defaultValue={connection.hydraUrl} placeholder="http://nzbhydra2:5076"
                    required autoComplete="off" maxLength={2048} disabled={busy} spellCheck={false} />
                </label>
                <label>NZBHydra2 API key
                  <input name="hydraKey" type="password" required autoComplete="off" maxLength={1024} disabled={busy} spellCheck={false} />
                </label>
              </div>
              <div className="fl-organize-fields">
                <label>SABnzbd address
                  <input name="sabUrl" type="url" defaultValue={connection.sabUrl} placeholder="http://sabnzbd:8080"
                    required autoComplete="off" maxLength={2048} disabled={busy} spellCheck={false} />
                </label>
                <label>SABnzbd NZB key
                  <input name="sabKey" type="password" required autoComplete="off" maxLength={1024} disabled={busy} spellCheck={false} />
                </label>
              </div>
              <p className="fl-muted-small">Use addresses the FireLight server can reach. In SABnzbd, copy the NZB key from Config → General.</p>
              <button type="submit" className="fl-primary" disabled={busy}>{connection.connected ? "Replace connections" : "Connect services"}</button>
            </form>
          ) : null}
          {connection?.connected ? (
            <div className="fl-discover-actions">
              <button type="button" className="fl-chip" disabled={busy} onClick={() => void change("POST")}>Test connections</button>
              {!connection.managed && !disconnecting ? <button type="button" className="fl-chip" disabled={busy}
                onClick={() => setDisconnecting(true)}>Disconnect</button> : null}
            </div>
          ) : null}
          {disconnecting ? <div>
            <p>Disconnect book search for all FireLight readers?</p>
            <div className="fl-discover-actions">
              <button type="button" className="fl-primary" disabled={busy} onClick={() => void change("DELETE")}>Disconnect book search</button>
              <button type="button" className="fl-chip" disabled={busy} onClick={() => setDisconnecting(false)}>Cancel</button>
            </div>
          </div> : null}
          {busy ? <p role="status">Working…</p> : null}
          {message ? <p role="status">{message}</p> : null}
          {error ? <p role="alert">{error}</p> : null}
        </div>
      </main>
    </div>
  );
}
