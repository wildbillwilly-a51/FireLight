// The signed-in identity, passed from the request proxy (src/proxy.ts) to
// route handlers. The proxy deletes any copy the browser sent before it sets
// its own, so a route handler can trust it.

import type { Identity } from "../accounts/users.ts";

export const IDENTITY_HEADER = "x-firelight-identity";

export function encodeIdentity(identity: Identity): string {
  // Header values must be plain ASCII; names may not be.
  return encodeURIComponent(JSON.stringify(identity));
}

export function decodeIdentity(value: string | null): Identity | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Partial<Identity>;
    if (typeof parsed.provider !== "string" || typeof parsed.subject !== "string" || !parsed.provider || !parsed.subject) return null;
    return {
      provider: parsed.provider,
      subject: parsed.subject,
      username: typeof parsed.username === "string" ? parsed.username : parsed.subject,
      email: typeof parsed.email === "string" ? parsed.email : null,
      name: typeof parsed.name === "string" ? parsed.name : null,
    };
  } catch {
    return null;
  }
}
