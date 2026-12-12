"use client";

import { useEffect, useState, type FormEvent } from "react";
import { clearSignedOut } from "@/lib/client/account.ts";

export function LocalSignIn({ bookId }: { bookId?: string }) {
  const [setup, setSetup] = useState<boolean>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/auth/local", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const info = await response.json() as { setup: boolean };
        setSetup(info.setup);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Couldn’t reach FireLight. Reload the page to try again.");
      });
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/local", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(fields)),
      });
      if (!response.ok) {
        const result = await response.json() as { error?: string };
        throw new Error(result.error || "Couldn’t sign in.");
      }
      clearSignedOut();
      location.assign(bookId ? `/?book=${encodeURIComponent(bookId)}` : "/");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t sign in.");
      setBusy(false);
    }
  }

  return <main className="fl-gate">
    <h1>{setup ? "Set up FireLight" : "FireLight"}</h1>
    {setup === undefined && !error ? <p role="status">Checking sign-in…</p> : null}
    {setup !== undefined ? (
      <form className="fl-hardcover-form fl-gate-form" onSubmit={(event) => void submit(event)}>
        <div className="fl-organize-fields">
          {setup ? <label>Setup code<input name="setupCode" type="password" required autoComplete="off" maxLength={256} /></label> : null}
          <label>Username<input name="username" required autoComplete="username" autoCapitalize="none" maxLength={48} /></label>
          <label>Password<input name="password" type="password" required minLength={12} maxLength={512}
            autoComplete={setup ? "new-password" : "current-password"} /></label>
        </div>
        {setup ? <p className="fl-muted-small">Use the setup code from the person who runs FireLight. Choose a password of at least 12 characters.</p> : null}
        <button type="submit" className="fl-primary" disabled={busy}>{setup ? "Create administrator" : "Sign in"}</button>
      </form>
    ) : null}
    {error ? <p role="alert">{error}</p> : null}
  </main>;
}
