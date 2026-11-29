import "server-only";

const NO_STORE = { "Cache-Control": "no-store" };

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** An error answer. `code` is for the app to act on; `error` is plain language. */
export function problem(status: number, error: string, code?: string): Response {
  return json(code ? { error, code } : { error }, status);
}

export function sameOriginWrite(request: Request): boolean {
  // First-party browser metadata works through an HTTPS-terminating proxy.
  // Non-browser clients must explicitly name the app's own origin.
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const url = new URL(request.url);
  // Standalone may give route handlers its bind address as the URL host.
  const host = request.headers.get("host");
  return origin === url.origin || (host !== null && origin === `${url.protocol}//${host}`);
}

/** Reads a JSON body no larger than `limit` bytes, stopping as soon as it is larger. */
export async function readJson(request: Request | Response, limit = 256 * 1024): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limit) throw new RangeError("too_large");
  if (!request.body) return JSON.parse("");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new RangeError("too_large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
