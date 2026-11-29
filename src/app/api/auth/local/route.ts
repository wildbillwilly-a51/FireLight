import { NextResponse } from "next/server";
import { addLocalUser, admitCredentialAttempt, LOCAL_COOKIE, LOCAL_SESSION_SECONDS, localCookie, localLogin,
  localPassword, localSessionUser, localUsername, matchesSetupCode, needsLocalSetup, newLocalSession,
  passwordHash, resetLocalPassword, revokeLocalSession } from "@/lib/auth/local.ts";
import { signedIn } from "@/lib/server/account.ts";
import { localAuthEnabled, localSetupCode } from "@/lib/server/config.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";
import type { User } from "@/lib/accounts/users.ts";

export const dynamic = "force-dynamic";

function checkWrite(request: Request): Response | null {
  if (!localAuthEnabled()) return problem(404, "Local sign-in is unavailable.");
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to make this change.", "origin");
  return null;
}

function authAnswer(request: Request, token: string | null) {
  const secure = new URL(request.url).protocol === "https:" || process.env.FIRELIGHT_COOKIE_SECURE === "true" ||
    request.headers.get("x-forwarded-proto") === "https";
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(LOCAL_COOKIE, token ?? "", { httpOnly: true, secure, sameSite: "lax", path: "/",
    maxAge: token ? LOCAL_SESSION_SECONDS : 0 });
  return response;
}

export function GET() {
  if (!localAuthEnabled()) return problem(404, "Local sign-in is unavailable.");
  return json({ setup: needsLocalSetup(database()) });
}

export async function POST(request: Request) {
  const denied = checkWrite(request);
  if (denied) return denied;
  const body = await readJson(request, 4096).catch(() => null) as
    { username?: unknown; password?: unknown; setupCode?: unknown } | null;
  const username = localUsername(body?.username);
  if (!username || !localPassword(body?.password)) return problem(400, "Enter a username and a password of at least 12 characters.");
  const db = database();
  const setup = needsLocalSetup(db);
  if (!admitCredentialAttempt(setup ? "!setup" : username)) return problem(429, "Too many attempts. Wait a few minutes and try again.");
  let user: User | null;
  if (setup) {
    if (!matchesSetupCode(body.setupCode, localSetupCode())) return problem(403, "Check the setup code and try again.");
    user = addLocalUser(db, username, await passwordHash(body.password), "admin", true);
    if (!user) return problem(409, "Setup changed. Reload this page and sign in.");
  } else {
    if (body.setupCode !== undefined) return problem(409, "Setup is complete. Sign in to continue.");
    user = await localLogin(db, username, body.password);
    if (!user) return problem(401, "The username or password did not match.");
  }
  const previous = localCookie(request);
  if (previous) {
    const previousUser = localSessionUser(db, previous);
    if (previousUser) revokeLocalSession(db, previous, previousUser.id);
  }
  return authAnswer(request, newLocalSession(db, user));
}

export function DELETE(request: Request) {
  const denied = checkWrite(request);
  if (denied) return denied;
  const token = localCookie(request);
  if (token) {
    const db = database();
    const user = localSessionUser(db, token);
    if (user && request.headers.get("x-firelight-account") !== user.id) {
      return problem(409, "Someone else is signed in to FireLight in this browser.", "account_changed");
    }
    if (user) revokeLocalSession(db, token, user.id);
  }
  return authAnswer(request, null);
}

export async function PATCH(request: Request) {
  const denied = checkWrite(request);
  if (denied) return denied;
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const body = await readJson(request, 4096).catch(() => null) as
    { current?: unknown; password?: unknown } | null;
  if (!localPassword(body?.current) || !localPassword(body?.password)) return problem(400, "Enter a current and a new password.");
  if (!admitCredentialAttempt(signed.user.username)) return problem(429, "Too many attempts. Wait a few minutes and try again.");
  const db = database();
  if (!await localLogin(db, signed.user.username, body.current)) return problem(403, "The current password did not match.", "password_mismatch");
  const replacement = await passwordHash(body.password);
  const refreshed = signedIn(request, { bind: true });
  if (refreshed instanceof Response) return refreshed;
  if (!resetLocalPassword(db, refreshed.user.id, replacement)) return problem(409, "This account's password could not be changed.");
  return authAnswer(request, newLocalSession(db, refreshed.user));
}
