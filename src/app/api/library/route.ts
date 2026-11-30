// The library manifest: series, books and chapter hashes, no text.
import { libraryManifest, type ContentFormat } from "@/lib/library/queries.ts";
import { listCollections } from "@/lib/library/collection-store.ts";
import { visibleCollections } from "@/lib/library/collections.ts";
import { managedBookAccess } from "@/lib/library/withdrawal.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { json } from "@/lib/server/http.ts";
import { database, deletableBookIds, refreshLibrary, sourceStatuses } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  const visible = signed.reader.sources;
  const admin = isAdmin(signed);
  const params = new URL(request.url).searchParams;
  const wantsRefresh = params.get("refresh") === "1";
  // Book files only for app versions that can show them ("formats=prose,blocks1").
  const formats: ContentFormat[] = params.get("formats")?.split(",").includes("blocks1") ? ["prose", "blocks1"] : ["prose"];
  // A reader with no sources has nothing to wait for.
  const hasSources = visible === "all" || visible.size > 0;
  const empty = hasSources && libraryManifest(database(), { sources: visible }).length === 0;
  // A device asking to refresh, or an empty library, waits for the sources
  // (each runs on its own, at most about 10 s in all); otherwise syncs run in
  // the background (throttled) and this answers now.
  await refreshLibrary({ trigger: wantsRefresh ? "refresh" : "open", waitMs: empty || wantsRefresh ? 10_000 : undefined });
  const sources = sourceStatuses(visible).map((status) => ({
    id: status.id,
    kind: status.kind,
    label: status.label,
    lastSyncAt: status.lastSyncAt,
    // Book-file problems are plain-language and name only the owner's
    // folders; only admins see them, and the notes about files.
    problem: status.lastError
      ? admin && status.kind === "bookfiles"
        ? status.lastError.split("\n")[0]
        : "The last sync with the book source failed."
      : null,
    held: admin ? status.held : 0,
    notices: admin ? status.notices : [],
  }));
  const failing = sources.find((source) => source.problem);
  const series = libraryManifest(database(), { formats, sources: visible });
  const managed = managedBookAccess(database(), signed.reader, admin);
  // Admins learn which book files they may delete.
  const deletable = admin ? deletableBookIds() : new Set<string>();
  for (const book of series.flatMap((item) => item.books)) {
    if (deletable.has(book.id)) book.deletable = true;
    if (managed.withdrawable.has(book.id)) book.withdrawable = true;
  }
  return json({
    generatedAt: new Date().toISOString(),
    // Summary for an older cached client.
    source: {
      kind: sources.map((source) => source.kind).join(","),
      lastSyncAt: sources[0]?.lastSyncAt ?? null,
      problem: failing?.problem ?? null,
    },
    sources,
    series,
    withdrawn: managed.withdrawn,
    restorable: managed.restorable,
    collections: visibleCollections(listCollections(database()), new Set(series.flatMap((item) => item.books.map((book) => book.id)))),
  });
}
