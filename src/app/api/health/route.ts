// Public liveness check for Docker and reverse proxies. Reports no library content.
import { database, sourceStatuses } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export function GET() {
  try {
    database().prepare("SELECT 1").get();
    const sources = sourceStatuses();
    return Response.json(
      { ok: true, app: "firelight", database: "ok", source: sources.map((item) => item.kind).join(","), lastSyncAt: sources[0]?.lastSyncAt ?? null },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { ok: false, app: "firelight", database: "unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
