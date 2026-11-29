import { addLocalUser, localPassword, localUsername, passwordHash, resetLocalPassword } from "@/lib/auth/local.ts";
import { getUser, grantSource, listUsers, revokeSource, setDisabled } from "@/lib/accounts/users.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { localAuthEnabled } from "@/lib/server/config.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

function readers() {
  const db = database();
  const sources = db.prepare("SELECT id, label FROM sources WHERE owner_user_id IS NULL ORDER BY label").all();
  return json({
    sources,
    local: localAuthEnabled(),
    readers: listUsers(db).map(({ id, username, role, disabledAt, sources, identities }) => ({
      id, username, role, disabled: Boolean(disabledAt), sources, local: identities.some((identity) => identity.startsWith("local:")),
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
    { action?: unknown; username?: unknown; password?: unknown; id?: unknown; source?: unknown; enabled?: unknown } | null;
  const db = database();
  if (body?.action === "add") {
    if (!localAuthEnabled()) return problem(409, "Add readers through your sign-in provider.");
    const username = localUsername(body.username);
    if (!username || !localPassword(body.password)) return problem(400, "Enter a username and a password of at least 12 characters.");
    const hash = await passwordHash(body.password);
    const current = signedIn(request, { bind: true });
    if (current instanceof Response) return current;
    if (!isAdmin(current)) return problem(403, "Only an administrator can manage readers.");
    const user = addLocalUser(db, username, hash, "reader");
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
  } else if (body?.action === "access" && typeof body.enabled === "boolean") {
    setDisabled(db, target.id, !body.enabled);
  } else if (body?.action === "source" && typeof body.source === "string" && typeof body.enabled === "boolean") {
    const source = db.prepare("SELECT id FROM sources WHERE id = ? AND owner_user_id IS NULL").get(body.source);
    if (!source) return problem(404, "That library source is unavailable.");
    if (body.enabled) grantSource(db, target.id, body.source);
    else revokeSource(db, target.id, body.source);
  } else {
    return problem(400, "Choose a valid reader change.");
  }
  return readers();
}
