// Next.js request proxy (formerly "middleware"): every request passes the guard.
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from "@/lib/auth/session.ts";
import { contentSecurityPolicy, createNonce } from "@/lib/auth/csp.ts";
import { decide, isPublicPath, readGuardConfig } from "@/lib/auth/guard.ts";
import { IDENTITY_HEADER, encodeIdentity } from "@/lib/auth/identity-header.ts";
import { sessionSecret } from "@/lib/server/config.ts";

export async function proxy(request: NextRequest) {
  const config = readGuardConfig(process.env, sessionSecret());
  // Who the request is for is passed to route handlers in one header that
  // only this proxy writes: a copy sent by the browser is always removed.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(IDENTITY_HEADER);

  const pathname = request.nextUrl.pathname;
  const local = config.mode === "local";
  // Local requests authenticate their revocable session in signedIn().
  // The home page only renders the shell, whose data routes all require it.
  if (local && isPublicPath(pathname)) return NextResponse.next({ request: { headers: requestHeaders } });
  const decision = local ? null : await decide({
    pathname,
    headers: request.headers,
    sessionCookie: request.cookies.get(SESSION_COOKIE)?.value,
  }, config);

  if (decision?.kind === "public") return NextResponse.next({ request: { headers: requestHeaders } });

  if (decision?.kind === "deny") {
    const headers = { "Cache-Control": "no-store" };
    if (decision.json) return NextResponse.json({ error: decision.message }, { status: decision.status, headers });
    return new NextResponse(decision.message, {
      status: decision.status,
      headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const nonce = createNonce();
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV !== "production");
  if (decision?.kind === "allow") requestHeaders.set(IDENTITY_HEADER, encodeIdentity(decision.identity));
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  if (decision?.kind === "allow" && decision.setCookie) {
    response.cookies.set(SESSION_COOKIE, decision.setCookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.FIRELIGHT_COOKIE_SECURE === "true" || request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: SESSION_MAX_AGE_SECONDS,
    });
  }
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
