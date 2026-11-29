// Web Crypto only, so it runs in the request proxy and in route handlers.

export const SESSION_COOKIE = "firelight_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export type SessionProvider = "proxy" | "dev";
export type Session = { user: string; provider: SessionProvider; issuedAt: number; expiresAt: number };

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(secret: string, value: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
}

export async function createSessionValue(
  secret: string,
  user: string,
  provider: SessionProvider,
  now = Date.now(),
): Promise<string> {
  if (!secret) throw new Error("Session signing is not configured.");
  const session: Session = { user, provider, issuedAt: now, expiresAt: now + SESSION_MAX_AGE_SECONDS * 1000 };
  const payload = toBase64Url(encoder.encode(JSON.stringify(session)));
  return `${payload}.${toBase64Url(await hmac(secret, payload))}`;
}

export async function verifySessionValue(
  secret: string,
  value: string | undefined,
  now = Date.now(),
): Promise<Session | null> {
  if (!secret || !value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  let signature: Uint8Array;
  try {
    signature = fromBase64Url(value.slice(dot + 1));
  } catch {
    return null;
  }
  if (!equal(signature, await hmac(secret, payload))) return null;
  let session: Session;
  try {
    session = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as Session;
  } catch {
    return null;
  }
  if (typeof session.user !== "string" || !session.user) return null;
  if (session.provider !== "proxy" && session.provider !== "dev") return null;
  if (!Number.isFinite(session.expiresAt) || session.expiresAt < now) return null;
  return session;
}
