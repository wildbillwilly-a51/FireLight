import "server-only";

import { parseHydraReleases, SEARCH_LIMIT, type ReleaseKind } from "../usenet.ts";
import type { BookSearchSettings } from "./config.ts";
import { readJson } from "./http.ts";

export async function fetchHydraReleases(
  settings: BookSearchSettings, query: string, signal: AbortSignal, limit = SEARCH_LIMIT, kind: ReleaseKind = "ebook",
) {
  const url = new URL("api", settings.hydra);
  url.search = new URLSearchParams({
    t: "search", cat: kind === "audiobook" ? "3030" : "7020,8010", o: "json", limit: String(limit), q: query, apikey: settings.hydraKey,
  }).toString();
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal });
  if (!response.ok) throw new Error("Hydra search unavailable");
  return parseHydraReleases(await readJson(response, 2 * 1024 * 1024), settings.hydra, kind);
}

async function checkHydra(settings: BookSearchSettings, signal: AbortSignal): Promise<string | null> {
  try {
    await fetchHydraReleases(settings, "FireLight connection check", signal, 1);
    return null;
  } catch {
    return "Couldn’t verify NZBHydra2. Check the address and API key.";
  }
}

async function checkSab(settings: BookSearchSettings, signal: AbortSignal): Promise<string | null> {
  try {
    // SABnzbd reports the key type through the auth endpoint. This never queues a job.
    const response = await fetch(new URL("api", settings.sab), {
      method: "POST",
      body: new URLSearchParams({ mode: "auth", key: settings.sabKey, output: "json" }),
      cache: "no-store", redirect: "error", signal,
    });
    if (response.ok) {
      const body = await readJson(response, 16 * 1024) as { auth?: unknown } | null;
      if (body?.auth === "nzbkey") return null;
      if (body?.auth === "apikey") return "Use the SABnzbd NZB key from Config → General.";
    }
  } catch {
    // The upstream error may contain connection details or a key.
  }
  return "Couldn’t verify SABnzbd. Check the address and NZB key.";
}

export async function checkBookSearchConnection(settings: BookSearchSettings, signal: AbortSignal): Promise<string | null> {
  const results = await Promise.all([checkHydra(settings, signal), checkSab(settings, signal)]);
  return results.filter(Boolean).join(" ") || null;
}
