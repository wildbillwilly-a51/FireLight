import { readMyReadsCache, writeMyReadsCache, type LocalMyReads } from "./idb.ts";
import { applyGoal, applyMyReads, parseMyReadsOperation, updateMyReads, type MyRead, type MyReadsOperation, type MyReadsResult, type MyReadsSnapshot, type ReadingGoals } from "../my-reads.ts";

type RequestApi = (path: string, init?: RequestInit) => Promise<Response>;
type View = { entries: MyRead[]; goals: ReadingGoals; pending: number; problem: string | null; ready: boolean };
const empty: View = { entries: [], goals: {}, pending: 0, problem: null, ready: false };
let state = empty;
const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;
let inFlight: Promise<void> | null = null;
let again = false;

function needsAudio(operation: MyReadsOperation): boolean {
  return operation.kind === "auto-audio" ||
    ("entryId" in operation && operation.entryId.startsWith("auto_ab_")) ||
    (operation.kind === "reading" && operation.reading.format === "audio");
}

function needsPlanning(operation: MyReadsOperation): boolean {
  return operation.kind === "plan" || operation.kind === "goal" || operation.kind === "start" ||
    (operation.kind === "add" && (operation.bookId !== undefined || operation.catalogId !== undefined));
}

type ServerSnapshot = MyReadsSnapshot & { supportsAudiobooks?: boolean; supportsPlanning?: boolean };

export const currentMyReads = () => state;
export const emptyMyReads = () => empty;
export function subscribeMyReads(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(cache: LocalMyReads, problem: string | null = state.problem): void {
  let entries = cache.confirmed.entries;
  let goals = cache.confirmed.goals ?? {};
  for (const change of cache.pending) {
    if (change.kind === "goal") {
      goals = applyGoal(goals, change);
      continue;
    }
    const result = applyMyReads(entries, change);
    if (result.changed.length) entries = updateMyReads(entries, result.changed);
  }
  state = { entries, goals, pending: cache.pending.length, problem, ready: true };
  for (const listener of listeners) listener();
}

export async function loadMyReads(): Promise<void> {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("firelight-my-reads");
    channel.onmessage = () => { void loadMyReads().catch(() => undefined); };
  }
  publish(await readMyReadsCache());
}

export async function queueMyReads(value: MyReadsOperation, request: RequestApi): Promise<void> {
  const change = parseMyReadsOperation(value);
  if (!change) throw new Error("Check the reading details and try again.");
  let appended = false;
  const cache = await writeMyReadsCache((current) => {
    const entries = current.pending.reduce((all, pending) => {
      const result = applyMyReads(all, pending);
      return result.changed.length ? updateMyReads(all, result.changed) : all;
    }, current.confirmed.entries);
    const result = applyMyReads(entries, change);
    if (result.error) return current;
    if (!result.changed.length && change.kind !== "goal") return current;
    appended = true;
    return { ...current, pending: [...current.pending, change] };
  });
  publish(cache, null);
  if (!appended) {
    const result = applyMyReads(state.entries, change);
    if (result.error) throw new Error(result.error);
    return;
  }
  channel?.postMessage("changed");
  void syncMyReads(request);
}

export async function pendingMyReads(): Promise<number> {
  return (await readMyReadsCache()).pending.length;
}

function isSnapshot(value: unknown): value is MyReadsSnapshot {
  const candidate = value as Partial<MyReadsSnapshot> | null;
  return Boolean(candidate && Number.isSafeInteger(candidate.revision) && Array.isArray(candidate.entries));
}

async function flush(request: RequestApi): Promise<void> {
  if (!navigator.onLine) {
    publish(await readMyReadsCache());
    return;
  }
  let cache = await readMyReadsCache();
  let problem: string | null = null;
  let uploaded = false;
  let capabilities: ServerSnapshot | undefined;
  for (;;) {
    if (!capabilities && cache.pending.some((operation) => needsAudio(operation) || needsPlanning(operation))) {
      const response = await request("/api/my-reads");
      if (!response.ok) return;
      const remote = await response.json() as ServerSnapshot;
      if (!isSnapshot(remote)) return;
      capabilities = remote;
    }
    const held = (operation: MyReadsOperation) => Boolean(capabilities &&
      ((!capabilities.supportsAudiobooks && needsAudio(operation)) || (!capabilities.supportsPlanning && needsPlanning(operation))));
    const heldEntries = new Set(cache.pending.flatMap((operation) => held(operation) && "entryId" in operation ? [operation.entryId] : []));
    const batch = cache.pending.filter((operation) => !held(operation) &&
      (!("entryId" in operation) || !heldEntries.has(operation.entryId))).slice(0, 16);
    const response = await request("/api/my-reads", batch.length ? {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operations: batch }),
    } : undefined);
    if (!response.ok) return; // Older images and expired sign-ins leave the local queue intact.
    const remote: unknown = await response.json();
    if (!isSnapshot(remote)) return;
    const results = (remote as MyReadsSnapshot & { results?: MyReadsResult[] }).results;
    if (batch.length && !Array.isArray(results)) return;
    const sent = new Set(batch.map(({ id }) => id));
    const answered = new Set((results ?? []).filter(({ id }) => sent.has(id)).map(({ id }) => id));
    if (batch.length && !answered.size) return;
    if (answered.size) uploaded = true;
    const authored = new Set(batch.filter(({ kind }) => kind !== "auto" && kind !== "auto-audio").map(({ id }) => id));
    problem ??= results?.find((item) => authored.has(item.id) && item.error)?.error ?? null;
    cache = await writeMyReadsCache((local) => ({
      confirmed: remote.revision >= local.confirmed.revision ? { revision: remote.revision, entries: remote.entries, goals: remote.goals ?? local.confirmed.goals } : local.confirmed,
      pending: local.pending.filter(({ id }) => !answered.has(id)),
    }));
    publish(cache, problem ?? state.problem);
    if (!batch.length || !cache.pending.length) break;
  }
  if (uploaded) channel?.postMessage("changed");
}

/** A failed or older endpoint must never hold up the reader's normal sync. */
export function syncMyReads(request: RequestApi): Promise<void> {
  if (inFlight) {
    again = true;
    return inFlight;
  }
  const work = async () => {
    do {
      again = false;
      await flush(request);
    } while (again);
  };
  const pending = (async () => {
    if (navigator.locks) await navigator.locks.request("firelight-my-reads-sync", work);
    else await work();
  })().catch(() => undefined).finally(() => { inFlight = null; });
  inFlight = pending;
  return pending;
}

export function resetMyReadsProblem(): void {
  state = { ...state, problem: null };
  for (const listener of listeners) listener();
}
