export function matchesGenre(tags: unknown, genre: string): boolean {
  if (!Array.isArray(tags)) return false;
  const ranked = tags.filter((tag): tag is { tagSlug: string; count: number } =>
    typeof tag?.tagSlug === "string" && Number.isFinite(tag.count) && tag.count > 0,
  ).sort((a, b) => b.count - a.count);
  return ranked.slice(0, 2).some((tag) => tag.tagSlug === genre && tag.count >= 3 && tag.count * 3 >= ranked[0].count);
}
