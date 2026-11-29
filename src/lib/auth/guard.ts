//
// Production sits behind a trusted authentication proxy. The container is
// reachable only through that proxy, so the Remote-* headers come from the sign-in proxy.
// Only the configured owner identities are admitted. A development bypass
// exists for local work and is refused outright in production.

import type { Identity } from "../accounts/users.ts";
import { SESSION_COOKIE, createSessionValue, verifySessionValue, type SessionProvider } from "./session.ts";

export type AuthMode = "proxy" | "dev" | "local";

export type GuardConfig = {
  mode: AuthMode | "invalid";
  production: boolean;
  /** Lower-case usernames or email addresses allowed in. */
  allowedUsers: string[];
  userHeader: string;
  emailHeader: string;
  nameHeader: string;
  sessionSecret: string;
};

export type GuardRequest = {
  pathname: string;
  headers: Pick<Headers, "get">;
  sessionCookie: string | undefined;
};

export type GuardDecision =
  | { kind: "public" }
  | { kind: "allow"; user: string; provider: SessionProvider; identity: Identity; setCookie: string | null }
  | { kind: "deny"; status: 401 | 403 | 503; message: string; json: boolean };

// The service worker script and the manifest hold no reader data; browsers may
// fetch them without the sign-in cookie.
const PUBLIC_EXACT = new Set(["/api/health", "/favicon.ico", "/manifest.webmanifest", "/robots.txt", "/sw.js"]);
const PUBLIC_PREFIXES = ["/_next/static/", "/_next/image", "/fonts/", "/icons/"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function readGuardConfig(env: Record<string, string | undefined>, sessionSecret: string): GuardConfig {
  const rawMode = (env.FIRELIGHT_AUTH_MODE ?? "local").trim().toLowerCase();
  return {
    mode: rawMode === "proxy" || rawMode === "dev" || rawMode === "local" ? rawMode : "invalid",
    production: env.NODE_ENV === "production",
    allowedUsers: (env.FIRELIGHT_ALLOWED_USERS ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
    userHeader: env.FIRELIGHT_AUTH_USER_HEADER?.trim() || "Remote-User",
    emailHeader: env.FIRELIGHT_AUTH_EMAIL_HEADER?.trim() || "Remote-Email",
    nameHeader: env.FIRELIGHT_AUTH_NAME_HEADER?.trim() || "Remote-Name",
    sessionSecret,
  };
}

function deny(pathname: string, status: 401 | 403 | 503, message: string): GuardDecision {
  return { kind: "deny", status, message, json: pathname.startsWith("/api/") };
}

export async function decide(request: GuardRequest, config: GuardConfig, now = Date.now()): Promise<GuardDecision> {
  const { pathname } = request;
  if (isPublicPath(pathname)) return { kind: "public" };

  if (config.mode === "invalid") return deny(pathname, 503, "FireLight sign-in is misconfigured.");
  if (config.mode === "local") return deny(pathname, 401, "Sign in to FireLight.");

  if (config.mode === "dev") {
    if (config.production) return deny(pathname, 503, "The development sign-in bypass is disabled in production.");
    return { kind: "allow", user: "dev", provider: "dev", identity: { provider: "dev", subject: "dev", username: "dev" }, setCookie: null };
  }

  if (!config.sessionSecret) return deny(pathname, 503, "FireLight sign-in is not configured.");

  const username = request.headers.get(config.userHeader)?.trim() ?? "";
  const email = request.headers.get(config.emailHeader)?.trim() ?? "";
  if (!username && !email) return deny(pathname, 401, "Sign in to FireLight.");

  const candidates = [username, email].map((value) => value.toLowerCase()).filter(Boolean);
  if (!candidates.some((value) => config.allowedUsers.includes(value))) {
    return deny(pathname, 403, "This account cannot use FireLight.");
  }
  const user = username || email;

  const session = await verifySessionValue(config.sessionSecret, request.sessionCookie, now);
  const fresh =
    session &&
    session.user === user &&
    session.provider === "proxy" &&
    // Renew once the cookie is more than a day old, so active readers never lapse.
    now - session.issuedAt < 24 * 60 * 60 * 1000;
  return {
    kind: "allow",
    user,
    provider: "proxy",
    // The proxy's user name is the stable key: the sign-in proxy sends no immutable id.
    identity: {
      provider: "proxy",
      subject: user.toLowerCase(),
      username: user,
      email: email || null,
      name: request.headers.get(config.nameHeader)?.trim() || null,
    },
    setCookie: fresh ? null : await createSessionValue(config.sessionSecret, user, "proxy", now),
  };
}

export { SESSION_COOKIE };
