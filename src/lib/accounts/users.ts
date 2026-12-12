// Readers, their sign-in identities and their source grants
// (docs/multi-user-plan.md, phase A). Plain .ts with relative imports only:
// the admin command (./cli.ts) runs this file inside the container as is.

import { randomBytes } from "node:crypto";
import { nowIso, transaction, type Database } from "../db/database.ts";
import { DELIVERY_SOURCE_PREFIX, FAMILY_SOURCE, type ManagedProfile, type ManagedReader } from "./reader-profile.ts";
import { defaultRatingAge, ratedBookIds } from "./content-ratings.ts";

export type Role = "admin" | "reader";

export type User = {
  id: string;
  username: string;
  displayName: string | null;
  role: Role;
  disabledAt: string | null;
};

/** Who the sign-in in front of FireLight says this is. */
export type Identity = {
  /** The provider instance: "proxy" (trusted headers) or "dev" today. */
  provider: string;
  /** Stable within the provider: the proxy's user name (lower case). */
  subject: string;
  username: string;
  email?: string | null;
  name?: string | null;
};

/** Which sources a reader may see. "all" is reserved for internal jobs. */
export type Visible = "all" | ReadonlySet<string>;

/** A signed-in reader as the data layer needs them. */
export type Reader = { id: string; sources: Visible; managed?: ManagedReader; ratedBooks?: ReadonlySet<string>; admin?: boolean };

/** The setting naming the reader who receives the single-reader data. */
export const LEGACY_OWNER_KEY = "legacy_owner_user";

/** The owner id every row had before readers existed. */
export const LEGACY_ROW_OWNER = "owner";

type UserRow = { id: string; username: string; display_name: string | null; role: Role; disabled_at: string | null };

const toUser = (row: UserRow): User => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  role: row.role,
  disabledAt: row.disabled_at,
});

const USER_COLUMNS = "u.id, u.username, u.display_name, u.role, u.disabled_at";

export function newUserId(): string {
  return `u_${randomBytes(10).toString("hex")}`;
}

export function getUser(db: Database, id: string): User | null {
  const row = db.prepare(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = ?`).get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function findByUsername(db: Database, username: string): User | null {
  const row = db.prepare(`SELECT ${USER_COLUMNS} FROM users u WHERE u.username = ?`).get(username) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function findByIdentity(db: Database, provider: string, subject: string): User | null {
  const row = db
    .prepare(`SELECT ${USER_COLUMNS} FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ?`)
    .get(provider, subject) as UserRow | undefined;
  return row ? toUser(row) : null;
}

/** A user name not yet taken: the wanted one, or it with "-2", "-3" and so on. */
function freeUsername(db: Database, wanted: string): string {
  const base = wanted.trim().slice(0, 64) || "reader";
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!db.prepare("SELECT 1 FROM users WHERE username = ?").get(candidate)) return candidate;
  }
}

function createUser(db: Database, identity: Identity, role: Role, now: string): User {
  const id = newUserId();
  const username = freeUsername(db, identity.username || identity.subject);
  db.prepare(
    "INSERT INTO users (id, username, display_name, role, created_at, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, username, identity.name?.trim() || null, role, now, now, now);
  db.prepare("INSERT INTO identities (provider, subject, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)").run(
    identity.provider,
    identity.subject,
    id,
    now,
    now,
  );
  return { id, username, displayName: identity.name?.trim() || null, role, disabledAt: null };
}

/** Called inside the same transaction that installs the reader's password. */
export function createLocalUser(db: Database, username: string, role: Role): User {
  return createUser(db, { provider: "local", subject: username, username }, role, nowIso());
}

/**
 * The reader for a sign-in. A first sign-in creates a reader with no grants
 * (they see nothing until an admin grants a source); it is never made an
 * admin automatically. A disabled reader is returned as is: callers refuse it.
 */
export function resolveIdentity(db: Database, identity: Identity, now = new Date()): User {
  const found = findByIdentity(db, identity.provider, identity.subject);
  if (found) {
    // Seen-at is for the admin's user list; an hour's precision saves a write per request.
    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)").run(
      now.toISOString(),
      found.id,
      hourAgo,
    );
    return found;
  }
  // The development sign-in (never in production) is an admin, so it sees the sample library.
  const role: Role = identity.provider === "dev" ? "admin" : "reader";
  return transaction(db, () => findByIdentity(db, identity.provider, identity.subject) ?? createUser(db, identity, role, now.toISOString()));
}

/** A reader for a proxy user name, created if needed (for the admin command and the owner setting). */
export function ensureProxyUser(db: Database, username: string, now = new Date()): User {
  const subject = username.trim().toLowerCase();
  if (!subject) throw new Error("A user name is needed.");
  return (
    findByIdentity(db, "proxy", subject) ??
    transaction(db, () => findByIdentity(db, "proxy", subject) ?? createUser(db, { provider: "proxy", subject, username: username.trim() }, "reader", now.toISOString()))
  );
}

export function managedReader(db: Database, userId: string): ManagedReader | undefined {
  const row = db.prepare("SELECT profile, library_enabled, catalog_enabled, requests_enabled FROM managed_readers WHERE user_id = ?")
    .get(userId) as { profile: ManagedProfile; library_enabled: number; catalog_enabled: number; requests_enabled: number } | undefined;
  if (row) return { profile: row.profile, library: Boolean(row.library_enabled), catalog: Boolean(row.catalog_enabled), requests: Boolean(row.requests_enabled) };
}

export function ensureFamilySource(db: Database): void {
  db.prepare("INSERT OR IGNORE INTO sources (id, kind, label, created_at) VALUES (?, 'upload', 'Family shelf', ?)")
    .run(FAMILY_SOURCE, nowIso());
}

export function saveManagedReader(db: Database, userId: string, policy: ManagedReader): void {
  ensureFamilySource(db);
  db.prepare(`INSERT INTO managed_readers (user_id, profile, library_enabled, catalog_enabled, requests_enabled, max_age)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET
    max_age = CASE WHEN managed_readers.profile = excluded.profile THEN managed_readers.max_age ELSE excluded.max_age END,
    profile = excluded.profile, library_enabled = excluded.library_enabled, catalog_enabled = excluded.catalog_enabled,
    requests_enabled = excluded.requests_enabled`)
    .run(userId, policy.profile, Number(policy.library), Number(policy.catalog), Number(policy.requests), defaultRatingAge(policy.profile));
}

function allowedSources(db: Database, user: Pick<User, "id" | "role">, managed: ManagedReader | undefined): Visible {
  if (managed && !managed.library) return new Set();
  const rows = db.prepare(`
    SELECT s.id FROM sources s WHERE (s.owner_user_id = ?
      OR (s.owner_user_id IS NULL AND (? OR s.id IN (SELECT source_id FROM source_grants WHERE user_id = ?))))
      AND (substr(s.id, 1, ?) <> ? OR EXISTS (
        SELECT 1 FROM book_requests r WHERE r.delivery_source_id = s.id AND r.reader_id = ? AND r.status = 'available'
      ))
  `).all(user.id, user.role === "admin" ? 1 : 0, user.id, DELIVERY_SOURCE_PREFIX.length, DELIVERY_SOURCE_PREFIX, user.id) as Array<{ id: string }>;
  return new Set(rows.map(({ id }) => id).filter((id) => !managed || id === FAMILY_SOURCE || id.startsWith(DELIVERY_SOURCE_PREFIX)));
}

export function visibleSources(db: Database, user: Pick<User, "id" | "role">): Visible {
  return allowedSources(db, user, managedReader(db, user.id));
}

export function readerOf(db: Database, user: Pick<User, "id" | "role">): Reader {
  const managed = managedReader(db, user.id);
  return { id: user.id, sources: allowedSources(db, user, managed),
    ...(managed ? { managed, ratedBooks: ratedBookIds(db, user.id, FAMILY_SOURCE) } : {}),
    ...(user.role === "admin" ? { admin: true } : {}) };
}

export function canSee(visible: Visible, sourceId: string): boolean {
  return visible === "all" || visible.has(sourceId);
}

export function canSeeBook(reader: Reader, bookId: string, sourceId: string): boolean {
  return canSee(reader.sources, sourceId) && (!reader.managed || reader.ratedBooks?.has(bookId) === true);
}

// ---- The single-reader data -------------------------------------------------

export function getState(db: Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM app_state WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function setState(db: Database, key: string, value: string): void {
  db.prepare(
    "INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(key, value, nowIso());
}

/** The reader who received the single-reader data, if one was named. */
export function legacyOwnerId(db: Database): string | null {
  return getState(db, LEGACY_OWNER_KEY);
}

export type OwnerOutcome =
  | { status: "designated"; userId: string; moved: number }
  | { status: "kept"; userId: string; moved: number }
  | { status: "conflict"; userId: string; configured: string }
  | { status: "unset"; legacyRows: number };

function legacyRowCount(db: Database): number {
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_id = ?`).get(LEGACY_ROW_OWNER) as { n: number }).n;
  return count("positions") + count("bookmarks") + count("receipts");
}

/**
 * Moves 'owner' rows to the reader. Both can hold a row for the same key
 * after a rollback to an older version and back: a place (book + device)
 * keeps the newer of the two; a receipt (operation id) keeps the reader's,
 * since either one records that the operation was applied. Bookmarks have
 * their own ids and never collide.
 */
function moveLegacyRows(db: Database, userId: string): number {
  db.prepare(
    `DELETE FROM positions WHERE owner_id = ? AND EXISTS (
       SELECT 1 FROM positions mine WHERE mine.owner_id = ? AND mine.book_id = positions.book_id
         AND mine.device_id = positions.device_id AND mine.updated_at >= positions.updated_at)`,
  ).run(LEGACY_ROW_OWNER, userId);
  db.prepare(
    `DELETE FROM positions WHERE owner_id = ? AND EXISTS (
       SELECT 1 FROM positions old WHERE old.owner_id = ? AND old.book_id = positions.book_id AND old.device_id = positions.device_id)`,
  ).run(userId, LEGACY_ROW_OWNER);
  db.prepare(
    "DELETE FROM receipts WHERE owner_id = ? AND operation_id IN (SELECT operation_id FROM receipts WHERE owner_id = ?)",
  ).run(LEGACY_ROW_OWNER, userId);
  let moved = 0;
  for (const table of ["positions", "bookmarks", "receipts"]) {
    moved += Number(db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id = ?`).run(userId, LEGACY_ROW_OWNER).changes);
  }
  return moved;
}

/**
 * Gives the single-reader data (server rows owned by 'owner', and on each
 * browser the original "firelight" database) to the reader named by
 * FIRELIGHT_OWNER_USER, once. That reader becomes an admin at that moment.
 * The choice is remembered: a later different setting is reported as a
 * conflict and changes nothing, and nobody is re-promoted on later starts.
 * With no setting, the data stays unclaimed and nobody sees it.
 */
export function designateLegacyOwner(db: Database, configured: string | undefined, now = new Date()): OwnerOutcome {
  const wanted = configured?.trim() ?? "";
  return transaction(db, (): OwnerOutcome => {
    const stored = legacyOwnerId(db);
    if (stored) {
      const subject = (
        db.prepare("SELECT subject FROM identities WHERE user_id = ? AND provider = 'proxy' ORDER BY created_at LIMIT 1").get(stored) as
          | { subject: string }
          | undefined
      )?.subject;
      if (wanted && subject !== wanted.toLowerCase()) return { status: "conflict", userId: stored, configured: wanted };
      // Rows restored from an old backup still belong to the same reader.
      return { status: "kept", userId: stored, moved: moveLegacyRows(db, stored) };
    }
    if (!wanted) return { status: "unset", legacyRows: legacyRowCount(db) };
    const subject = wanted.toLowerCase();
    const user =
      findByIdentity(db, "proxy", subject) ?? createUser(db, { provider: "proxy", subject, username: wanted }, "admin", now.toISOString());
    if (managedReader(db, user.id)) return { status: "conflict", userId: user.id, configured: wanted };
    db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?").run(now.toISOString(), user.id);
    setState(db, LEGACY_OWNER_KEY, user.id);
    return { status: "designated", userId: user.id, moved: moveLegacyRows(db, user.id) };
  });
}

// ---- Administration (the admin command; admin pages in phase B) -------------

export type UserSummary = User & { sources: string[]; identities: string[]; lastSeenAt: string | null; legacyOwner: boolean };

export function listUsers(db: Database): UserSummary[] {
  const legacy = legacyOwnerId(db);
  const rows = db.prepare(`SELECT ${USER_COLUMNS}, u.last_seen_at FROM users u ORDER BY u.username`).all() as Array<UserRow & { last_seen_at: string | null }>;
  return rows.map((row) => ({
    ...toUser(row),
    lastSeenAt: row.last_seen_at,
    legacyOwner: row.id === legacy,
    sources: (db.prepare("SELECT source_id FROM source_grants WHERE user_id = ? ORDER BY source_id").all(row.id) as Array<{ source_id: string }>).map(
      (grant) => grant.source_id,
    ),
    identities: (db.prepare("SELECT provider, subject FROM identities WHERE user_id = ? ORDER BY provider").all(row.id) as Array<{
      provider: string;
      subject: string;
    }>).map((identity) => `${identity.provider}:${identity.subject}`),
  }));
}

export function grantSource(db: Database, userId: string, sourceId: string): boolean {
  if (!db.prepare("SELECT 1 FROM sources WHERE id = ? AND owner_user_id IS NULL").get(sourceId)) {
    throw new Error(`There is no source "${sourceId}".`);
  }
  const result = db.prepare("INSERT OR IGNORE INTO source_grants (user_id, source_id, created_at) VALUES (?, ?, ?)").run(userId, sourceId, nowIso());
  return Number(result.changes) > 0;
}

export function revokeSource(db: Database, userId: string, sourceId: string): boolean {
  return Number(db.prepare("DELETE FROM source_grants WHERE user_id = ? AND source_id = ?").run(userId, sourceId).changes) > 0;
}

export function setRole(db: Database, userId: string, role: Role): void {
  if (role === "admin" && managedReader(db, userId)) throw new Error("Remove the managed profile before making this reader an administrator.");
  db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(role, nowIso(), userId);
}

export function setDisabled(db: Database, userId: string, disabled: boolean): void {
  const now = nowIso();
  transaction(db, () => {
    db.prepare("UPDATE users SET disabled_at = ?, updated_at = ? WHERE id = ?").run(disabled ? now : null, now, userId);
    if (disabled) db.prepare("UPDATE local_sessions SET revoked = 1 WHERE user_id = ?").run(userId);
  });
}
