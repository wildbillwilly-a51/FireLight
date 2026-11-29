"use client";

// FireLight is one page ("/"), so the cached shell can open any screen offline.
// The open book lives in the address as "/?book=<id>".

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { clearSignedOut, localSignInGate, onStop, resolveAccount, updateConnections, type Account, type Boot, type StopReason } from "@/lib/client/account.ts";
import { current, flushPlaces, init, subscribe, syncNow, type Snapshot } from "@/lib/client/library-store.ts";
import { hasOfflineShell, prepareOfflineShell } from "@/lib/client/offline-shell.ts";
import { watchHomeScreenGap } from "@/lib/home-screen-gap.ts";
import { COLLECTION_ID } from "@/lib/library/collections.ts";
import { THEME_STORAGE_KEY } from "@/lib/theme.ts";
import { discoverFrom, discoverUrl, type DiscoverLocation } from "@/lib/discover.ts";
import type { BookSuggestion } from "@/lib/book-suggestions.ts";
import { BookSearchSettings } from "./book-search-settings.tsx";
import { Discover } from "./discover.tsx";
import { FindBooks } from "./find-books.tsx";
import { Gate } from "./gate.tsx";
import { HardcoverSettings } from "./hardcover-settings.tsx";
import { Library, NO_BROWSE, type Browse } from "./library.tsx";
import { LocalSignIn } from "./local-sign-in.tsx";
import { ReaderSettings } from "./reader-settings.tsx";
import { Reader } from "./reader.tsx";

type Route = { name: "library"; collectionId: string | null; groupId: string | null } |
  { name: "reader"; bookId: string } | { name: "discover"; location: DiscoverLocation } | { name: "hardcover" } | { name: "bookSearch" } | { name: "readers" };

function routeFrom(search: string): Route {
  const params = new URLSearchParams(search);
  if (params.get("settings") === "book-search") return { name: "bookSearch" };
  if (params.get("settings") === "hardcover") return { name: "hardcover" };
  if (params.get("settings") === "readers") return { name: "readers" };
  const book = params.get("book");
  if (book && /^b_[0-9a-f]{20}$/.test(book)) return { name: "reader", bookId: book };
  const discovery = discoverFrom(params);
  if (discovery) return { name: "discover", location: discovery };
  const group = params.get("group");
  const groupId = group && (group === "collections" || COLLECTION_ID.test(group)) ? group : null;
  const collection = params.get("collection");
  return { name: "library", groupId, collectionId: !groupId && collection && /^s_[0-9a-f]{20}$/.test(collection) ? collection : null };
}

const NAVIGATE = "firelight-navigate";

function subscribeToAddress(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(NAVIGATE, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(NAVIGATE, onChange);
  };
}

function navigate(url: string, state: unknown = null) {
  history.pushState(state, "", url);
  window.dispatchEvent(new Event(NAVIGATE));
}

function currentTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

const SYNC_EVERY_MS = 5 * 60_000;

export function App({ localSignIn }: { localSignIn: boolean }) {
  const [view, setView] = useState<Snapshot>(() => current());
  // The address is the source of truth for which screen is open.
  const search = useSyncExternalStore(subscribeToAddress, () => location.search, () => null);
  const route = search === null ? null : routeFrom(search);
  // Only read in the browser: nothing theme-dependent renders before local data loads.
  const [theme, setTheme] = useState<"light" | "dark">(() => (typeof document === "undefined" ? "dark" : currentTheme()));
  const [shellReady, setShellReady] = useState(false);
  // The library's search and filters, kept here so they are still there after reading a book.
  const [browse, setBrowse] = useState<Browse>(NO_BROWSE);
  const [release, setRelease] = useState<{ book: BookSuggestion; opener: HTMLButtonElement } | null>(null);
  // Which reader this page is for (src/lib/client/account.ts); fixed for the page's life.
  const [boot, setBoot] = useState<Boot | null>(null);
  const [stopReason, setStopReason] = useState<StopReason | null>(null);

  useEffect(() => subscribe(setView), []);
  useEffect(() => onStop(setStopReason), []);

  useEffect(() => {
    if (new URL(location.href).searchParams.has("sign-in")) {
      if (localSignIn) {
        void localSignInGate().then(setBoot);
        return;
      }
      // Back from the external portal: sign in normally from now on.
      clearSignedOut();
    }
    void resolveAccount().then(setBoot);
  }, [localSignIn]);
  const ready = boot?.kind === "ready";

  // iPhone Home Screen app: measure the strip iOS keeps below the page (home-screen-gap.ts).
  useEffect(() => watchHomeScreenGap(), []);

  // Safari on iPhone and iPad can ignore the page's "no zoom" setting; its own
  // pinch events can still be stopped. (Text size is in the reader's Aa menu.)
  useEffect(() => {
    const stop = (event: Event) => event.preventDefault();
    const events = ["gesturestart", "gesturechange"];
    for (const name of events) document.addEventListener(name, stop, { passive: false });
    return () => {
      for (const name of events) document.removeEventListener(name, stop);
    };
  }, []);

  useEffect(() => {
    const url = new URL(location.href);
    // Back from the full the sign-in proxy sign-in: tidy the address.
    if (!localSignIn && url.searchParams.has("sign-in")) {
      url.searchParams.delete("sign-in");
      history.replaceState(null, "", url);
      window.dispatchEvent(new Event(NAVIGATE));
    }
  }, [localSignIn]);

  // Sync on open, on reconnect, on return to the foreground, and every few minutes while visible.
  useEffect(() => {
    if (!ready) return;
    let prepared = false;
    const sync = async () => {
      await syncNow();
      const state = current();
      if (!prepared && state.phase === "idle") {
        prepared = true;
        try {
          setShellReady(await prepareOfflineShell());
        } catch {
          setShellReady(await hasOfflineShell().catch(() => false));
        }
      }
    };
    void init().then(async () => {
      setShellReady(await hasOfflineShell().catch(() => false));
      await sync();
    });
    const onOnline = () => void sync();
    const onOffline = () => void syncNow();
    const onVisible = () => {
      if (document.visibilityState === "visible") void sync();
      else void flushPlaces();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void sync();
    }, SYNC_EVERY_MS);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready]);

  const open = useCallback((bookId: string) => {
    navigate(`/?book=${bookId}`, { firelight: "from-library" });
  }, []);

  const openCollection = useCallback((seriesId: string) => {
    navigate(`/?collection=${seriesId}`, { firelight: "from-library" });
  }, []);

  const openGroup = useCallback((groupId: string) => {
    navigate(`/?group=${groupId}`, { previousGroupPage: location.pathname + location.search });
  }, []);

  const backFromGroup = useCallback((parentId: string | null) => {
    const url = parentId ? `/?group=${parentId}` : "/";
    if (history.state?.previousGroupPage === url) history.back();
    else {
      history.replaceState(null, "", url);
      window.dispatchEvent(new Event(NAVIGATE));
    }
  }, []);

  const back = useCallback(() => {
    // Opened from the library: step back so the browser history stays tidy.
    if (history.state?.firelight === "from-library") {
      history.back();
      return;
    }
    history.replaceState(null, "", "/");
    window.dispatchEvent(new Event(NAVIGATE));
  }, []);

  const setAppTheme = useCallback((next: "light" | "dark") => {
    document.documentElement.dataset.theme = next;
    document.documentElement.dataset.themePreference = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Theme still applies for this visit.
    }
    setTheme(next);
  }, []);

  const toggleTheme = useCallback(() => setAppTheme(currentTheme() === "dark" ? "light" : "dark"), [setAppTheme]);

  const openDiscover = useCallback((location: DiscoverLocation) => {
    navigate(discoverUrl(location), { firelight: "from-discover" });
  }, []);

  const backDiscover = useCallback((fallback: DiscoverLocation) => {
    if (history.state?.firelight === "from-discover") history.back();
    else {
      history.replaceState(null, "", discoverUrl(fallback));
      window.dispatchEvent(new Event(NAVIGATE));
    }
  }, []);

  const toLibrary = useCallback(() => {
    navigate("/");
  }, []);

  function connectionChanged(features: Pick<Account, "discover" | "findBooks">) {
    const account = updateConnections(features);
    if (account) setBoot((current) => current?.kind === "ready" && current.account.id === account.id ? { ...current, account } : current);
  }

  if (stopReason === "signed-out-elsewhere") return <Gate kind="stopped" localSignIn={localSignIn} />;
  if (boot && boot.kind !== "ready") {
    if (localSignIn && boot.kind === "sign-in") return <LocalSignIn />;
    return (
      <Gate
        kind={boot.kind}
        localSignIn={localSignIn}
        message={boot.kind === "refused" ? boot.message : undefined}
        incomplete={boot.kind === "signed-out" && Boolean(boot.incomplete)}
      />
    );
  }
  if (view.phase === "disabled") return <Gate kind="refused" message="This FireLight account is turned off. Ask the person who runs FireLight." />;
  if (!route || !boot || !view.ready) return <div className="fl-boot" aria-busy="true" />;

  const admin = boot.account.role === "admin";
  const offline = view.phase === "offline" || view.phase === "unreachable" || view.phase === "signed-out" || boot.expired;
  const canDiscover = boot.account.discover ?? (admin && boot.account.bookSuggestions === true);
  return (
    <>
      {route.name === "reader" ? (
        <Reader key={route.bookId} bookId={route.bookId} view={view} theme={theme} onTheme={setAppTheme} onBack={back} onOpen={open} />
      ) : route.name === "hardcover" && admin && !offline ? (
        <HardcoverSettings onLibrary={toLibrary} onDiscover={() => openDiscover({ view: { tab: "home" } })}
          onConnectionChanged={(discover) => connectionChanged({ discover })} />
      ) : route.name === "bookSearch" && admin && !offline ? (
        <BookSearchSettings onLibrary={toLibrary} onConnectionChanged={(findBooks) => connectionChanged({ findBooks })} />
      ) : route.name === "readers" && (admin || localSignIn) && !offline ? (
        <ReaderSettings admin={admin} localSignIn={localSignIn} onLibrary={toLibrary} />
      ) : route.name === "discover" && canDiscover ? (
        <Discover location={route.location} offline={offline} onOpen={openDiscover} onBack={backDiscover} onLibrary={toLibrary}
          onFind={admin && boot.account.findBooks ? (book, opener) => setRelease({ book, opener }) : undefined} />
      ) : (
        <Library
          view={view}
          shellReady={shellReady}
          theme={theme}
          collectionId={route.name === "library" ? route.collectionId : null}
          groupId={route.name === "library" ? route.groupId : null}
          browse={browse}
          onBrowse={setBrowse}
          onToggleTheme={toggleTheme}
          onOpen={open}
          onOpenCollection={openCollection}
          onOpenGroup={openGroup}
          onBackFromGroup={backFromGroup}
          onBack={back}
          onDiscover={canDiscover ? openDiscover : undefined}
          onBookSearchSettings={admin && !offline ? () => navigate("/?settings=book-search") : undefined}
          onHardcoverSettings={admin && !offline ? () => navigate("/?settings=hardcover") : undefined}
          onReaderSettings={(admin || localSignIn) && !offline ? () => navigate("/?settings=readers") : undefined}
        />
      )}
      {release ? <FindBooks initialBook={release.book} discover={false} shared={Boolean(boot.account.canAddShared)} onClose={() => setRelease(null)}
        returnTo={() => release.opener.isConnected ? release.opener : null} /> : null}
    </>
  );
}
