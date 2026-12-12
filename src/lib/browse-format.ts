export const BROWSE_FORMATS = ["all", "ebook", "audio"] as const;
export type BrowseFormat = typeof BROWSE_FORMATS[number];

export const FORMAT_LABELS: Record<BrowseFormat, string> = {
  all: "All",
  ebook: "Ebooks",
  audio: "Audiobooks",
};

export function browseFormat(value: string | null): BrowseFormat {
  return BROWSE_FORMATS.find((format) => format === value) ?? "all";
}
