import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { transaction, type Database } from "../db/database.ts";
import { createLocalUser, findByIdentity, findByUsername, getUser, saveManagedReader, type Role, type User } from "../accounts/users.ts";
import { FAMILY_SOURCE, managedDefaults, type ManagedProfile } from "../accounts/reader-profile.ts";
import { SHARED_UPLOADS_ID } from "../books/destination.ts";

export const LOCAL_COOKIE = "firelight_local";
export const LOCAL_SESSION_SECONDS = 30 * 24 * 60 * 60;
export const LOCAL_SETUP_KEY = "local_setup_complete";

export function localUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,47}$/.test(name) ? name : null;
}

export function localPassword(value: unknown): value is string {
  return typeof value === "string" && value.length >= 12 && Buffer.byteLength(value, "utf8") <= 512;
}

const minute = 60_000;
let recent: number[] = [];
const attempts = new Map<string, number[]>();

/** Bounds password-work traffic without trusting browser-supplied proxy addresses. */
export function admitCredentialAttempt(name: string, now = Date.now()): boolean {
  recent = recent.filter((at) => at > now - minute);
  if (recent.length >= 30) return false;
  for (const [key, saved] of attempts) {
    const active = saved.filter((at) => at > now - 5 * minute);
    if (active.length) attempts.set(key, active);
    else attempts.delete(key);
  }
  const saved = attempts.get(name) ?? [];
  if (saved.length >= 8) return false;
  recent.push(now);
  attempts.set(name, [...saved, now]);
  return true;
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 80 * 1024 * 1024 },
      (error, result) => error ? reject(error) : resolve(result));
  });
}

export async function passwordHash(password: string): Promise<string> {
  const salt = randomBytes(16);
  const result = await derive(password, salt);
  return `s1:${salt.toString("hex")}:${result.toString("hex")}`;
}

const DUMMY = `s1:${"0".repeat(32)}:${"0".repeat(128)}`;

export async function matchesPassword(password: string, hash?: string): Promise<boolean> {
  const [, salt, expected] = (hash ?? DUMMY).split(":");
  const result = await derive(password, Buffer.from(salt, "hex"));
  return timingSafeEqual(result, Buffer.from(expected, "hex")) && Boolean(hash);
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function matchesSetupCode(value: unknown, expected: string): boolean {
  return typeof value === "string" && value.length <= 256 && expected.length >= 32 &&
    timingSafeEqual(Buffer.from(digest(value.trim())), Buffer.from(digest(expected)));
}

export function needsLocalSetup(db: Database): boolean {
  return !db.prepare("SELECT 1 FROM app_state WHERE key = ?").get(LOCAL_SETUP_KEY) &&
    !db.prepare("SELECT 1 FROM local_passwords LIMIT 1").get();
}

export function addLocalUser(db: Database, username: string, hash: string, role: Role, setup = false, profile?: ManagedProfile): User | null {
  return transaction(db, () => {
    if ((setup && !needsLocalSetup(db)) || findByUsername(db, username)) return null;
    const user = createLocalUser(db, username, role);
    db.prepare("INSERT INTO local_passwords (user_id, password_hash) VALUES (?, ?)").run(user.id, hash);
    if (role === "reader") {
      if (profile) saveManagedReader(db, user.id, managedDefaults(profile));
      db.prepare(`
        INSERT INTO source_grants (user_id, source_id, created_at)
        SELECT ?, id, ? FROM sources WHERE id = ?
      `).run(user.id, new Date().toISOString(), profile ? FAMILY_SOURCE : SHARED_UPLOADS_ID);
    }
    if (setup) {
      db.prepare("INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)").run(LOCAL_SETUP_KEY, user.id, new Date().toISOString());
    }
    return user;
  });
}

export async function localLogin(db: Database, username: string, password: string): Promise<User | null> {
  const user = findByIdentity(db, "local", username);
  const passwordRow = user && db.prepare("SELECT password_hash FROM local_passwords WHERE user_id = ?").get(user.id) as
    { password_hash: string } | null | undefined;
  if (!await matchesPassword(password, passwordRow?.password_hash) || !user || user.disabledAt) return null;
  // A reset or disable can happen while the password hash is taking time.
  const current = db.prepare("SELECT password_hash FROM local_passwords WHERE user_id = ?").get(user.id) as { password_hash: string } | undefined;
  const account = getUser(db, user.id);
  return account && !account.disabledAt && current?.password_hash === passwordRow?.password_hash ? account : null;
}

export function newLocalSession(db: Database, user: User): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare("DELETE FROM local_sessions WHERE expires_at <= ?").run(now);
  db.prepare("INSERT INTO local_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    digest(token), user.id, now + LOCAL_SESSION_SECONDS * 1000);
  return token;
}

export function localCookie(request: Request): string | null {
  const values = request.headers.get("cookie")?.split(";") ?? [];
  const value = values.find((item) => item.trimStart().startsWith(LOCAL_COOKIE + "="))?.trim().slice(LOCAL_COOKIE.length + 1);
  return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? value : null;
}

export function localSessionUser(db: Database, token: string): User | null {
  const row = db.prepare("SELECT user_id, revoked FROM local_sessions WHERE token_hash = ? AND expires_at > ?").get(digest(token), Date.now()) as
    { user_id: string; revoked: number } | undefined;
  if (!row) return null;
  const user = getUser(db, row.user_id);
  // A connected disabled reader gets the account-disabled response, and
  // re-enabling the reader does not reactivate the old session.
  return !row.revoked || user?.disabledAt ? user : null;
}

export function revokeLocalSession(db: Database, token: string, userId: string): void {
  db.prepare("DELETE FROM local_sessions WHERE token_hash = ? AND user_id = ?").run(digest(token), userId);
}

export function resetLocalPassword(db: Database, userId: string, hash: string): boolean {
  return transaction(db, () => {
    const changed = db.prepare("UPDATE local_passwords SET password_hash = ? WHERE user_id = ?").run(hash, userId).changes > 0;
    if (changed) db.prepare("DELETE FROM local_sessions WHERE user_id = ?").run(userId);
    return changed;
  });
}
