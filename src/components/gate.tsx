"use client";

// What shows instead of the library when no reader's data can open on this
// page: signed out on this device, sign-in needed, an account that cannot use
// FireLight, or no connection on a device that has never signed in.

import { clearSignedOut } from "@/lib/client/account.ts";

export type GateKind = "signed-out" | "sign-in" | "offline" | "refused" | "stopped";

export function Gate({ kind, message, incomplete = false, localSignIn = false }: {
  kind: GateKind; message?: string; incomplete?: boolean; localSignIn?: boolean;
}) {
  const signIn = (
    // A full page load is required so the sign-in portal can run.
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a className="fl-primary" href="/?sign-in=1" onClick={() => { if (!localSignIn) clearSignedOut(); }}>
      Sign in
    </a>
  );
  return (
    <main className="fl-gate">
      {kind === "signed-out" && incomplete ? (
        <>
          <h1>Signed out</h1>
          <p>
            Some FireLight data is still on this device, because another FireLight tab or window is open. Close it, then reload this
            page to finish removing it.
          </p>
        </>
      ) : kind === "signed-out" ? (
        <>
          <h1>Signed out</h1>
          <p>Your books, places and bookmarks were removed from this device. They are still in FireLight.</p>
          {signIn}
        </>
      ) : kind === "stopped" ? (
        <>
          <h1>Signed out</h1>
          <p>FireLight was signed out in another window.</p>
          {signIn}
        </>
      ) : kind === "sign-in" ? (
        <>
          <h1>FireLight</h1>
          <p>Sign in to load your library.</p>
          {signIn}
        </>
      ) : kind === "offline" ? (
        <>
          <h1>FireLight</h1>
          <p>Connect to the internet once to load your library.</p>
        </>
      ) : (
        <>
          <h1>FireLight</h1>
          <p>{message ?? "This account cannot use FireLight."}</p>
        </>
      )}
    </main>
  );
}
