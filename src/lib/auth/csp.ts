import { HARDCOVER_COVER_ORIGIN } from "../hardcover-cover.ts";

// Strict Content-Security-Policy with a per-response nonce (docs/architecture.md
// "Security notes"). Next.js adds the nonce to its own scripts when it sees
// this policy on the request.

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function contentSecurityPolicy(nonce: string, development: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    // React style attributes (cover colours, progress widths) need inline styles.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${HARDCOVER_COVER_ORIGIN}`,
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
