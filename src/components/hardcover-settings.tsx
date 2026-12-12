"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "@/lib/client/library-store.ts";

type Connection = { connected: boolean; managed: boolean; canSave: boolean; needsKey: boolean; verified?: boolean };
const SETTINGS = "/api/settings/hardcover";

async function loadConnection(init?: RequestInit): Promise<Connection> {
  const response = await api(SETTINGS, init);
  const body = await response.json() as Connection & { error?: string };
  if (!response.ok) throw new Error(body.error || "Couldn’t reach the Hardcover settings.");
  return body;
}

export function HardcoverSettings({ onLibrary, onDiscover, onConnectionChanged }: {
  onLibrary: () => void;
  onDiscover: () => void;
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
      if (!controller.signal.aborted) setError("Couldn’t load the Hardcover settings.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, []);

  async function change(method: "PUT" | "POST" | "DELETE", token?: string) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await loadConnection({
        method,
        signal: controller.signal,
        ...(token === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }),
      });
      if (controller.signal.aborted) return;
      if (method !== "POST") onConnectionChanged(result.connected);
      setConnection(result);
      setDisconnecting(false);
      setMessage(method === "DELETE" ? "Hardcover disconnected." : method === "PUT"
        ? "Hardcover connected." : "Hardcover connection verified.");
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t update Hardcover.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = String(new FormData(event.currentTarget).get("token") ?? "").trim();
    event.currentTarget.reset();
    if (token) void change("PUT", token);
  }

  return (
    <div className="fl-app">
      <header className="fl-top">
        <div className="fl-top-row">
          <button type="button" className="fl-text-button fl-back" aria-label="Back to library" onClick={onLibrary}>
            <ChevronLeft size={20} aria-hidden /> Library
          </button>
          <h1>Hardcover connection</h1>
        </div>
      </header>
      <main className="fl-scroll">
        <div className="fl-connection-settings">
          <p>One Hardcover connection provides book discovery for readers on this FireLight instance.</p>
          {loading ? <p role="status">Checking connection…</p> : null}
          {connection?.managed ? <p>{connection.connected
            ? "The server’s token file is configured."
            : "The server’s token file is missing or unreadable."}</p> : null}
          {connection && !connection.managed && !connection.canSave ? <p>Configure FireLight’s server secret to save a token here.</p> : null}
          {connection && !connection.connected && !connection.managed && connection.needsKey && connection.canSave
            ? <p>FireLight couldn’t read the saved token. Enter it again to reconnect.</p> : null}
          {connection?.canSave ? (
            <form onSubmit={save} className="fl-connection-form">
              <div className="fl-organize-fields">
                <label>Hardcover API token
                  <input name="token" type="password" required autoComplete="off" maxLength={2055} disabled={busy} spellCheck={false} />
                </label>
              </div>
              <p className="fl-muted-small">Create a token with catalog and public list read access in your{" "}
                <a href="https://hardcover.app/account/api" target="_blank" rel="noreferrer">Hardcover API settings</a>.</p>
              <button type="submit" className="fl-primary" disabled={busy}>{connection.connected ? "Replace token" : "Connect Hardcover"}</button>
            </form>
          ) : null}
          {connection?.connected ? (
            <div className="fl-discover-actions">
              <button type="button" className="fl-chip" disabled={busy} onClick={() => void change("POST")}>Test connection</button>
              <button type="button" className="fl-chip" disabled={busy} onClick={onDiscover}>Open Discover</button>
              {!connection.managed && !disconnecting ? <button type="button" className="fl-chip" disabled={busy}
                onClick={() => setDisconnecting(true)}>Disconnect</button> : null}
            </div>
          ) : null}
          {disconnecting ? <div>
            <p>Disconnect Hardcover for all FireLight readers?</p>
            <div className="fl-discover-actions">
              <button type="button" className="fl-primary" disabled={busy} onClick={() => void change("DELETE")}>Disconnect Hardcover</button>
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
