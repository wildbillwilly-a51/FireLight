import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { AUDIO_ACCOUNT, mediaRange } from "@/lib/audiobook.ts";
import { signedIn } from "@/lib/server/account.ts";
import { audioFileRevision, requestedAudiobook } from "@/lib/server/audiobook.ts";
import { problem } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

async function respond(request: Request, head: boolean): Promise<Response> {
  // A native audio element cannot set X-FireLight-Account.
  const claimed = new URL(request.url).searchParams.get("account");
  if (!claimed || !AUDIO_ACCOUNT.test(claimed)) return problem(404, "Audiobook unavailable.");
  const signed = signedIn(request, { bind: true, claimed });
  if (signed instanceof Response) return signed;
  const audio = requestedAudiobook(database(), signed, request);
  if (!audio) return problem(404, "Audiobook unavailable.");

  const file = await open(audio.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!file) return problem(404, "Audiobook unavailable.");
  let streaming = false;
  try {
    const info = await file.stat();
    if (!info.isFile() || audioFileRevision(info) !== audio.fileRevision) return problem(404, "Audiobook unavailable.");
    const headers = new Headers({
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store, no-transform",
      "Content-Type": "audio/mp4",
      // Next strips Content-Length from App Router responses. Give the
      // downloader the verified file length separately and check the bytes received.
      "X-FireLight-Audio-Bytes": String(info.size),
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      ETag: `"${audio.book.revision}"`,
    });
    const range = mediaRange(request.headers.get("range"), info.size);
    if (range === false) {
      headers.set("Content-Range", `bytes */${info.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`);
    headers.set("Content-Length", String(range ? range.end - range.start + 1 : info.size));
    const status = range ? 206 : 200;
    if (head) return new Response(null, { status, headers });
    const stream = file.createReadStream({ ...(range ?? {}), signal: request.signal });
    const response = new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
    streaming = true;
    return response;
  } catch {
    return problem(404, "Audiobook unavailable.");
  } finally {
    if (!streaming) await file.close();
  }
}

export const GET = (request: Request) => respond(request, false);
export const HEAD = (request: Request) => respond(request, true);
