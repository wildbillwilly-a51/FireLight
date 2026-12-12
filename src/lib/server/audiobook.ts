import "server-only";
import { createHash, createHmac } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { canSeeBook } from "../accounts/users.ts";
import { AUDIOBOOK_ID, type Audiobook } from "../audiobook.ts";
import type { Database } from "../db/database.ts";
import type { SignedIn } from "./account.ts";
import { dataDir, sessionSecret } from "./config.ts";

type Recording = { book: Audiobook; path: string; fileRevision: string };
type Catalog = { books?: Audiobook[]; held: string[]; legacy: Audiobook | null | undefined };
type ManagedRecording = {
  id: string; user_id: string; sha256: string; size: number; duration: number;
  chapters_json: string; title: string; author: string | null; narrator: string | null; hardcover_id: number | null;
};
const MANAGED_AUDIOBOOK_ID = /^ab_dl_[0-9a-f]{32}$/;

function shortText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= max ? value.trim() : null;
}

export function audioFileRevision(info: Stats): string {
  return createHash("sha256").update(`${info.size}:${info.mtimeMs}`).digest("hex").slice(0, 20);
}

// Held descriptors may be unreadable, so send account-specific keys instead of private catalog IDs.
function holdKey(signed: SignedIn, id: string): string {
  return createHmac("sha256", sessionSecret()).update("firelight-audiobook-hold\0")
    .update(signed.user.id).update("\0").update(id).digest("hex").slice(0, 32);
}

function descriptorFile(file: string, root?: string): Record<string, unknown> {
  if (root && !lstatSync(file).isFile()) throw new Error("Invalid audiobook descriptor.");
  const path = realpathSync(file);
  if (root && dirname(path) !== root) throw new Error("Invalid audiobook descriptor.");
  const info = statSync(path);
  if (!info.isFile() || info.size > 128 * 1024) throw new Error("Invalid audiobook descriptor.");
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid audiobook descriptor.");
  return value as Record<string, unknown>;
}

/** Undefined means the recording is temporarily unavailable. Null means this account has no grant. */
function recording(db: Database, signed: SignedIn, raw: Record<string, unknown>, folder: string): Recording | null | undefined {
  const { id, owner, title, author, narrator, hardcoverId, bookId, duration, chapters, file } = raw;
  if (typeof owner !== "string" || !owner.trim()) return undefined;
  if (owner.trim().toLowerCase() !== signed.user.username.toLowerCase()) return null;
  if (typeof id !== "string" || !AUDIOBOOK_ID.test(id) ||
      typeof file !== "string" || !/^[^\/\\:\x00-\x1f]{1,180}\.m4b$/i.test(file) ||
      typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 ||
      !Array.isArray(chapters) || chapters.length < 1 || chapters.length > 250) return undefined;
  const name = shortText(title, 180);
  if (!name) return undefined;
  const table: Audiobook["chapters"] = [];
  for (const chapter of chapters) {
    const label = shortText(chapter?.title, 180);
    const start = chapter?.start;
    if (!label || typeof start !== "number" || !Number.isFinite(start) || start >= duration ||
        (table.length ? start <= table.at(-1)!.start : start !== 0)) return undefined;
    table.push({ title: label, start });
  }
  let link: string | null = null;
  if (typeof bookId === "string" && /^b_[0-9a-f]{20}$/.test(bookId)) {
    const linked = db.prepare(`
      SELECT s.source_id FROM books b JOIN series s ON s.id = b.series_id
      WHERE b.id = ? AND b.withdrawn_at IS NULL AND b.missing_since IS NULL AND s.missing_since IS NULL
    `).get(bookId) as { source_id: string } | undefined;
    if (linked && canSeeBook(signed.reader, bookId, linked.source_id)) link = bookId;
  }
  const path = realpathSync(join(folder, file));
  if (dirname(path) !== folder) return undefined;
  const info = statSync(path);
  if (!info.isFile() || info.size < 1) return undefined;
  const fileRevision = audioFileRevision(info);
  return {
    path, fileRevision,
    book: {
      id, revision: fileRevision, holdKey: holdKey(signed, id), title: name, author: shortText(author, 160),
      narrator: shortText(narrator, 120),
      hardcoverId: typeof hardcoverId === "number" && Number.isSafeInteger(hardcoverId) &&
        hardcoverId > 0 && hardcoverId <= 2147483647 ? hardcoverId : null,
      bookId: link, duration, bytes: info.size, chapters: table,
    },
  };
}

function managedRecording(signed: SignedIn, row: ManagedRecording): Recording {
  if (!MANAGED_AUDIOBOOK_ID.test(row.id) || !/^[a-f0-9]{64}$/.test(row.sha256)) throw new Error("Invalid managed audiobook.");
  const root = realpathSync(dataDir());
  const path = join(root, "managed-books", "audiobooks", row.sha256 + ".m4b");
  const info = lstatSync(path);
  if (!info.isFile() || info.size !== row.size || realpathSync(path) !== path) throw new Error("Audiobook file unavailable.");
  const chapters = JSON.parse(row.chapters_json) as Audiobook["chapters"];
  if (!Array.isArray(chapters) || !chapters.length) throw new Error("Audiobook chapters unavailable.");
  return {
    path, fileRevision: audioFileRevision(info),
    book: {
      id: row.id, revision: row.sha256.slice(0, 20), holdKey: holdKey(signed, row.id), title: row.title,
      author: row.author, narrator: row.narrator, hardcoverId: row.hardcover_id, bookId: null,
      duration: row.duration, bytes: row.size, chapters,
    },
  };
}

function legacyDescriptor() {
  const file = process.env.FIRELIGHT_AUDIOBOOK_MANIFEST;
  if (!file || !isAbsolute(file)) return null;
  const manifest = realpathSync(file);
  return { raw: descriptorFile(manifest), folder: dirname(manifest) };
}

function catalogRoot(): string | null {
  const root = process.env.FIRELIGHT_AUDIOBOOK_DIRECTORY;
  return root && isAbsolute(root) ? realpathSync(root) : null;
}

function readCatalogBook(db: Database, signed: SignedIn, root: string, id: string): Recording | null | undefined {
  const raw = descriptorFile(join(root, id + ".json"), root);
  if (raw.id !== id) return undefined;
  return recording(db, signed, raw, root);
}

export function audiobookCatalog(db: Database, signed: SignedIn): Catalog {
  if (signed.reader.managed) return { books: [], held: [], legacy: null };
  const books: Audiobook[] = [];
  const held = new Set<string>();
  const mounted = new Set<string>();
  let legacy: Audiobook | null | undefined;
  let legacyId: string | undefined;
  let complete = true;
  try {
    const catalog = legacyDescriptor();
    if (catalog && typeof catalog.raw.id === "string" && AUDIOBOOK_ID.test(catalog.raw.id)) legacyId = catalog.raw.id;
    legacy = catalog ? recording(db, signed, catalog.raw, catalog.folder)?.book : null;
    if (catalog && legacy === undefined) {
      // A valid grant for a different account must be an explicit denial to old clients.
      if (typeof catalog.raw.owner === "string" && catalog.raw.owner.trim() &&
          catalog.raw.owner.trim().toLowerCase() !== signed.user.username.toLowerCase()) legacy = null;
      else if (!legacyId) complete = false;
      else held.add(legacyId);
    }
  } catch {
    if (legacyId) held.add(legacyId);
    else complete = false;
  }
  try {
    const root = catalogRoot();
    if (root) {
      for (const file of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const id = file.name.endsWith(".json") ? file.name.slice(0, -5) : "";
        if (!AUDIOBOOK_ID.test(id)) continue;
        mounted.add(id);
        if (id === legacyId) {
          // A misplaced duplicate prevents streaming until corrected. It must not erase the owner's download.
          if (legacy !== null) {
            held.add(id);
            legacy = undefined;
          }
          continue;
        }
        try {
          const entry = file.isFile() ? readCatalogBook(db, signed, root, id) : undefined;
          if (entry === undefined) held.add(id);
          else if (entry) books.push(entry.book);
        } catch {
          held.add(id);
        }
      }
    }
  } catch {
    complete = false;
  }
  try {
    const owned = db.prepare("SELECT * FROM managed_audiobooks WHERE user_id = ? ORDER BY rowid DESC")
      .all(signed.reader.id) as ManagedRecording[];
    const collision = db.prepare("SELECT 1 FROM managed_audiobooks WHERE id = ?");
    for (const id of mounted) {
      if (MANAGED_AUDIOBOOK_ID.test(id) && collision.get(id)) held.add(id);
    }
    if (legacyId && MANAGED_AUDIOBOOK_ID.test(legacyId) && collision.get(legacyId)) {
      held.add(legacyId);
      if (legacy) legacy = undefined;
    }
    for (const row of owned) {
      if (held.has(row.id)) continue;
      try { books.push(managedRecording(signed, row).book); }
      catch { held.add(row.id); }
    }
  } catch {
    complete = false;
  }
  if (legacy) books.unshift(legacy);
  return { books: complete ? books.filter(book => !held.has(book.id)) : undefined,
    held: Array.from(held, id => holdKey(signed, id)), legacy };
}

export function audiobookById(db: Database, signed: SignedIn, id: string): Recording | null {
  if (signed.reader.managed || !AUDIOBOOK_ID.test(id)) return null;
  // Each request looks up one named descriptor. Audio seeks do not scan the catalog.
  let legacy: ReturnType<typeof legacyDescriptor> = null;
  try { legacy = legacyDescriptor(); } catch { /* The independent catalog may still be available. */ }
  try {
    const root = catalogRoot();
    const managed = MANAGED_AUDIOBOOK_ID.test(id)
      ? db.prepare("SELECT * FROM managed_audiobooks WHERE id = ?").get(id) as ManagedRecording | undefined : undefined;
    if (managed) {
      if (managed.user_id !== signed.reader.id || legacy?.raw.id === id ||
          (root && lstatSync(join(root, id + ".json"), { throwIfNoEntry: false }))) return null;
      return managedRecording(signed, managed);
    }
    if (root) {
      try {
        const item = readCatalogBook(db, signed, root, id);
        return legacy?.raw.id === id ? null : item ?? null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !legacy || legacy.raw.id !== id) return null;
        // Only fall back when the catalog descriptor is absent, not if its audio is missing.
        if (lstatSync(join(root, id + ".json"), { throwIfNoEntry: false })) return null;
      }
    }
    return legacy?.raw.id === id ? recording(db, signed, legacy.raw, legacy.folder) ?? null : null;
  } catch {
    return null;
  }
}

export function requestedAudiobook(db: Database, signed: SignedIn, request: Request) {
  const wanted = new URL(request.url).searchParams;
  const audio = audiobookById(db, signed, wanted.get("book") ?? "");
  return audio && audio.book.revision === wanted.get("revision") ? audio : null;
}
