import { listeningPlace } from "@/lib/audiobook.ts";
import { signedIn } from "@/lib/server/account.ts";
import { audiobookCatalog, requestedAudiobook } from "@/lib/server/audiobook.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

async function position(request: Request, write: boolean) {
  if (write && !sameOriginWrite(request)) return problem(403, "This request came from another site.");
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const db = database();
  if (!write && !new URL(request.url).searchParams.size) {
    const books = audiobookCatalog(db, signed).books;
    if (!books) return problem(503, "Listening positions are temporarily unavailable.");
    const authorized = new Map(books.map((book) => [book.id, book.duration]));
    const rows = db.prepare(
      "SELECT audiobook_id AS id, seconds, device_id AS device, updated_at AS updatedAt FROM audiobook_positions WHERE user_id = ?",
    ).all(signed.user.id) as { id: string; seconds: number; device: string; updatedAt: number }[];
    return json({ places: Object.fromEntries(rows.flatMap(({ id, seconds, ...place }) => {
      const duration = authorized.get(id);
      return duration === undefined ? [] : [[id, { ...place, seconds: Math.min(seconds, duration) }]];
    })) });
  }
  const audio = requestedAudiobook(db, signed, request);
  if (!audio) return problem(404, "Audiobook unavailable.");
  const key = [signed.user.id, audio.book.id] as const;
  if (write) {
    const place = listeningPlace(await readJson(request, 1024).catch(() => null), audio.book.duration);
    if (!place || place.updatedAt > Date.now() + 5 * 60_000) return problem(400, "The listening position could not be saved.");
    db.prepare(`
      INSERT INTO audiobook_positions (user_id, audiobook_id, seconds, device_id, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, audiobook_id) DO UPDATE
      SET seconds = excluded.seconds, device_id = excluded.device_id, updated_at = excluded.updated_at
      WHERE excluded.updated_at > audiobook_positions.updated_at
        OR (excluded.updated_at = audiobook_positions.updated_at AND excluded.device_id > audiobook_positions.device_id)
    `).run(...key, place.seconds, place.device, place.updatedAt);
  }
  const stored = db.prepare(`
    SELECT MIN(seconds, ?) AS seconds, device_id AS device, updated_at AS updatedAt FROM audiobook_positions
    WHERE user_id = ? AND audiobook_id = ?
  `).get(audio.book.duration, ...key);
  return json({ place: stored ?? null });
}

export const GET = (request: Request) => position(request, false);
export const PUT = (request: Request) => position(request, true);
