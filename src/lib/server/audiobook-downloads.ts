import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AUDIOBOOK_JOB_ID, audiobookJobId, type AudiobookDownload } from "../audiobook-downloads.ts";
import { getUser, readerOf } from "../accounts/users.ts";
import { InvalidAudiobook, probeAudiobook } from "../books/audiobook-media.ts";
import { intakeFolders, intakeOverlaps, readyIntakeAudiobooks, type IntakeBook } from "../books/download-intake.ts";
import { transaction, type Database } from "../db/database.ts";
import { dataDir, sourceSettings } from "./config.ts";

const MIN_COPY_MS = 180_000;
const COPY_BYTES_PER_SECOND = 4 * 1024 ** 2;
const CLAIM_MS = 10 * 60_000;
const RETRY_MS = 60 * 60_000;
const CHECK_AFTER_MS = 48 * 60 * 60_000;
const MAX_RECENT = 30;
const PART_FILE = /^\.[0-9a-f-]{36}\.[0-9a-f-]{36}\.part$/;
let refreshing = false;
let lastHousekeeping = 0;

type Job = {
  id: string;
  user_id: string;
  title: string;
  author: string | null;
  hardcover_id: number | null;
  state: "submitting" | "sent" | "unknown" | "rejected" | "importing" | "held" | "ready";
  detail: string | null;
  retry_after: number | null;
  created_at: number;
  audiobook_id: string | null;
};

export function audiobookDownloadsConfigured(): boolean {
  return Boolean(process.env.FIRELIGHT_AUDIOBOOK_DOWNLOADS_DIR?.trim());
}

export async function audiobookDownloadFolder(): Promise<string | null> {
  const configured = process.env.FIRELIGHT_AUDIOBOOK_DOWNLOADS_DIR?.trim();
  if (!configured || !path.isAbsolute(configured)) return null;
  try {
    const root = await fs.realpath(/*turbopackIgnore: true*/ configured);
    const legacy = process.env.FIRELIGHT_AUDIOBOOK_MANIFEST;
    const protectedDirs = [
      dataDir(), process.env.FIRELIGHT_AUDIOBOOK_DIRECTORY, process.env.FIRELIGHT_BOOK_DOWNLOADS_DIR,
      legacy && path.dirname(legacy), ...sourceSettings().flatMap(source => source.kind === "bookfiles" ? [source.dir] : []),
    ].filter((folder): folder is string => Boolean(folder));
    const protectedPaths = await Promise.all(protectedDirs.map(folder =>
      fs.realpath(/*turbopackIgnore: true*/ folder).catch(() => path.resolve(folder))));
    return !intakeOverlaps(root, protectedPaths) && (await fs.lstat(root)).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

function authorized(db: Database, userId: string): boolean {
  const user = getUser(db, userId);
  return Boolean(user && !user.disabledAt && user.role === "admin" && !readerOf(db, user).managed);
}

export function expireUnfinishedAudiobookDownloads(db: Database, now: number) {
  db.prepare(`
    UPDATE audiobook_downloads
    SET state = 'rejected', retry_after = NULL, detail = 'FireLight timed out waiting for this recording. Search again to retry.'
    WHERE created_at <= ? AND (state IN ('submitting', 'sent', 'unknown') OR
      (state = 'held' AND retry_after IS NOT NULL) OR (state = 'importing' AND retry_after <= ?))
  `).run(now - CHECK_AFTER_MS, now);
}

export function listAudiobookDownloads(db: Database, owner: string): AudiobookDownload[] {
  const jobs = db.prepare(`
    SELECT id, title, hardcover_id, state, detail, created_at, audiobook_id
    FROM audiobook_downloads WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
  `).all(owner, MAX_RECENT) as Job[];
  return jobs.map(job => ({
    id: job.id, title: job.title, hardcoverId: job.hardcover_id, audiobookId: job.audiobook_id,
    status: job.state === "ready" || job.state === "held" || job.state === "importing" ? job.state
      : job.state === "rejected" ? "held" : job.state === "unknown" ? "unknown" : "waiting",
    detail: job.detail ?? (job.state === "rejected" ? "SABnzbd did not accept this release. Search again to retry." : null),
  }));
}

async function audioStorage(): Promise<string> {
  const root = await fs.realpath(/*turbopackIgnore: true*/ dataDir());
  const folder = path.join(root, "managed-books", "audiobooks");
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  if (await fs.realpath(/*turbopackIgnore: true*/ folder) !== folder) throw new Error("Audiobook storage is unavailable.");
  return folder;
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.isFile() && right.isFile() && left.dev === right.dev && left.ino === right.ino &&
    left.size === right.size && left.mtimeNs === right.mtimeNs;
}

function copyTimeout(size: number): number {
  return Math.max(MIN_COPY_MS, Math.ceil(size / COPY_BYTES_PER_SECOND) * 1000 + 60_000);
}

async function copyRecording(file: IntakeBook, target: string) {
  const expected = await fs.lstat(/*turbopackIgnore: true*/ file.file, { bigint: true });
  if (expected.size !== BigInt(file.size) || expected.mtimeMs !== BigInt(file.mtimeMs) || !expected.isFile() ||
      await fs.realpath(/*turbopackIgnore: true*/ file.file) !== file.file) {
    throw new Error("Download is still changing.");
  }
  const original = await fs.open(/*turbopackIgnore: true*/ file.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameFile(expected, await original.stat({ bigint: true })) || await fs.realpath(/*turbopackIgnore: true*/ file.file) !== file.file) {
      throw new Error("Download is still changing.");
    }
    const checksum = createHash("sha256");
    let size = 0;
    const hash = new Transform({ transform(chunk: Buffer, _, done) {
      size += chunk.length;
      checksum.update(chunk);
      done(null, chunk);
    } });
    await pipeline(original.createReadStream({ autoClose: false, end: file.size - 1 }), hash,
      createWriteStream(/*turbopackIgnore: true*/ target, { flags: "wx", mode: 0o600 }),
      { signal: AbortSignal.timeout(copyTimeout(file.size)) });
    if (size !== file.size || !sameFile(expected, await original.stat({ bigint: true }))) throw new Error("Download is still changing.");
    const copied = await fs.open(target, "r+");
    try { await copied.sync(); } finally { await copied.close(); }
    return checksum.digest("hex");
  } finally {
    await original.close();
  }
}

async function publishRecording(folder: string, staged: string, sha256: string, size: number) {
  const original = path.join(folder, sha256 + ".m4b");
  try {
    await fs.link(staged, original);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = await fs.lstat(original);
    if (!stat.isFile() || stat.size !== size || await fs.realpath(/*turbopackIgnore: true*/ original) !== original) throw error;
    const hash = createHash("sha256");
    for await (const data of createReadStream(/*turbopackIgnore: true*/ original, { signal: AbortSignal.timeout(copyTimeout(size)) })) {
      hash.update(data);
    }
    if (hash.digest("hex") !== sha256) throw error;
  }
  if (process.platform !== "win32") {
    const directory = await fs.open(folder, "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }
}

async function importRecording(db: Database, job: Job, file: IntakeBook, lease: number) {
  const folder = await audioStorage();
  const disk = await fs.statfs(folder);
  if (disk.bavail * disk.bsize < file.size + 64 * 1024 ** 2) throw new Error("Not enough room for this recording.");
  const staged = path.join(folder, "." + job.id + "." + randomUUID() + ".part");
  try {
    const sha256 = await copyRecording(file, staged);
    const metadata = await probeAudiobook(staged);
    const remainsClaimed = () => Boolean(db.prepare(`
      SELECT 1 FROM audiobook_downloads WHERE id = ? AND state = 'importing' AND retry_after = ?
    `).get(job.id, lease));
    if (!remainsClaimed()) return;
    if (!authorized(db, job.user_id)) throw new InvalidAudiobook("Access to this audiobook download has changed.");
    await publishRecording(folder, staged, sha256, file.size);
    transaction(db, () => {
      if (!remainsClaimed()) return;
      if (!authorized(db, job.user_id)) throw new InvalidAudiobook("Access to this audiobook download has changed.");
      const id = "ab_dl_" + job.id.replaceAll("-", "");
      db.prepare(`
        INSERT INTO managed_audiobooks (id, user_id, sha256, size, duration, chapters_json, title, author, narrator, hardcover_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, sha256) DO UPDATE SET hardcover_id = COALESCE(managed_audiobooks.hardcover_id, excluded.hardcover_id)
      `).run(id, job.user_id, sha256, file.size, metadata.duration, JSON.stringify(metadata.chapters),
        job.hardcover_id ? job.title : metadata.title ?? job.title, job.author ?? metadata.author, metadata.narrator, job.hardcover_id);
      const linked = db.prepare("SELECT id FROM managed_audiobooks WHERE user_id = ? AND sha256 = ?").get(job.user_id, sha256)!;
      db.prepare("UPDATE audiobook_downloads SET state = 'ready', audiobook_id = ?, detail = NULL, retry_after = NULL WHERE id = ?")
        .run(String(linked.id), job.id);
    });
  } finally {
    await fs.unlink(staged).catch(() => undefined);
  }
}

async function retireInterruptedCopies() {
  const folder = await audioStorage();
  for await (const entry of await fs.opendir(folder)) {
    if (!entry.isFile() || !PART_FILE.test(entry.name)) continue;
    const staged = path.join(folder, entry.name);
    const stat = await fs.lstat(staged).catch(() => null);
    if (stat?.isFile() && Date.now() - stat.mtimeMs > CHECK_AFTER_MS) await fs.unlink(staged).catch(() => undefined);
  }
}

export async function refreshAudiobookDownloads(db: Database) {
  if (refreshing || !audiobookDownloadsConfigured()) return;
  refreshing = true;
  try {
    const root = await audiobookDownloadFolder();
    if (!root) return;
    expireUnfinishedAudiobookDownloads(db, Date.now());
    if (Date.now() - lastHousekeeping >= CLAIM_MS) {
      lastHousekeeping = Date.now();
      await retireInterruptedCopies().catch(() => undefined);
    }
    const pending = db.prepare(`
      SELECT * FROM audiobook_downloads WHERE state IN ('submitting', 'sent', 'unknown') OR
        (state IN ('importing', 'held') AND retry_after <= ?)
      ORDER BY created_at
    `).all(Date.now()) as Job[];
    if (!pending.length) return;
    const wanted = new Set(pending.map(job => job.id));
    const folders = new Map<string, { completed: string[]; failed: boolean }>();
    for await (const name of intakeFolders(root, true)) {
      const match = audiobookJobId(name);
      if (!match || !wanted.has(match.id)) continue;
      const found = folders.get(match.id) ?? { completed: [], failed: false };
      if (match.failed) found.failed = true;
      else found.completed.push(name);
      folders.set(match.id, found);
    }
    // One large copy per pass so ebook and sample library refreshes keep their own cadence.
    for (const job of pending) {
      const folder = folders.get(job.id);
      if (!folder || !AUDIOBOOK_JOB_ID.test(job.id)) continue;
      const files = folder.completed.length === 1
        ? await readyIntakeAudiobooks(root, folder.completed[0]).catch(() => null) : [];
      if (files === null || (!folder.completed.length && !folder.failed)) continue;
      const now = Date.now();
      const lease = now + Math.max(CLAIM_MS, files.length === 1 ? 2 * copyTimeout(files[0].size) + MIN_COPY_MS : 0);
      const claim = db.prepare(`
        UPDATE audiobook_downloads SET state = 'importing', retry_after = ?, detail = NULL
        WHERE id = ? AND (state IN ('submitting', 'sent', 'unknown') OR
          (state IN ('importing', 'held') AND retry_after <= ?))
      `).run(lease, job.id, now);
      if (!claim.changes) continue;
      try {
        if (!authorized(db, job.user_id)) throw new InvalidAudiobook("Access to this audiobook download has changed.");
        if (!folder.completed.length) throw new InvalidAudiobook("SABnzbd marked this download failed. Search again to retry.");
        if (folder.completed.length > 1) throw new InvalidAudiobook("More than one completed folder matched this download.");
        if (files.length !== 1) throw new InvalidAudiobook("Choose a release containing exactly one M4B file up to 4 GB.");
        await importRecording(db, job, files[0], lease);
      } catch (error) {
        const invalid = error instanceof InvalidAudiobook;
        const detail = invalid ? error.message : "The recording could not be imported yet. FireLight will retry.";
        db.prepare(`
          UPDATE audiobook_downloads SET state = 'held', detail = ?, retry_after = ? WHERE id = ? AND state = 'importing' AND retry_after = ?
        `).run(detail, invalid ? null : Date.now() + RETRY_MS, job.id, lease);
      }
      if (files.length === 1) break;
    }
  } catch {
    // Intake failures stay independent of the ebook and sample library sources.
  } finally {
    refreshing = false;
  }
}
