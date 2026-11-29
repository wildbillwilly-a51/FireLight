"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/client/library-store.ts";

type ReaderList = {
  readers: Array<{ id: string; username: string; role: "admin" | "reader"; disabled: boolean; sources: string[]; local: boolean }>;
  sources: Array<{ id: string; label: string }>;
};

async function readResponse<T>(response: Response): Promise<T> {
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "Couldn’t update the account settings.");
  return body;
}

export function ReaderSettings({ admin, localSignIn, onLibrary }: {
  admin: boolean;
  localSignIn: boolean;
  onLibrary: () => void;
}) {
  const [settings, setSettings] = useState<ReaderList>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    void api("/api/settings/readers", { signal: controller.signal })
      .then(readResponse<ReaderList>).then(setSettings)
      .catch(() => {
        if (!controller.signal.aborted) setError("Couldn’t load the reader settings.");
      });
    return () => controller.abort();
  }, [admin]);

  async function write(url: string, method: string, body: object, success: string, form?: HTMLFormElement) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (method === "POST") setSettings(await readResponse<ReaderList>(response));
      else await readResponse(response);
      form?.reset();
      setMessage(success);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t update the account settings.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, url: string, method: string, details: object, success: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void write(url, method, { ...details, ...body }, success, form);
  }

  return <div className="fl-app">
    <header className="fl-top">
      <div className="fl-top-row">
        <button type="button" className="fl-text-button fl-back" onClick={onLibrary}>
          <ChevronLeft size={20} aria-hidden /> Library
        </button>
        <h1>{admin ? "Reader settings" : "Account settings"}</h1>
      </div>
    </header>
    <main className="fl-scroll">
      <div className="fl-hardcover-settings">
        {admin && localSignIn ? (
          <form className="fl-hardcover-form" onSubmit={(event) => submit(event, "/api/settings/readers", "POST", { action: "add" }, "Reader added.")}>
            <h2>Add a reader</h2>
            <div className="fl-organize-fields">
              <label>Username<input name="username" required maxLength={48} autoCapitalize="none" autoComplete="off" /></label>
              <label>Initial password<input name="password" type="password" required minLength={12} maxLength={512} autoComplete="new-password" /></label>
            </div>
            <button className="fl-primary" type="submit" disabled={busy}>Add reader</button>
          </form>
        ) : null}
        {admin && settings ? (
          <section className="fl-hardcover-form" aria-label="Readers">
            <h2>Readers</h2>
            {settings.readers.filter((reader) => reader.role === "reader").map((reader) => (
              <section key={reader.id} className="fl-hardcover-form" aria-label={reader.username}>
                <h3>{reader.username}{reader.disabled ? " · Disabled" : ""}</h3>
                {settings.sources.map((source) => (
                  <label className="fl-prompt-check" key={source.id}>
                    <input type="checkbox" checked={reader.sources.includes(source.id)} disabled={busy}
                      onChange={(event) => void write("/api/settings/readers", "POST",
                        { action: "source", id: reader.id, source: source.id, enabled: event.currentTarget.checked }, "Library access updated.")} />
                    {source.label}
                  </label>
                ))}
                <button type="button" className="fl-chip" disabled={busy}
                  onClick={() => void write("/api/settings/readers", "POST",
                    { action: "access", id: reader.id, enabled: reader.disabled }, "Reader access updated.")}>
                  {reader.disabled ? "Enable reader" : "Disable reader"}
                </button>
                {reader.local && localSignIn ? (
                  <form className="fl-hardcover-form" onSubmit={(event) => submit(event, "/api/settings/readers", "POST",
                    { action: "reset", id: reader.id }, "Password reset.")}>
                    <div className="fl-organize-fields"><label>New password
                      <input name="password" type="password" required minLength={12} maxLength={512} autoComplete="new-password" />
                    </label></div>
                    <button className="fl-chip" type="submit" disabled={busy}>Reset password</button>
                  </form>
                ) : null}
              </section>
            ))}
            {!settings.readers.some((reader) => reader.role === "reader") ? <p className="fl-muted-small">No readers yet.</p> : null}
          </section>
        ) : null}
        {localSignIn ? (
          <form className="fl-hardcover-form" onSubmit={(event) => submit(event, "/api/auth/local", "PATCH", {}, "Your password was changed.")}>
            <h2>Change your password</h2>
            <div className="fl-organize-fields">
              <label>Current password<input name="current" type="password" required autoComplete="current-password" /></label>
              <label>New password<input name="password" type="password" required minLength={12} maxLength={512} autoComplete="new-password" /></label>
            </div>
            <button className="fl-primary" type="submit" disabled={busy}>Change password</button>
          </form>
        ) : null}
        {message ? <p role="status">{message}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </main>
  </div>;
}
