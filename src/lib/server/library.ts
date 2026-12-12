import "server-only";
// One database connection per server process, plus a runner per enabled
// source (src/lib/library/runners.ts). Requests read FireLight's own copy and
// never wait on a source longer than a short, bounded time.

import { readFileSync } from "node:fs";
import { canSee, designateLegacyOwner, type Visible } from "../accounts/users.ts";
import { normalizeAuthor, normalizeTitle } from "../books/identity.ts";
import { SHARED_UPLOADS_ID } from "../books/destination.ts";
import { acceptMissing as acceptMissingFiles, fileNotices, scanBooks } from "../books/scan.ts";
import { childImporter, type Importer } from "../books/child.ts";
import type { ImportRequest } from "../books/contract.ts";
import { deletableBooks, deleteBookFile, DeleteRefused, listDeleted, purgeDeleted, restoreBookFile, type DeletedBook } from "../books/delete-file.ts";
import { openDatabase, type Database } from "../db/database.ts";
import { SourceRunners, waitAtMost, type RunnerSpec, type Trigger } from "../library/runners.ts";
import { registerSource, syncLibrary } from "../library/sync.ts";
import { FixtureSource } from "../sources/fixture-source.ts";
import { refreshAudiobookDownloads } from "./audiobook-downloads.ts";
import { refreshCompletedDownloads } from "./book-downloads.ts";
import {
  databaseFile,
  importerScript,
  localAuthEnabled,
  migrationsDir,
  ownerUser,
  refreshFloorMs,
  sourceSettings,
  syncIntervalMs,
  type BookFilesSetting,
} from "./config.ts";

type State = { db: Database; runners: SourceRunners; books: BookFilesSetting | null };

const globalState = globalThis as typeof globalThis & { __firelight?: State };

export const BOOK_FILES_ID = "bookfiles";
let importer: Importer | undefined;

export function importBook(request: ImportRequest) {
  importer ??= childImporter(importerScript());
  return importer(request);
}

function state(): State {
  if (globalState.__firelight) return globalState.__firelight;
  const db = openDatabase(databaseFile(), migrationsDir());
  if (!localAuthEnabled()) reportOwner(designateLegacyOwner(db, ownerUser()));
  db.prepare(`
    INSERT OR IGNORE INTO sources (id, kind, label, created_at)
    VALUES (?, 'upload', 'Shared library', ?)
  `).run(SHARED_UPLOADS_ID, new Date().toISOString());
  const specs: RunnerSpec[] = [];
  let books: BookFilesSetting | null = null;
  for (const setting of sourceSettings()) {
    if (setting.kind === "fixture") {
      // End-to-end tests advance the sample library by writing "2" to this file.
      const stageFile = process.env.FIRELIGHT_FIXTURE_STAGE_FILE;
      const source = new FixtureSource({
        stage: () => {
          if (!stageFile) return 1;
          try {
            return readFileSync(stageFile, "utf8").trim() === "2" ? 2 : 1;
          } catch {
            return 1;
          }
        },
      });
      registerSource(db, { id: "fixture", kind: "fixture", label: "Sample library" });
      specs.push(storyRunner("fixture", () => syncLibrary(db, "fixture", source)));
    } else {
      // The old mounts may still be present during or after a storage cutover.
      // Never let a folder scan change a catalog whose originals are managed.
      if (db.prepare("SELECT 1 FROM sources WHERE id = ? AND linked_migrated_at IS NOT NULL").get(BOOK_FILES_ID)) continue;
      books = setting;
      registerSource(db, { id: BOOK_FILES_ID, kind: "bookfiles", label: "Book files", config: { dir: setting.dir } });
      const scanMs = setting.scanMinutes * 60_000;
      specs.push({
        id: BOOK_FILES_ID,
        intervalMs: scanMs,
        floorMs: refreshFloorMs(),
        backgroundMs: scanMs,
        soonMs: 60_000,
        run: async () => {
          const report = await scanBooks(db, BOOK_FILES_ID, { dir: setting.dir, settleMs: setting.settleSeconds * 1000, missingDays: setting.missingDays, importer: importBook });
          // Deleted book files past their 30 days go for good.
          // Only after a complete, trusted look at the folder.
          if (setting.writable.length && !report.errors.length && !report.held) {
            await purgeDeleted(db, BOOK_FILES_ID, { dir: setting.dir, writable: setting.writable });
          }
          return report;
        },
      });
    }
  }
  const runners = new SourceRunners(specs);
  globalState.__firelight = { db, runners, books };
  // Background cadence, so new chapters and books arrive with no device open.
  const tick = setInterval(() => {
    void runners.refresh("background");
    void refreshCompletedDownloads();
    void refreshAudiobookDownloads(db);
  }, 60_000);
  tick.unref?.();
  void runners.refresh("background");
  void refreshCompletedDownloads();
  void refreshAudiobookDownloads(db);
  return globalState.__firelight;
}

/** The operator learns what happened to the single-reader data (never any reading data itself). */
function reportOwner(outcome: ReturnType<typeof designateLegacyOwner>): void {
  if (outcome.status === "designated") {
    console.info(`FireLight: FIRELIGHT_OWNER_USER now owns the earlier reading data (${outcome.moved} rows) and is an admin.`);
  } else if (outcome.status === "conflict") {
    console.warn(
      "FireLight: FIRELIGHT_OWNER_USER names a different reader than the one who already received the earlier reading data; nothing was changed. " +
        "Set it back, or leave it empty.",
    );
  } else if (outcome.status === "unset" && outcome.legacyRows > 0) {
    console.warn(
      `FireLight: ${outcome.legacyRows} saved places and bookmarks from before readers existed belong to nobody yet. ` +
        "Set FIRELIGHT_OWNER_USER to the sign-in name of the reader they belong to.",
    );
  }
}

function storyRunner(id: string, run: RunnerSpec["run"]): RunnerSpec {
  return { id, intervalMs: syncIntervalMs(), floorMs: refreshFloorMs(), backgroundMs: syncIntervalMs() * 3, run };
}

export function database(): Database {
  return state().db;
}

/** Match owned editions and visible titles locally, without catalog lookups. */
export function ownedBookKeys(visible: Visible): Set<string> {
  const db = database();
  const owned = new Set<string>();
  const keys = db.prepare(`
    SELECT k.key, s.source_id FROM book_keys k JOIN books b ON b.id = k.book_id JOIN series s ON s.id = b.series_id
    WHERE b.missing_since IS NULL AND b.file_missing_since IS NULL AND b.withdrawn_at IS NULL
  `).all() as { key: string; source_id: string }[];
  for (const { key, source_id: source } of keys) {
    if (canSee(visible, source)) owned.add(key);
  }
  const titles = db.prepare(`
    SELECT b.title, b.author, s.source_id FROM books b JOIN series s ON s.id = b.series_id
    WHERE b.author IS NOT NULL AND b.missing_since IS NULL AND b.file_missing_since IS NULL AND b.withdrawn_at IS NULL
  `).all() as { title: string; author: string; source_id: string }[];
  for (const entry of titles) {
    if (canSee(visible, entry.source_id)) {
      owned.add(`ta:${normalizeTitle(entry.title)}|${normalizeAuthor(entry.author)}`);
    }
  }
  return owned;
}

/** Starts due syncs. With `waitMs`, resolves when they finish or after that long. Never throws. */
export async function refreshLibrary(options: { trigger?: Trigger; waitMs?: number } = {}): Promise<void> {
  const { db, runners } = state();
  const running = runners.refresh(options.trigger ?? "open");
  const refreshed = options.trigger === "refresh" ? Promise.all([running, refreshCompletedDownloads()]) : running;
  if (options.trigger === "refresh") void refreshAudiobookDownloads(db);
  if (options.waitMs !== undefined) await waitAtMost(refreshed, options.waitMs);
}

export type SourceStatus = {
  id: string;
  kind: string;
  label: string;
  lastSyncAt: string | null;
  lastError: string | null;
  held: number;
  /** Book files only: plain-language notes about files that are not in the library. */
  notices: string[];
};

/** Each enabled source's state; with `visible`, only the sources a reader may see. */
export function sourceStatuses(visible: Visible = "all"): SourceStatus[] {
  const current = state();
  const ids = current.runners.ids();
  const rows = current.db.prepare("SELECT id, kind, label, last_sync_at, last_sync_error, state_json FROM sources").all() as Array<{
    id: string;
    kind: string;
    label: string;
    last_sync_at: string | null;
    last_sync_error: string | null;
    state_json: string;
  }>;
  const managed = visible === "all" ? [] : rows.filter((row) => row.kind === "upload").map((row) => row.id);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return [...ids, ...managed].flatMap((id) => {
    const row = byId.get(id);
    if (!row || !canSee(visible, id)) return [];
    let held = 0;
    try {
      held = (JSON.parse(row.state_json) as { held?: { paths?: string[] } }).held?.paths?.length ?? 0;
    } catch {
      held = 0;
    }
    const notices = row.kind === "bookfiles" ? fileNotices(current.db, id) : [];
    return [{ id, kind: row.kind, label: row.label, lastSyncAt: row.last_sync_at, lastError: row.last_sync_error, held, notices }];
  });
}

/** The owner confirmed that books gone from the folder were removed on purpose. */
export function acceptMissing(): number {
  const current = state();
  if (!current.books) return 0;
  return acceptMissingFiles(current.db, BOOK_FILES_ID);
}

/** A delete or put-back waits this long for a running scan, then asks the admin to try again (devices give up after 20 s). */
const BUSY_WAIT_MS = 8_000;
const BUSY_MESSAGE = "FireLight is checking the books folder right now. Try again in a minute.";

/** Book files an admin may delete (every file in a writable folder). Empty when none is writable. */
export function deletableBookIds(): Set<string> {
  const current = state();
  if (!current.books?.writable.length) return new Set();
  return deletableBooks(current.db, BOOK_FILES_ID, current.books.writable);
}

/** Deletes a book file (an admin's request), with no scan running meanwhile. */
export function deleteBook(bookId: string, by: string): Promise<DeletedBook> {
  const current = state();
  const books = current.books;
  if (!books?.writable.length) return Promise.reject(new DeleteRefused("not_writable", "FireLight is not allowed to change the books folder."));
  return current.runners.exclusive(BOOK_FILES_ID, () => deleteBookFile(current.db, BOOK_FILES_ID, bookId, { dir: books.dir, writable: books.writable, by }), {
    waitMs: BUSY_WAIT_MS,
    busy: () => new DeleteRefused("busy", BUSY_MESSAGE),
  });
}

/** Deleted book files that can still be put back. */
export function deletedBooks(): DeletedBook[] {
  const current = state();
  return current.books ? listDeleted(current.db, BOOK_FILES_ID) : [];
}

/** Puts a deleted book file back, with no scan running meanwhile. */
export function restoreBook(deletionId: string): Promise<{ bookId: string }> {
  const current = state();
  const books = current.books;
  if (!books) return Promise.reject(new DeleteRefused("unknown_deletion", "That book can no longer be put back."));
  if (!books.writable.length) {
    return Promise.reject(new DeleteRefused("not_writable", "FireLight is not allowed to change the books folder now, so the book can't be put back yet."));
  }
  return current.runners.exclusive(BOOK_FILES_ID, () => restoreBookFile(current.db, BOOK_FILES_ID, deletionId, { dir: books.dir }), {
    waitMs: BUSY_WAIT_MS,
    busy: () => new DeleteRefused("busy", BUSY_MESSAGE),
  });
}
