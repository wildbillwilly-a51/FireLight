import { browseFormat } from "@/lib/browse-format.ts";
import { DISCOVER_PAGE_LIMIT, DISCOVER_PREVIEW_LIMIT, NPR_LIST_ID, catalogId, collectionKind,
  discoverFeed, discoverGenre, discoverKind, discoverQuery } from "@/lib/discover.ts";
import { EXPLORE_PAGE_LIMIT, exploreFrom } from "@/lib/explore.ts";
import { signedIn } from "@/lib/server/account.ts";
import { hardcoverSettings } from "@/lib/server/config.ts";
import { hardcoverAudiobooks, hardcoverBook, hardcoverBrowse, hardcoverCatalogSearch, hardcoverCollection, hardcoverCollections, hardcoverDiscovery,
  hardcoverExplore, hardcoverFeaturedLists, hardcoverGenre, hardcoverSubject } from "@/lib/server/hardcover.ts";
import { json, problem } from "@/lib/server/http.ts";
import { ownedBookKeys } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (signed.reader.managed) return problem(403, "Discover is unavailable for this reader.", "feature_off");
  const settings = hardcoverSettings();
  if (!settings) return problem(404, "Discover is unavailable.", "suggestions_disabled");

  const params = new URL(request.url).searchParams;
  const format = browseFormat(params.get("format"));
  const owned = ownedBookKeys(signed.reader.sources);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
  try {
    if (params.has("explore")) {
      const filters = exploreFrom(params);
      const rawPage = params.get("page") ?? "1";
      const page = Number(rawPage);
      if (!filters || !/^[1-9]\d?$/.test(rawPage) || page > EXPLORE_PAGE_LIMIT) {
        return problem(400, "Choose valid Explore filters.");
      }
      return json(await hardcoverExplore(settings, filters, page, owned));
    }
    if (params.has("audiobooks")) return json(await hardcoverAudiobooks(settings, signal));
    if (params.has("home")) return json(await hardcoverDiscovery(settings, owned, DISCOVER_PREVIEW_LIMIT, format));
    if (params.has("genre")) {
      const genre = discoverGenre(params.get("genre"));
      if (!genre) return problem(400, "Choose a listed genre.");
      return json(await hardcoverGenre(settings, genre, owned, params.get("hideOwned") === "yes", format));
    }
    if (params.has("featuredLists")) return json(await hardcoverFeaturedLists(settings, signal));
    const rawPage = params.get("page") ?? "1";
    const page = /^[1-9]\d?$/.test(rawPage) ? Number(rawPage) : 0;
    if (params.has("collections")) {
      const kind = collectionKind(params.get("collections"));
      if (!kind || !page || page > DISCOVER_PAGE_LIMIT) return problem(400, "Choose a valid collections page.");
      return json(await hardcoverCollections(settings, kind, page, signal));
    }
    if (params.has("collection") || params.has("featured")) {
      const legacy = params.has("featured");
      const kind = legacy ? "list" : collectionKind(params.get("collection"));
      const id = legacy ? NPR_LIST_ID : catalogId(params.get("id"));
      if (!kind || !id || !page || page > DISCOVER_PAGE_LIMIT) return problem(400, "Choose a valid collection page.");
      const collection = await hardcoverCollection(settings, kind, id, page, owned, signal);
      return collection ? json(collection) : problem(404, "This collection is no longer publicly available on Hardcover.");
    }
    if (params.has("book")) {
      const id = catalogId(params.get("book"));
      if (!id) return problem(400, "Choose a valid catalog book.");
      const book = await hardcoverBook(settings, id, owned, signal);
      return book ? json(book) : problem(404, "This book could not be found on Hardcover.");
    }
    const feed = discoverFeed(params.get("feed"));
    if (feed) return json(await hardcoverBrowse(settings, feed, owned, format));
    const kind = discoverKind(params.get("kind"));
    if (params.has("id") && (kind === "author" || kind === "series")) {
      const id = catalogId(params.get("id"));
      if (!id) return problem(400, "Choose a valid author or series.");
      const subject = await hardcoverSubject(settings, kind, id, owned, signal);
      return subject ? json(subject) : problem(404, "This author or series could not be found on Hardcover.");
    }
    const query = discoverQuery(params.get("q"));
    if (!kind || !query || !page || page > DISCOVER_PAGE_LIMIT) return problem(400, "Choose a valid catalog search.");
    return json(await hardcoverCatalogSearch(settings, kind, query, page, owned, signal));
  } catch {
    return problem(424, "Couldn’t reach the Hardcover catalog. Try again shortly.", "hardcover_unavailable");
  }
}
