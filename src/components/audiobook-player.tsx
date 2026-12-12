"use client";

import { ArrowLeft, Headphones, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { audioMediaUrl, type Audiobook } from "@/lib/audiobook.ts";
import { onBeforeStop, onStop, stopped } from "@/lib/client/account.ts";
import {
  audioState, audiobookSnapshot, canDownloadAudio, checkLocalAudio, downloadAudio, emptyAudiobookSnapshot,
  removeAudioDownload, saveListeningPlace, subscribeAudiobook, syncAudiobook,
} from "@/lib/client/audiobook.ts";
import { api } from "@/lib/client/library-store.ts";
import { readPref, writePref } from "@/lib/client/preferences.ts";

const SPEEDS = ["0.75", "1", "1.25", "1.5", "1.75", "2"] as const;
const SPEED_PREF = "firelight.audiobook.speed";
const SLEEP_MINUTES = [15, 30, 60];

function clock(seconds: number): string {
  const whole = Math.floor(Math.max(0, seconds));
  const tail = String(whole % 60).padStart(2, "0");
  const min = Math.floor(whole / 60);
  if (min < 60) return `${min}:${tail}`;
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}:${tail}`;
}

export function AudiobookPlayer({ audiobook, account, shellReady, offline, signedOut, onBack, onRead, onListening, visible, docked, onPlaying, onStopListening, onOpenPlayer, restartRequested, onRestarted }: {
  audiobook: Audiobook;
  account: string;
  shellReady: boolean;
  offline: boolean;
  signedOut: boolean;
  onBack: () => void;
  onRead?: () => void;
  onListening: (book: Audiobook, resumed: boolean) => Promise<void>;
  visible: boolean;
  docked: boolean;
  onPlaying: (id: string) => void;
  onStopListening: () => void;
  onOpenPlayer: () => void;
  restartRequested: boolean;
  onRestarted: () => void;
}) {
  // The app keys the player by edition. A manifest refresh shouldn't replace
  // the playing element or its event handlers.
  const [book] = useState(audiobook);
  const shelf = useSyncExternalStore(subscribeAudiobook, audiobookSnapshot, emptyAudiobookSnapshot);
  const state = audioState(shelf, book);
  const editionReady = state.edition === `${book.id}:${book.revision}`;
  const player = useRef<HTMLAudioElement>(null);
  const pendingSeek = useRef<number | null>(null);
  const lastSaved = useRef(0);
  const moved = useRef(false);
  const listening = useRef({ last: null as { seconds: number; time: number } | null, played: 0, tracked: false, resumed: false });
  const scrubbing = useRef(false);
  const playingFile = useRef<string | null>(null);
  const [sourceReady, setSourceReady] = useState(false);
  const [positionReady, setPositionReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [rate, setRate] = useState(() => Number(readPref(SPEED_PREF, SPEEDS, "1")));
  const [sleepUntil, setSleepUntil] = useState<number | null>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [transferred, setTransferred] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = transferred !== null;
  const download = editionReady ? state.download : null;
  const sourceUrl = audioMediaUrl(book, account);

  useEffect(() => {
    if (!editionReady) return;
    let cancelled = false;
    // On a new device, wait for the server position before the first play.
    // Otherwise an early play at zero can overwrite the place from another device.
    void syncAudiobook(book, api).then(() => {
      if (!cancelled) setPositionReady(true);
    });
    return () => { cancelled = true; };
  }, [book, editionReady]);

  const chooseSource = useCallback((element: HTMLAudioElement, url: string, seconds: number) => {
    if (playingFile.current === url) return;
    playingFile.current = url;
    pendingSeek.current = seconds;
    lastSaved.current = seconds;
    element.src = url;
    setTime(seconds);
    setSourceReady(true);
  }, []);

  useEffect(() => {
    if (!editionReady) return;
    let cancelled = false;
    async function choose() {
      let file = download ? await checkLocalAudio(account, download) : null;
      if (cancelled || stopped()) return;
      setLocalUrl(file);
      const element = player.current;
      if (!element || !element.paused) return;
      file ??= sourceUrl;
      const place = audioState(audiobookSnapshot(), book).place;
      const seconds = moved.current ? pendingSeek.current ?? element.currentTime : place?.seconds ?? 0;
      chooseSource(element, file, seconds);
    }
    void choose();
    return () => { cancelled = true; };
  }, [account, book, chooseSource, download, editionReady, sourceUrl]);

  useEffect(() => {
    const element = player.current;
    if (!editionReady || !state.place || !element?.paused || moved.current || !playingFile.current) return;
    const next = state.place.seconds;
    if (lastSaved.current === next) return;
    lastSaved.current = next;
    if (element.readyState) element.currentTime = Math.min(next, element.duration);
    else pendingSeek.current = next;
  }, [editionReady, state.place]);

  const save = useCallback((element: HTMLAudioElement) => {
    if (!moved.current || pendingSeek.current !== null || element.seeking || stopped()) return;
    const value = element.currentTime;
    if (!Number.isFinite(value) || Math.abs(value - lastSaved.current) < 0.1) return;
    lastSaved.current = value;
    return saveListeningPlace(book, value, api).catch(() => {});
  }, [book]);

  const seek = useCallback((value: number) => {
    const element = player.current;
    if (!element || !Number.isFinite(value)) return;
    const target = Math.max(0, Math.min(book.duration, value));
    listening.current.last = null;
    moved.current = true;
    if (element.readyState) element.currentTime = Math.min(target, element.duration);
    else pendingSeek.current = target;
    setTime(target);
  }, [book.duration]);

  useEffect(() => {
    if (!restartRequested || !positionReady || !sourceReady) return;
    player.current?.pause();
    seek(0);
    lastSaved.current = 0;
    void saveListeningPlace(book, 0, api).catch(() => undefined);
    onRestarted();
  }, [book, onRestarted, positionReady, restartRequested, seek, sourceReady]);

  const play = useCallback(() => {
    const element = player.current;
    if (!element || stopped()) return;
    setNotice(null);
    void element.play().catch((error: DOMException) => {
      if (error.name !== "AbortError") setNotice("Playback couldn’t start. Try again or check your connection.");
    });
  }, []);

  useEffect(() => {
    const element = player.current;
    if (!element) return;
    const remember = () => save(element);
    const hidden = () => {
      if (document.visibilityState === "hidden") remember();
    };
    const session = navigator.mediaSession;
    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", play], ["pause", () => element.pause()],
      ["seekbackward", () => seek(element.currentTime - 15)],
      ["seekforward", () => seek(element.currentTime + 30)],
      ["seekto", ({ seekTime }) => { if (seekTime !== undefined) seek(seekTime); }],
    ];
    const stop = () => {
      playingFile.current = null;
      element.pause();
      element.removeAttribute("src");
      element.load();
      if (session) session.metadata = null;
      for (const [action] of actions) {
        try { session?.setActionHandler(action, null); } catch { /* Platform action unavailable. */ }
      }
    };
    const unsubscribe = onStop(stop);
    const rememberBeforeStop = onBeforeStop(async () => { await remember(); });
    if (session) {
      session.metadata = new MediaMetadata({
        title: book.title, artist: book.narrator ?? "FireLight",
        artwork: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      });
      for (const [action, handler] of actions) {
        try { session.setActionHandler(action, handler); } catch { /* Platform action unavailable. */ }
      }
    }
    globalThis.addEventListener("pagehide", remember);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      remember();
      unsubscribe();
      rememberBeforeStop();
      stop();
      globalThis.removeEventListener("pagehide", remember);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [book.narrator, book.title, play, save, seek]);

  useEffect(() => {
    if (sleepUntil === null) return;
    const timeout = window.setTimeout(() => {
      player.current?.pause();
      setSleepUntil(null);
      setNotice("Sleep timer ended.");
    }, Math.max(0, sleepUntil - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [sleepUntil]);

  function checkListening(element: HTMLAudioElement) {
    const state = listening.current;
    if (state.tracked || element.paused || element.seeking || pendingSeek.current !== null) return;
    const now = { seconds: element.currentTime, time: performance.now() };
    const last = state.last;
    state.last = now;
    if (!last) return;
    const delta = now.seconds - last.seconds;
    const wall = (now.time - last.time) / 1000;
    if (delta <= 0 || delta > wall * element.playbackRate + 0.25) return;
    state.played += delta / element.playbackRate;
    if (state.played >= 15 || (book.duration < 15 && now.seconds >= book.duration - 0.25)) {
      state.tracked = true;
      void onListening(book, state.resumed).catch(() => { state.tracked = false; });
    }
  }

  function updatePosition(element: HTMLAudioElement) {
    if (!Number.isFinite(element.duration) || element.duration <= 0) return;
    navigator.mediaSession?.setPositionState?.({
      duration: element.duration,
      position: Math.min(element.currentTime, element.duration),
      playbackRate: element.playbackRate,
    });
  }

  function back() {
    if (player.current) save(player.current);
    onBack();
  }

  async function toggleDownload() {
    setNotice(null);
    setTransferred(0);
    try {
      if (download && localUrl) {
        const element = player.current;
        if (element && playingFile.current === localUrl) {
          element.pause();
          chooseSource(element, sourceUrl, pendingSeek.current ?? element.currentTime);
        }
        await removeAudioDownload(book, account);
      } else {
        await downloadAudio(book, account, api, setTransferred);
      }
    } catch (error) {
      setNotice(error instanceof DOMException && error.name === "QuotaExceededError"
        ? "There isn’t enough room on this device."
        : error instanceof Error ? error.message : "The download could not be changed.");
    } finally {
      setTransferred(null);
    }
  }

  const chapter = book.chapters.findLastIndex((entry) => entry.start <= time);
  const allowDownload = shellReady && typeof navigator !== "undefined" && canDownloadAudio();
  const size = book.bytes >= 1_000_000 ? `${Math.round(book.bytes / 1_000_000)} MB`
    : `${Math.max(1, Math.round(book.bytes / 1_000))} KB`;
  const summary = localUrl ? "Available offline" : `${size} download`;
  const downloadProgress = transferred === null ? null : Math.min(100, Math.floor(transferred / book.bytes * 10) * 10);
  return (
    <>
    <div className="fl-reader fl-audio-reader" hidden={!visible}>
      <header className="fl-reader-top">
        <button type="button" className="fl-icon-button" aria-label="Back" onClick={back}>
          <ArrowLeft size={20} strokeWidth={1.75} aria-hidden />
        </button>
        <div className="fl-reader-top-text"><span className="fl-reader-top-title">{book.title}</span></div>
      </header>
      <main className="fl-reader-scroll">
        <div className="fl-audio-panel">
          <div className="fl-mini-cover fl-audio-cover" aria-hidden><Headphones size={40} strokeWidth={1.5} /></div>
          <h1>{book.title}</h1>
          {book.author ? <p className="fl-muted-small">{book.author}</p> : null}
          {book.narrator ? <p className="fl-muted-small">Narrated by {book.narrator}</p> : null}
          {onRead ? <button className="fl-text-button fl-audio-read" type="button" onClick={onRead}>Read ebook</button> : null}
          <audio ref={player} crossOrigin="anonymous" preload="metadata"
            onLoadedMetadata={({ currentTarget }) => {
              const target = pendingSeek.current;
              pendingSeek.current = null;
              if (target !== null && target > 0) currentTarget.currentTime = Math.min(target, currentTarget.duration);
              currentTarget.defaultPlaybackRate = currentTarget.playbackRate = rate;
              updatePosition(currentTarget);
            }}
            onTimeUpdate={({ currentTarget }) => {
              if (!scrubbing.current) setTime(currentTarget.currentTime);
              if (sleepUntil !== null && Date.now() >= sleepUntil) {
                currentTarget.pause();
                setSleepUntil(null);
                setNotice("Sleep timer ended.");
              }
              checkListening(currentTarget);
              if (!currentTarget.paused && Math.abs(currentTarget.currentTime - lastSaved.current) >= 15) {
                save(currentTarget);
                updatePosition(currentTarget);
              }
            }}
            onSeeking={() => { listening.current.last = null; }}
            onSeeked={({ currentTarget }) => { save(currentTarget); updatePosition(currentTarget); }}
            onPlay={({ currentTarget }) => {
              if (!moved.current && currentTarget.currentTime > 0) listening.current.resumed = true;
              moved.current = true;
              setPlaying(true);
              onPlaying(book.id);
              if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
            }}
            onPause={({ currentTarget }) => {
              listening.current.last = null;
              save(currentTarget);
              setPlaying(false);
              if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
            }}
            onEnded={({ currentTarget }) => { save(currentTarget); setPlaying(false); }}
            onError={({ currentTarget }) => {
              if (!playingFile.current || stopped()) return;
              if (localUrl && playingFile.current !== localUrl) {
                chooseSource(currentTarget, localUrl, pendingSeek.current ?? time);
              } else if (localUrl && !offline && !signedOut) {
                setLocalUrl(null);
                chooseSource(currentTarget, sourceUrl, pendingSeek.current ?? time);
              } else setNotice(offline ? "Connect to play or download this audiobook." : "The recording couldn’t be loaded.");
            }}
          />
          <section className="fl-audio-controls" aria-label="Playback">
            <label className="fl-audio-field">
              Chapter
              <select disabled={!positionReady} value={Math.max(0, chapter)} onChange={(event) => seek(book.chapters[Number(event.target.value)].start)}>
                {book.chapters.map((entry, index) => <option key={entry.start} value={index}>{entry.title}</option>)}
              </select>
            </label>
            <input type="range" min={0} max={book.duration} step={1} value={Math.floor(time)} aria-label="Listening position"
              disabled={!positionReady}
              aria-valuetext={clock(time)}
              onPointerDown={() => { scrubbing.current = true; }}
              onPointerUp={(event) => { scrubbing.current = false; seek(Number(event.currentTarget.value)); }}
              onPointerCancel={() => {
                scrubbing.current = false;
                if (player.current) setTime(player.current.currentTime);
              }}
              onChange={(event) => {
                const value = Number(event.currentTarget.value);
                if (scrubbing.current) setTime(value);
                else seek(value);
              }}
            />
            <div className="fl-audio-times"><span>{clock(time)} elapsed</span><span>{clock(book.duration - time)} left</span></div>
            <div className="fl-audio-transport">
              <button type="button" className="fl-icon-button" aria-label="Previous chapter"
                disabled={!positionReady || chapter <= 0} onClick={() => seek(book.chapters[chapter - 1].start)}>
                <SkipBack size={20} aria-hidden />
              </button>
              <button type="button" className="fl-text-button fl-audio-jump" aria-label="Back 15 seconds"
                disabled={!positionReady}
                onClick={() => seek(time - 15)}>−15s</button>
              <button type="button" className="fl-primary" disabled={!positionReady || !sourceReady || ((offline || signedOut) && !localUrl)}
                onClick={() => playing ? player.current?.pause() : play()}>
                {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
                {playing ? "Pause" : "Play"}
              </button>
              <button type="button" className="fl-text-button fl-audio-jump" aria-label="Forward 30 seconds"
                disabled={!positionReady}
                onClick={() => seek(time + 30)}>+30s</button>
              <button type="button" className="fl-icon-button" aria-label="Next chapter"
                disabled={!positionReady || chapter >= book.chapters.length - 1}
                onClick={() => seek(book.chapters[chapter + 1].start)}>
                <SkipForward size={20} aria-hidden />
              </button>
            </div>
            <label className="fl-audio-field">
              Speed
              <select value={rate} onChange={(event) => {
                const speed = Number(event.target.value);
                setRate(speed);
                writePref(SPEED_PREF, String(speed));
                if (player.current) {
                  player.current.defaultPlaybackRate = player.current.playbackRate = speed;
                  updatePosition(player.current);
                }
              }}>
                {SPEEDS.map((speed) => <option key={speed} value={speed}>{speed}×</option>)}
              </select>
            </label>
            <label className="fl-audio-field">
              Sleep timer
              <select value={sleepUntil ?? ""} onChange={(event) => {
                const minutes = Number(event.target.value);
                setSleepUntil(minutes ? Date.now() + minutes * 60_000 : null);
                setNotice(null);
              }}>
                <option value="">Off</option>
                {sleepUntil !== null ? <option value={sleepUntil}>Ends at {new Date(sleepUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</option> : null}
                {SLEEP_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
              </select>
            </label>
          </section>
          <div className="fl-audio-download">
            <button className="fl-text-button" type="button" disabled={busy || (!localUrl && (!allowDownload || offline || signedOut))}
              onClick={() => void toggleDownload()}>
              {localUrl ? "Remove download" : "Download"}
            </button>
            <p className="fl-muted-small" role="status">{downloadProgress === null ? summary : `Downloading ${downloadProgress}%`}</p>
          </div>
          {(offline || signedOut) && !localUrl ? <p className="fl-muted-small">Connect to listen to this audiobook.</p> : null}
          {signedOut ? <a className="fl-text-button" href={`/?audiobook=${book.id}&sign-in=1`}>Sign in again</a> : null}
          {notice ? <p className="fl-muted-small" role="status">{notice}</p> : null}
        </div>
      </main>
    </div>
    {docked ? (
      <aside className="fl-audio-dock" aria-label="Audiobook player">
        <button type="button" className="fl-icon-button" aria-label={playing ? "Pause audiobook" : "Play audiobook"}
          onClick={() => playing ? player.current?.pause() : play()}>
          {playing ? <Pause size={20} aria-hidden /> : <Play size={20} aria-hidden />}
        </button>
        <button type="button" className="fl-text-button fl-audio-dock-title" onClick={onOpenPlayer}>
          {book.title}
        </button>
        <button type="button" className="fl-icon-button" aria-label="Close audiobook player" onClick={() => {
          if (player.current) {
            save(player.current);
            player.current.pause();
          }
          onStopListening();
        }}><X size={20} aria-hidden /></button>
      </aside>
    ) : null}
    </>
  );
}
