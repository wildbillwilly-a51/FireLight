export const HARDCOVER_COVER_ORIGIN = "https://assets.hardcover.app";

export function hardcoverCoverUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1_200) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === HARDCOVER_COVER_ORIGIN && url.pathname !== "/" &&
        !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {
    // Some catalog records do not have a usable cover.
  }
  return undefined;
}
