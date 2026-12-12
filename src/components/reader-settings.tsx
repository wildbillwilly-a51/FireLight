"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { FAMILY_SOURCE, MANAGED_PROFILES, type ManagedReader } from "@/lib/accounts/reader-profile.ts";
import type { RatingPolicy } from "@/lib/accounts/content-ratings.ts";
import { api } from "@/lib/client/library-store.ts";
import { ContentLabelFields } from "./content-label-fields.tsx";

type ReaderList = {
  readers: Array<{ id: string; username: string; role: "admin" | "reader"; disabled: boolean; sources: string[]; local: boolean; managed: ManagedReader | null; rating: RatingPolicy | null }>;
  sources: Array<{ id: string; label: string }>;
};

function ProfileOptions() {
  return <>
    <option value="unrestricted">Unrestricted</option>
    {Object.entries(MANAGED_PROFILES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
  </>;
}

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
        <button type="button" className="fl-text-button fl-back" aria-label="Back to library" onClick={onLibrary}>
          <ChevronLeft size={20} aria-hidden /> Library
        </button>
        <h1>{admin ? "Reader settings" : "Account settings"}</h1>
      </div>
    </header>
    <main className="fl-scroll">
      <div className="fl-connection-settings fl-reader-settings">
        {admin && localSignIn ? (
          <form className="fl-connection-form" onSubmit={(event) => submit(event, "/api/settings/readers", "POST", { action: "add" }, "Reader added.")}>
            <h2>Add a reader</h2>
            <div className="fl-organize-fields">
              <label>Username<input name="username" required maxLength={48} autoCapitalize="none" autoComplete="off" /></label>
              <label>Initial password<input name="password" type="password" required minLength={12} maxLength={512} autoComplete="new-password" /></label>
              <label>Reader profile<select name="profile" defaultValue="unrestricted"><ProfileOptions /></select></label>
            </div>
            <button className="fl-primary" type="submit" disabled={busy}>Add reader</button>
          </form>
        ) : null}
        {admin && settings ? (
          <section className="fl-connection-form" aria-label="Readers">
            <h2>Readers</h2>
            {settings.readers.some((reader) => reader.managed) ? <p className="fl-muted-small">
              Managed readers can use the Family shelf and books delivered to them. Uploads and release downloads are off.
              Changing the preset resets the age limit. Blocked content and edition exceptions stay in place between managed presets.
              Switching to Unrestricted restores earlier library access and clears saved content limits and edition exceptions.
            </p> : null}
            {settings.readers.filter((reader) => reader.role === "reader").map((reader) => (
              <section key={reader.id} className="fl-connection-form fl-reader-entry" aria-label={reader.username}>
                <h3>{reader.username}{reader.disabled ? " · Disabled" : ""}</h3>
                <div className="fl-organize-fields"><label>Reader profile
                  <select value={reader.managed?.profile ?? "unrestricted"} disabled={busy}
                    onChange={(event) => void write("/api/settings/readers", "POST", { action: "profile", id: reader.id, profile: event.currentTarget.value }, "Reader profile updated.")}>
                    <ProfileOptions />
                  </select>
                </label></div>
                {reader.managed ? (
                  <fieldset>
                    <legend>Reader controls</legend>
                    <div className="fl-discover-actions">
                      {([["library", "Library"], ["catalog", "Family catalogue"], ["requests", "Book requests"]] as const).map(([key, label]) => (
                        <label className="fl-prompt-check" key={key}>
                          <input type="checkbox" checked={reader.managed?.[key] === true} disabled={busy}
                            onChange={(event) => void write("/api/settings/readers", "POST",
                              { action: "profile", id: reader.id, ...reader.managed, [key]: event.currentTarget.checked }, "Reader controls updated.")} />
                          {label}
                        </label>
                      ))}
                    </div>
                    <p className="fl-muted-small">The catalogue shows approved titles. Library controls reading.</p>
                  </fieldset>
                ) : null}
                {reader.rating ? (
                  <form className="fl-connection-form" key={JSON.stringify(reader.rating)} onSubmit={(event) => {
                    event.preventDefault();
                    const fields = new FormData(event.currentTarget);
                    void write("/api/settings/readers", "POST", {
                      action: "rating", id: reader.id, maxAge: Number(fields.get("maxAge")), blocked: fields.getAll("labels"),
                    }, "Content limits saved.");
                  }}>
                    <div className="fl-organize-fields"><label>Age limit
                      <input name="maxAge" type="number" min={0} max={18} step={1} required disabled={busy} defaultValue={reader.rating.maxAge} />
                    </label></div>
                    <p className="fl-muted-small">Show reviewed books rated for this age or younger.</p>
                    <ContentLabelFields legend="Block content" selected={reader.rating.blocked} disabled={busy} />
                    <button className="fl-primary" type="submit" disabled={busy}>Save content limits</button>
                  </form>
                ) : null}
                {settings.sources.filter((source) => !reader.managed || source.id === FAMILY_SOURCE).map((source) => (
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
                  <form className="fl-connection-form" onSubmit={(event) => submit(event, "/api/settings/readers", "POST",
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
          <form className="fl-connection-form" onSubmit={(event) => submit(event, "/api/auth/local", "PATCH", {}, "Your password was changed.")}>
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
