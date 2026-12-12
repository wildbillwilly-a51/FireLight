import { addLocalUser, localPassword, localUsername, passwordHash, resetLocalPassword } from "@/lib/auth/local.ts";
import { getUser, grantSource, legacyOwnerId, listUsers, managedReader, revokeSource, saveManagedReader, setDisabled } from "@/lib/accounts/users.ts";
import { FAMILY_SOURCE, isManagedProfile, managedDefaults } from "@/lib/accounts/reader-profile.ts";
import { contentLabels, labelMask, ratingAge } from "@/lib/accounts/content-ratings.ts";
import { transaction } from "@/lib/db/database.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { localAuthEnabled } from "@/lib/server/config.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

function readers() {
  const db = database();
  const sources = db.prepare("SELECT id, label FROM sources WHERE owner_user_id IS NULL ORDER BY label").all();
  const policies = db.prepare("SELECT user_id, max_age, blocked_content FROM managed_readers").all() as
    { user_id: string; max_age: number; blocked_content: number }[];
  const ratings = new Map(policies.map((row) => [row.user_id, { maxAge: row.max_age, blocked: contentLabels(row.blocked_content) }]));
  return json({
    sources,
    local: localAuthEnabled(),
    readers: listUsers(db).map(({ id, username, role, disabledAt, sources, identities }) => ({
      id, username, role, disabled: Boolean(disabledAt), sources, local: identities.some((identity) => identity.startsWith("local:")),
      managed: managedReader(db, id) ?? null,
      rating: ratings.get(id) ?? null,
    })),
  });
}

export function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an administrator can manage readers.");
  return readers();
}

export async function POST(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to make this change.");
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an administrator can manage readers.");
  const body = await readJson(request, 4096).catch(() => null) as
    { action?: unknown; username?: unknown; password?: unknown; id?: unknown; source?: unknown; enabled?: unknown;
      profile?: unknown; library?: unknown; catalog?: unknown; requests?: unknown; maxAge?: unknown; blocked?: unknown } | null;
  const db = database();
  if (body?.action === "add") {
    if (!localAuthEnabled()) return problem(409, "Add readers through your sign-in provider.");
    const username = localUsername(body.username);
    if (!username || !localPassword(body.password)) return problem(400, "Enter a username and a password of at least 12 characters.");
    if (body.profile !== undefined && body.profile !== "unrestricted" && !isManagedProfile(body.profile)) return problem(400, "Choose a reader profile.");
    const hash = await passwordHash(body.password);
    const current = signedIn(request, { bind: true });
    if (current instanceof Response) return current;
    if (!isAdmin(current)) return problem(403, "Only an administrator can manage readers.");
    const user = addLocalUser(db, username, hash, "reader", false, isManagedProfile(body.profile) ? body.profile : undefined);
    if (!user) return problem(409, "That username is already in use.");
    return readers();
  }
  const target = typeof body?.id === "string" && getUser(db, body.id);
  if (!target || target.role === "admin") return problem(404, "Choose an existing reader.");
  if (body?.action === "reset" && localAuthEnabled() && localPassword(body.password)) {
    const hash = await passwordHash(body.password);
    const current = signedIn(request, { bind: true });
    if (current instanceof Response) return current;
    if (!isAdmin(current)) return problem(403, "Only an administrator can manage readers.");
    if (!resetLocalPassword(db, target.id, hash)) return problem(400, "This reader uses an external sign-in.");
  } else if (body?.action === "profile") {
    if (target.id === legacyOwnerId(db)) return problem(409, "The original library owner cannot be a managed reader.");
    const existing = managedReader(db, target.id);
    if (body.profile === "unrestricted") {
      db.prepare("DELETE FROM managed_readers WHERE user_id = ?").run(target.id);
    } else if (isManagedProfile(body.profile)) {
      const enabled = [body.library, body.catalog, body.requests];
      if (enabled.some((value) => value !== undefined && typeof value !== "boolean")) return problem(400, "Choose valid reader controls.");
      const policy = managedDefaults(body.profile);
      transaction(db, () => {
        saveManagedReader(db, target.id, {
          ...policy,
          library: typeof body.library === "boolean" ? body.library : policy.library,
          catalog: typeof body.catalog === "boolean" ? body.catalog : policy.catalog,
          requests: typeof body.requests === "boolean" ? body.requests : policy.requests,
        });
        if (!existing) grantSource(db, target.id, FAMILY_SOURCE);
      });
    } else return problem(400, "Choose a reader profile.");
  } else if (body?.action === "rating") {
    const blocked = labelMask(body.blocked);
    if (!ratingAge(body.maxAge) || blocked === null) return problem(400, "Choose an age from 0 to 18 and valid content labels.");
    const changed = db.prepare("UPDATE managed_readers SET max_age = ?, blocked_content = ? WHERE user_id = ?")
      .run(body.maxAge, blocked, target.id);
    if (!changed.changes) return problem(404, "Choose a managed reader.");
  } else if (body?.action === "access" && typeof body.enabled === "boolean") {
    setDisabled(db, target.id, !body.enabled);
  } else if (body?.action === "source" && typeof body.source === "string" && typeof body.enabled === "boolean") {
    if (body.enabled && managedReader(db, target.id) && body.source !== FAMILY_SOURCE) {
      return problem(403, "Managed readers can only be granted the Family shelf.");
    }
    const source = db.prepare("SELECT id FROM sources WHERE id = ? AND owner_user_id IS NULL").get(body.source);
    if (!source) return problem(404, "That library source is unavailable.");
    if (body.enabled) grantSource(db, target.id, body.source);
    else revokeSource(db, target.id, body.source);
  } else {
    return problem(400, "Choose a valid reader change.");
  }
  return readers();
}
