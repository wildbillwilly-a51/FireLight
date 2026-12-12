"use client";

// FireLight is one page ("/"), so the cached shell can open any screen offline.
// The open book lives in the address as "/?book=<id>".

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { clearSignedOut, localSignInGate, onStop, pageAccount, resolveAccount, updateConnections, type Account, type Boot, type StopReason } from "@/lib/client/account.ts";
import { AUDIOBOOK_ID, type Audiobook } from "@/lib/audiobook.ts";
import { loadAudiobooks, syncAudiobooks } from "@/lib/client/audiobook.ts";
import { api, current, flushPlaces, init, manifestAudiobooks, subscribe, syncNow, type Snapshot } from "@/lib/client/library-store.ts";
import { loadMyReads, queueMyReads, syncMyReads } from "@/lib/client/my-reads.ts";
import { myReadsId, today } from "@/lib/my-reads.ts";
import { hasOfflineShell, prepareOfflineShell } from "@/lib/client/offline-shell.ts";
import { watchHomeScreenGap } from "@/lib/home-screen-gap.ts";
import { COLLECTION_ID } from "@/lib/library/collections.ts";
import { THEME_STORAGE_KEY } from "@/lib/theme.ts";
import { discoverFormat, discoverFrom, discoverUrl, type DiscoverLocation } from "@/lib/discover.ts";
import type { BookSuggestion } from "@/lib/book-suggestions.ts";
import { canRequestBooks } from "@/lib/accounts/reader-profile.ts";
import { BookSearchSettings } from "./book-search-settings.tsx";
import { AudiobookPlayer } from "./audiobook-player.tsx";
import { BookRequests } from "./book-requests.tsx";
import { BrowseBar, type BrowseActions, type Destination, type RenderBrowseBar } from "./browse-bar.tsx";
import { Discover, discoverSession } from "./discover.tsx";
import { FindBooks, type SearchBook } from "./find-books.tsx";
import { Gate } from "./gate.tsx";
import { HardcoverSettings } from "./hardcover-settings.tsx";
import { Library, NO_BROWSE, type Browse } from "./library.tsx";
import { LocalSignIn } from "./local-sign-in.tsx";
import { ManagedBookAccess } from "./managed-book-access.tsx";
import { RatingReviewPage } from "./rating-review.tsx";
import { ReaderSettings } from "./reader-settings.tsx";
import { Reader } from "./reader.tsx";
import { MyReads, type ReadsFilter } from "./my-reads.tsx";

type Route = { name: "library"; collectionId: string | null; groupId: string | null } |
  { name: "reader"; bookId: string } | { name: "discover"; location: DiscoverLocation } | { name: "hardcover" } | { name: "bookSearch" } | { name: "readers" } |
  { name: "requests"; title: string } | { name: "ratings" } | { name: "my-reads" } |
  { name: "audiobook"; id: string };

function routeFrom(search: string): Route {
  const params = new URLSearchParams(search);
  if (params.get("settings") === "book-search") return { name: "bookSearch" };
  if (params.get("settings") === "hardcover") return { name: "hardcover" };
  if (params.get("settings") === "readers") return { name: "readers" };
  if (params.get("settings") === "ratings") return { name: "ratings" };
  if (params.has("requests")) return { name: "requests", title: (params.get("title") ?? "").slice(0, 160) };
  const book = params.get("book");
  if (book && /^b_[0-9a-f]{20}$/.test(book)) return { name: "reader", bookId: book };
  const audiobook = params.get("audiobook");
  if (audiobook && AUDIOBOOK_ID.test(audiobook)) return { name: "audiobook", id: audiobook };
  if (params.has("my-reads")) return { name: "my-reads" };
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
  const [listeningInBackground, setListeningInBackground] = useState<string | null>(null);
  const [restartAudio, setRestartAudio] = useState<string | null>(null);
  const syncedThisVisit = view.syncedThisVisit;
  // The library's search and filters, kept here so they are still there after reading a book.
  const [browse, setBrowse] = useState<Browse>(NO_BROWSE);
  const [readsFilter, setReadsFilter] = useState<ReadsFilter>("reading");
  const [catalogSession] = useState(discoverSession);
  const browsing = useRef<HTMLDivElement>(null);
  const scrolls = useRef(new Map<string, number>());
  const lastDiscover = useRef<DiscoverLocation>({ view: { tab: "home" } });
  const lastLibrary = useRef("");
  const [release, setRelease] = useState<{ book?: SearchBook; opener: HTMLButtonElement; review?: boolean; audiobook?: boolean } | null>(null);
  // Which reader this page is for (src/lib/client/account.ts); fixed for the page's life.
  const [boot, setBoot] = useState<Boot | null>(null);
  const [stopReason, setStopReason] = useState<StopReason | null>(null);

  useEffect(() => subscribe(setView), []);
  useEffect(() => onStop(setStopReason), []);
  useLayoutEffect(() => {
    if (search === null || !view.ready) return;
    const currentRoute = routeFrom(search);
    if (currentRoute.name === "discover") {
      lastDiscover.current = currentRoute.location;
      return;
    }
    if (currentRoute.name === "reader" || currentRoute.name === "audiobook") return;
    if (currentRoute.name === "library") lastLibrary.current = search;
    const list = browsing.current?.querySelector<HTMLElement>(".fl-scroll");
    if (list) list.scrollTop = scrolls.current.get(search) ?? 0;
  }, [search, view.ready]);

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
  const bootManaged = ready && Boolean(boot.account.managed);
  const bootExpired = ready && boot.expired;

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
      void syncMyReads(api);
      await syncNow();
      const state = current();
      if (!bootManaged && !state.manifest?.managed && !prepared && state.phase === "idle") {
        prepared = true;
        try {
          setShellReady(await prepareOfflineShell());
        } catch {
          setShellReady(await hasOfflineShell().catch(() => false));
        }
      }
    };
    void init(bootExpired).then(async () => {
      void loadMyReads().catch(() => undefined);
      setShellReady(await hasOfflineShell().catch(() => false));
      await sync();
    });
    const onOnline = () => void sync();
    const onOffline = () => void syncNow();
    const onVisible = () => {
      if (document.visibilityState === "visible") void sync();
      else {
        void flushPlaces();
        void syncMyReads(api);
        void syncAudiobooks(manifestAudiobooks(current().manifest), api, false);
      }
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
  }, [ready, bootManaged, bootExpired]);

  useEffect(() => {
    const account = ready ? pageAccount() : null;
    if (!account || !view.manifest) return;
    const books = manifestAudiobooks(view.manifest);
    let active = true;
    void loadAudiobooks(account.id, books).then(() => {
      if (active) return syncAudiobooks(books, api);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [ready, view.manifest]);

  const open = useCallback((bookId: string) => {
    navigate(`/?book=${bookId}`, { firelight: "from-library" });
  }, []);
  const openAudio = useCallback((id: string, restart = false) => {
    setListeningInBackground((active) => active === id ? active : null);
    setRestartAudio(restart ? id : null);
    navigate(`/?audiobook=${id}`, { firelight: "from-library" });
  }, [setListeningInBackground, setRestartAudio]);
  const confirmAudioRestart = useCallback(() => setRestartAudio(null), []);
  const trackReading = useCallback((bookId: string, resumed: boolean) => queueMyReads({
    kind: "auto", bookId, startedOn: resumed ? null : today(), id: myReadsId(), at: new Date().toISOString(),
  }, api), []);

  const trackListening = useCallback((book: Audiobook, resumed: boolean) => queueMyReads({
    kind: "auto-audio", audiobookId: book.id, bookId: book.bookId, startedOn: resumed ? null : today(),
    id: myReadsId(), at: new Date().toISOString(),
  }, api), []);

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
    if (localSignIn && boot.kind === "sign-in") return <LocalSignIn bookId={route?.name === "reader" ? route.bookId : undefined} />;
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
  const offline = view.phase === "offline" || view.phase === "unreachable" || view.phase === "signed-out";
  const managed = !syncedThisVisit || view.manifest?.managed === undefined ? boot.account.managed : view.manifest.managed;
  if (managed && (offline || boot.offline && !syncedThisVisit)) {
    return <Gate kind={view.phase === "signed-out" ? "sign-in" : "refused"} localSignIn={localSignIn}
      message="Connect to FireLight to open this managed library." />;
  }
  if (managed && !syncedThisVisit) return view.phase === "error"
    ? <Gate kind="refused" message={view.message ?? "The library could not be checked."} />
    : <div className="fl-boot" aria-busy="true" />;
  const canDiscover = !managed && (boot.account.discover ?? (admin && boot.account.bookSuggestions === true));
  const canRequest = canRequestBooks(admin, managed);
  const canOpenRequests = !offline && Boolean(admin || managed?.catalog || canRequest);
  const listedBook = managed && route.name === "reader"
    ? view.manifest?.series.flatMap(({ books }) => books).find((book) => book.id === route.bookId) : undefined;
  const reader = route.name === "reader"
    ? <Reader key={route.bookId} bookId={route.bookId} view={view} theme={theme} onTheme={setAppTheme} onBack={back} onOpen={open} onReading={trackReading} />
    : null;
  const audiobooks = manifestAudiobooks(view.manifest);
  const audiobook = !managed && route.name === "audiobook" ? audiobooks.find((book) => book.id === route.id) : undefined;
  const currentRecording = audiobook ?? audiobooks.find((book) => book.id === listeningInBackground);
  const readableEdition = currentRecording?.bookId;
  const showAudioDock = Boolean(currentRecording && !audiobook && route.name !== "reader" && route.name !== "audiobook");
  const openRatings = () => navigate("/?settings=ratings");
  const findReleases = admin && boot.account.findBooks
    ? (book: SearchBook, opener: HTMLButtonElement) => setRelease({ book, opener }) : undefined;
  const findAudiobooks = admin && !managed && !offline && boot.account.findBooks && boot.account.audiobookDownloads;
  const findAudioReleases = findAudiobooks
    ? (book: BookSuggestion, opener: HTMLButtonElement) => setRelease({
      book: { title: book.title, author: book.author, hardcoverId: book.id }, opener, audiobook: true,
    }) : undefined;
  const active: Destination | null = route.name === "discover" && !canDiscover ? "library"
    : route.name === "library" || route.name === "discover" || route.name === "my-reads" ? route.name : null;
  const switchSection = (section: Destination) => {
    if (section === "library") {
      if (route.name !== "library") navigate("/" + lastLibrary.current);
      else if (search) toLibrary();
    } else if (section === "my-reads") {
      if (route.name !== "my-reads") navigate("/?my-reads");
    } else if (route.name !== "discover") openDiscover(lastDiscover.current);
  };
  const renderBar: RenderBrowseBar = (actions, opener) => (
    <BrowseBar active={active} onNavigate={switchSection} canDiscover={canDiscover}
      phase={view.phase} theme={theme} onTheme={toggleTheme} opener={opener} actions={actions}
      onSync={() => void syncMyReads(api)} />
  );
  const otherMore: BrowseActions = (close) => (
    <>
      {route.name === "discover" ? <button type="button" role="menuitem" onClick={() => {
        close(); openDiscover({ view: { tab: "saved" }, format: discoverFormat(route.location) });
      }}>Saved books</button> : null}
      {(admin || localSignIn) && !offline && route.name !== "readers" ? <button type="button" role="menuitem" onClick={() => {
        close(); navigate("/?settings=readers");
      }}>{admin ? "Reader settings" : "Account settings"}</button> : null}
    </>
  );
  const wrap = (page: ReactNode) => <div className="fl-browse-shell">{page}{renderBar(otherMore)}</div>;
  const rememberScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (search !== null && event.target instanceof HTMLElement && event.target.classList.contains("fl-scroll")) {
      scrolls.current.set(search, event.target.scrollTop);
    }
  };
  return (
    <div className="fl-app-position" data-audio-dock={showAudioDock || undefined} ref={browsing} onScrollCapture={rememberScroll}>
      {route.name === "reader" ? (
        managed ? <ManagedBookAccess key={route.bookId + ":" + (listedBook?.revision ?? (listedBook ? "listed" : "unlisted"))}
          bookId={route.bookId} revision={listedBook?.revision} onBack={back}>{reader}</ManagedBookAccess> : reader
      ) : route.name === "audiobook" ? (
        audiobook ? null : <div className="fl-gate"><p>Audiobook unavailable.</p><button type="button" className="fl-primary" onClick={back}>Back to library</button></div>
      ) : route.name === "hardcover" && admin && !offline ? (
        wrap(<HardcoverSettings onLibrary={toLibrary} onDiscover={() => openDiscover({ view: { tab: "home" } })}
          onConnectionChanged={(discover) => connectionChanged({ discover })} />)
      ) : route.name === "bookSearch" && admin && !offline ? (
        wrap(<BookSearchSettings onLibrary={toLibrary} onConnectionChanged={(findBooks) => connectionChanged({ findBooks })} />)
      ) : route.name === "readers" && (admin || localSignIn) && !offline ? (
        wrap(<ReaderSettings admin={admin} localSignIn={localSignIn} onLibrary={toLibrary} />)
      ) : route.name === "ratings" && admin && !offline ? (
        wrap(<RatingReviewPage onLibrary={toLibrary} onOpen={open} />)
      ) : route.name === "requests" && canOpenRequests ? (
        wrap(<BookRequests key={route.title} admin={admin} initialTitle={route.title} onLibrary={toLibrary}
          onReview={admin ? openRatings : undefined}
          onSearch={findReleases ? (book, opener) => setRelease({ book, opener, review: true }) : undefined}
          onOpen={(bookId) => { void syncNow(); open(bookId); }} />)
      ) : route.name === "discover" && canDiscover ? (
        wrap(<Discover location={route.location} session={catalogSession} offline={offline} onOpen={openDiscover} onBack={backDiscover}
          canRequest={canRequest} onFind={findReleases} onFindAudio={findAudioReleases} audiobooks={audiobooks} onListen={openAudio} />)
      ) : route.name === "my-reads" ? (
        wrap(<MyReads view={view} filter={readsFilter} onFilter={setReadsFilter} onOpen={open} onListen={openAudio}
          onCatalog={canDiscover ? (bookId) => openDiscover({ view: { tab: "home" }, bookId }) : undefined} />)
      ) : (
        <Library
          view={view}
          shellReady={shellReady}
          collectionId={route.name === "library" ? route.collectionId : null}
          groupId={route.name === "library" ? route.groupId : null}
          browse={browse}
          onBrowse={setBrowse}
          renderBar={renderBar}
          onOpen={open}
          onOpenAudio={openAudio}
          onOpenCollection={openCollection}
          onOpenGroup={openGroup}
          onBackFromGroup={backFromGroup}
          onBack={back}
          onDiscover={canDiscover ? openDiscover : undefined}
          onBookSearchSettings={admin && !offline ? () => navigate("/?settings=book-search") : undefined}
          onFindAudiobooks={findAudiobooks ? (opener) => setRelease({ opener, audiobook: true }) : undefined}
          onHardcoverSettings={admin && !offline ? () => navigate("/?settings=hardcover") : undefined}
          onReaderSettings={(admin || localSignIn) && !offline ? () => navigate("/?settings=readers") : undefined}
          onRatings={admin && !offline ? openRatings : undefined}
          onRequests={canOpenRequests ? (title) => navigate(title ? `/?requests=1&title=${encodeURIComponent(title)}` : "/?requests=1") : undefined}
        />
      )}
      {currentRecording ? <AudiobookPlayer key={currentRecording.id + ":" + currentRecording.revision}
        audiobook={currentRecording} account={boot.account.id}
        shellReady={shellReady} offline={offline} signedOut={view.phase === "signed-out"}
        visible={Boolean(audiobook)} docked={showAudioDock} onBack={back} onListening={trackListening}
        restartRequested={restartAudio === currentRecording.id} onRestarted={confirmAudioRestart}
        onPlaying={setListeningInBackground} onStopListening={() => setListeningInBackground(null)}
        onOpenPlayer={() => openAudio(currentRecording.id)}
        onRead={readableEdition && view.manifest?.series.some((series) => series.books.some((book) => book.id === readableEdition))
          ? () => open(readableEdition) : undefined} /> : null}
      {release ? <FindBooks initialBook={release.book} discover={false} shared={Boolean(boot.account.canAddShared)}
        reviewDownload={release.review} audiobook={release.audiobook} onClose={() => setRelease(null)}
        onListen={async (id) => {
          await syncNow();
          if (!manifestAudiobooks(current().manifest).some((recording) => recording.id === id)) return false;
          setRelease(null);
          openAudio(id);
          return true;
        }}
        returnTo={() => release.opener.isConnected ? release.opener
          : document.querySelector<HTMLButtonElement>('.fl-browse-bar button[aria-haspopup="menu"]')} /> : null}
    </div>
  );
}
