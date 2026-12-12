// Which reader this page is for (docs/multi-user-plan.md, phase A).
//
// One page = one reader. The reader is found once, when the page opens, and
// never changes for the life of the page: its database, its requests (each
// names the reader) and its in-memory state all belong to that reader. When
// the browser's signed-in reader changes (another tab saw it, the server
// answers "someone else is signed in", or the page comes back to the
// foreground and finds a different reader recorded), the page stops all work
// at once and reloads for the new reader.
//
// Sign-out is a recorded operation in three steps. "preparing" (other tabs
// stop, changes upload, the reader may be asked about unsaved ones): a tab
// opening meanwhile loads nothing, and if the signing tab disappears the
// sign-out is abandoned and nothing is removed. "deleting" (the reader
// confirmed): an interrupted deletion finishes on the next load.
// "signed-out" stays until the reader chooses "Sign in", so a sign-in portal
// that still knows the browser does not sign FireLight in again by itself.

import { closeDatabaseForGood, deleteDatabase, openReaderDatabase } from "./idb.ts";
import { purgeAudioFiles } from "./audiobook-files.ts";
import type { ManagedReader } from "../accounts/reader-profile.ts";

export type Account = {
  id: string;
  username: string;
  displayName: string | null;
  role: "admin" | "reader";
  managed?: ManagedReader | null;
  /** Optional for account data saved by older offline versions. */
  findBooks?: boolean;
  audiobookDownloads?: boolean;
  discover?: boolean;
  bookSuggestions?: boolean;
  localSignIn?: boolean;
  canAddShared?: boolean;
  canImportDownloads?: boolean;
  /** This reader owned FireLight before it had readers: the browser's original database is theirs. */
  legacyDeviceData: boolean;
  /** Where "Sign out" goes after clearing this device (the sign-in portal's logout page), if set. */
  signOutUrl: string | null;
};

export type Boot =
  /** `expired`: the sign-in lapsed; this device's copy is read until the reader signs in again. */
  | { kind: "ready"; account: Account; expired: boolean; offline: boolean }
  /** Signed out on this device; nothing loads until the reader chooses to sign in. `incomplete`: some data could not be removed yet. */
  | { kind: "signed-out"; incomplete?: boolean }
  /** Another tab is signing out right now. */
  | { kind: "stopped" }
  /** The sign-in is needed and this device has no reader's data to show. */
  | { kind: "sign-in" }
  | { kind: "refused"; message: string }
  /** No connection and no reader known on this device yet. */
  | { kind: "offline" };

const ACCOUNT_KEY = "firelight.account";
const SIGN_OUT_KEY = "firelight.signOut";
const CHANNEL = "firelight-account";

type SignOutRecord = { state: "preparing" | "deleting" | "signed-out"; id: string; db: string; localSignIn?: boolean };

type Message =
  | { type: "account"; id: string }
  | { type: "signing-out"; id: string }
  | { type: "sign-out-cancelled"; id: string }
  | { type: "stopping"; tab: string }
  | { type: "stopped"; tab: string }
  | { type: "who-signs-out" }
  | { type: "signing-out-here" };

export type StopReason = "reader-changed" | "signed-out-elsewhere" | "signing-out";

const tab = Math.random().toString(36).slice(2);
let frozen: Account | null = null;
let invalid = false;
/** This tab is the one signing out (it keeps working until the last step). */
let signingHere = false;
/** This page showed "signed out in another window" for a sign-out still in progress. */
let waitingOnOtherTab = false;
const controllers = new Set<AbortController>();
const stopListeners = new Set<(reason: StopReason) => void>();
const beforeStop = new Set<() => Promise<void>>();

export function databaseNameFor(account: Pick<Account, "id" | "legacyDeviceData">): string {
  return account.legacyDeviceData ? "firelight" : `firelight-${account.id}`;
}

/** This page's reader (null before the page is ready, or when nobody is signed in). */
export function pageAccount(): Account | null {
  return frozen;
}

/** Update feature availability after a confirmed server-side connection change. */
export function updateConnections(features: Pick<Account, "discover" | "findBooks">): Account | null {
  if (!frozen || invalid) return null;
  frozen = { ...frozen, ...features };
  frozen.bookSuggestions = Boolean(frozen.findBooks && frozen.discover);
  writeStored(frozen);
  return frozen;
}

export function updateManagedPolicy(managed: ManagedReader | null): void {
  if (!frozen || invalid || JSON.stringify(frozen.managed) === JSON.stringify(managed)) return;
  frozen = { ...frozen, managed };
  writeStored(frozen);
}

/** True once this page has stopped for good (the reader changed or signed out). */
export function stopped(): boolean {
  return invalid;
}

// ---- Stored state -------------------------------------------------------------

function readStored(): Account | null {
  try {
    const value = JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? "null") as Account | null;
    return value && typeof value.id === "string" && value.id.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStored(account: Account | null): void {
  try {
    if (account) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Private mode: this page still works; offline reading after a restart does not.
  }
}

function readSignOut(): SignOutRecord | null {
  try {
    const value = JSON.parse(localStorage.getItem(SIGN_OUT_KEY) ?? "null") as SignOutRecord | null;
    return value && ["preparing", "deleting", "signed-out"].includes(value.state) && typeof value.db === "string" ? value : null;
  } catch {
    return null;
  }
}

function writeSignOut(record: SignOutRecord | null): void {
  try {
    if (record) localStorage.setItem(SIGN_OUT_KEY, JSON.stringify(record));
    else localStorage.removeItem(SIGN_OUT_KEY);
  } catch {
    // Nothing to keep.
  }
}

/** The reader chose "Sign in": the next page load signs in normally. */
export function clearSignedOut(): void {
  if (readSignOut()?.state === "signed-out") writeSignOut(null);
}

// ---- Tabs -------------------------------------------------------------------------

let channel: BroadcastChannel | null = null;
const messageListeners = new Set<(message: Message) => void>();

function openChannel(): BroadcastChannel | null {
  if (channel) return channel;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<Message>) => {
      if (!event.data || typeof event.data !== "object") return;
      for (const listener of messageListeners) listener(event.data);
    };
  } catch {
    channel = null;
  }
  return channel;
}

function post(message: Message): void {
  try {
    openChannel()?.postMessage(message);
  } catch {
    // Older browsers: the storage event and the foreground check still catch it.
  }
}

/** A signal that is aborted if the page stops; pass it to every fetch. */
export function pageSignal(timeoutMs: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  if (invalid) controller.abort();
  controllers.add(controller);
  const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), timeoutMs);
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      controllers.delete(controller);
    },
  };
}

export function onStop(listener: (reason: StopReason) => void): () => void {
  stopListeners.add(listener);
  return () => stopListeners.delete(listener);
}

/** Work to finish before this page stops for another tab's sign-out (the reader's last place). */
export function onBeforeStop(work: () => Promise<void>): () => void {
  beforeStop.add(work);
  return () => beforeStop.delete(work);
}

/**
 * Stops everything on this page at once: requests are aborted, the database
 * is closed and refuses further reads and writes, and late answers are
 * dropped by their callers (they check stopped()).
 */
export function stopPage(reason: StopReason): void {
  if (invalid) return;
  invalid = true;
  for (const controller of controllers) controller.abort();
  controllers.clear();
  closeDatabaseForGood();
  for (const listener of stopListeners) listener(reason);
}

/** Another reader is signed in now: stop, then reload for them. */
export function readerChanged(): void {
  stopPage("reader-changed");
  location.reload();
}

/** Another tab is signing this reader out: save what is pending, stop, and say so. */
async function stopForSignOut(): Promise<void> {
  if (invalid) return;
  post({ type: "stopping", tab });
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1000));
  await Promise.race([Promise.allSettled([...beforeStop].map((work) => work())), timeout]);
  stopPage("signed-out-elsewhere");
  post({ type: "stopped", tab });
}

/** Checks the browser's recorded reader and sign-out against this page's (foreground, storage changes). */
export function checkReader(): void {
  if (!frozen || invalid) return;
  const signOut = readSignOut();
  if (signOut && !signingHere) {
    void stopForSignOut();
    return;
  }
  const stored = readStored();
  if (stored && stored.id !== frozen.id) readerChanged();
}

messageListeners.add((message) => {
  if (message.type === "who-signs-out" && signingHere) post({ type: "signing-out-here" });
  // A cancelled sign-out: tabs that stopped for it, or waited on it, reload and carry on.
  if (message.type === "sign-out-cancelled" && (waitingOnOtherTab || (invalid && frozen?.id === message.id))) location.reload();
  if (!frozen || invalid) return;
  if (message.type === "account" && message.id !== frozen.id) readerChanged();
  else if (message.type === "signing-out" && message.id === frozen.id && !signingHere) void stopForSignOut();
});

let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  openChannel();
  window.addEventListener("storage", (event) => {
    if (event.key === ACCOUNT_KEY || event.key === SIGN_OUT_KEY) checkReader();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkReader();
  });
  window.addEventListener("pageshow", () => checkReader());
}

function freeze(account: Account): void {
  frozen = account;
  openReaderDatabase(databaseNameFor(account));
  listen();
}

// ---- Finding the reader -----------------------------------------------------------

async function fetchAccount(): Promise<Response | "unreachable"> {
  const { signal, done } = pageSignal(8000);
  try {
    return await fetch("/api/account", { credentials: "same-origin", redirect: "manual", cache: "no-store", signal });
  } catch {
    return "unreachable";
  } finally {
    done();
  }
}

/** Whether another open tab is in the middle of signing out (it answers within a moment). */
async function anotherTabSigningOut(): Promise<boolean> {
  if (!openChannel()) return false;
  return new Promise<boolean>((resolve) => {
    const listener = (message: Message) => {
      if (message.type !== "signing-out-here") return;
      messageListeners.delete(listener);
      resolve(true);
    };
    messageListeners.add(listener);
    post({ type: "who-signs-out" });
    setTimeout(() => {
      messageListeners.delete(listener);
      resolve(false);
    }, 400);
  });
}

const sameRecord = (a: SignOutRecord | null, b: SignOutRecord | null) => JSON.stringify(a) === JSON.stringify(b);

async function revokeSignedOutSession(record: SignOutRecord): Promise<void> {
  if (!record.localSignIn) return;
  await fetch("/api/auth/local", {
    method: "DELETE", headers: { "X-FireLight-Account": record.id }, signal: AbortSignal.timeout(2500),
  }).catch(() => undefined);
}

/**
 * A recorded sign-out decides the page before any reader's data opens.
 * Preparing in another open tab: wait for it. Preparing with no tab left:
 * abandoned, nothing is removed, the page loads normally (the reader is
 * asked again if they sign out again). Deleting: the reader confirmed, so
 * the deletion is finished now. Signed out: a database an older app version
 * re-created since is removed again. A deletion another tab blocks is shown
 * as incomplete, never as done.
 */
async function settleSignOut(): Promise<Boot | null> {
  const signOut = readSignOut();
  if (!signOut) return null;
  if (signOut.state === "preparing" || signOut.state === "deleting") {
    if (await anotherTabSigningOut()) {
      waitingOnOtherTab = true;
      listen();
      return { kind: "stopped" };
    }
    // The record may have changed while asking (cancelled, or finished).
    if (!sameRecord(readSignOut(), signOut)) return settleSignOut();
    if (signOut.state === "preparing") {
      writeSignOut(null);
      return null;
    }
    try {
      await purgeAudioFiles(signOut.id);
      await deleteDatabase(signOut.db);
    } catch {
      return { kind: "signed-out", incomplete: true };
    }
    writeStored(null);
    writeSignOut({ ...signOut, state: "signed-out" });
    await revokeSignedOutSession(signOut);
    return { kind: "signed-out" };
  }
  try {
    await purgeAudioFiles(signOut.id);
    await deleteDatabase(signOut.db, 1000);
  } catch {
    return { kind: "signed-out", incomplete: true };
  }
  await revokeSignedOutSession(signOut);
  return { kind: "signed-out" };
}

/** Full navigation so the sign-in can bypass the cached offline shell. */
export function signInHref(bookId?: string): string {
  return bookId ? `/?book=${encodeURIComponent(bookId)}&sign-in=1` : "/?sign-in=1";
}

/** An explicit local sign-in must never reopen the last reader's session. */
export async function localSignInGate(): Promise<Boot> {
  const settled = await settleSignOut();
  if (settled?.kind === "stopped" || (settled?.kind === "signed-out" && settled.incomplete)) return settled;
  return { kind: "sign-in" };
}

/**
 * Finds this page's reader. Online, the server says who is signed in. When
 * the sign-in has lapsed or the server cannot be reached, the reader last
 * signed in on this device keeps reading what is saved here (a personal
 * device), and nothing syncs until they sign in again.
 */
export async function resolveAccount(): Promise<Boot> {
  const settled = await settleSignOut();
  if (settled) return settled;
  const stored = readStored();
  const response = await fetchAccount();
  // A sign-out may have started in another tab while this one was asking.
  const late = await settleSignOut();
  if (late) return late;
  if (response === "unreachable" || response.status >= 500) {
    if (!stored || stored.managed) return { kind: "offline" };
    freeze(stored);
    return { kind: "ready", account: stored, expired: false, offline: true };
  }
  // The sign-in portal answers a lapsed sign-in with a redirect to its page.
  if (response.type === "opaqueredirect" || response.status === 401) {
    if (!stored || stored.managed) return { kind: "sign-in" };
    freeze(stored);
    return { kind: "ready", account: stored, expired: true, offline: false };
  }
  if (response.status === 403) {
    const body = (await response.json().catch(() => null)) as { code?: string } | null;
    return {
      kind: "refused",
      message: body?.code === "account_disabled" ? "This FireLight account is turned off. Ask the person who runs FireLight." : "This account cannot use FireLight.",
    };
  }
  const account = (await response.json().catch(() => null)) as Account | null;
  if (readSignOut()) return (await settleSignOut()) ?? { kind: "signed-out" };
  if (!response.ok || !account || typeof account.id !== "string") {
    if (!stored || stored.managed) return { kind: "offline" };
    freeze(stored);
    return { kind: "ready", account: stored, expired: false, offline: true };
  }
  if (stored?.id !== account.id || JSON.stringify(stored) !== JSON.stringify(account)) {
    writeStored(account);
    // Other tabs open for another reader stop and reload for this one.
    if (stored?.id !== account.id) post({ type: "account", id: account.id });
  }
  freeze(account);
  return { kind: "ready", account, expired: false, offline: false };
}

// ---- Signing out --------------------------------------------------------------------

/**
 * Sign-out, step 1: records that this reader is signing out (new tabs then
 * load nothing), and asks every other tab for this reader to save what is
 * pending and stop. Resolves once they have stopped (or after 3 s).
 */
export async function startSignOut(account: Account): Promise<void> {
  signingHere = true;
  writeSignOut({ state: "preparing", id: account.id, db: databaseNameFor(account) });
  const stopping = new Set<string>();
  const done = new Set<string>();
  const listener = (message: Message) => {
    if (message.type === "stopping") stopping.add(message.tab);
    if (message.type === "stopped") done.add(message.tab);
  };
  messageListeners.add(listener);
  post({ type: "signing-out", id: account.id });
  // Tabs answer "stopping" at once; then wait for each to finish.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const deadline = Date.now() + 3000;
  while ([...stopping].some((id) => !done.has(id)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  messageListeners.delete(listener);
}

/** The reader chose to stay signed in: other tabs reload and carry on. */
export function cancelSignOut(account: Account): void {
  signingHere = false;
  writeSignOut(null);
  post({ type: "sign-out-cancelled", id: account.id });
}

/**
 * Sign-out, last step: this page stops and the reader's database is deleted.
 * Resolves once it is gone; then the device records "signed out". If another
 * tab blocks the deletion, this rejects, but the deletion still completes
 * when that tab closes, and the next load finishes the sign-out either way.
 */
export async function completeSignOut(account: Account): Promise<void> {
  // From here on the reader has agreed: an interrupted deletion is finished on the next load.
  const record: SignOutRecord = { state: "deleting", id: account.id, db: databaseNameFor(account), localSignIn: account.localSignIn };
  writeSignOut(record);
  stopPage("signing-out");
  const finish = () => {
    writeStored(null);
    writeSignOut({ ...record, state: "signed-out" });
  };
  await purgeAudioFiles(account.id);
  await deleteDatabase(databaseNameFor(account), 4000, finish);
  finish();
  await revokeSignedOutSession(record);
}
