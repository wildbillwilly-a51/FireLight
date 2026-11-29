// Reader display settings kept on this device (docs/product-spec.md "Display
// options": settings stay per device by default). The choices and values are
// the owner-approved ones from docs/mockups/Display.dc.html.

import type { ReadingMode } from "./anchor.ts";

export type ReadingTheme = "light" | "sepia" | "dark" | "black";
export type FontId = "literata" | "source" | "atkinson" | "lexend" | "public" | "dyslexic";
export type Spacing = "tight" | "normal" | "airy";
export type Margins = "narrow" | "normal" | "wide";

export type ReaderSettings = {
  mode: ReadingMode;
  size: number;
  /** null: follow the app's light or dark theme. */
  theme: ReadingTheme | null;
  font: FontId;
  spacing: Spacing;
  margins: Margins;
  justify: boolean;
  /** High contrast strengthens the text colour of each theme. */
  high: boolean;
  /**
   * Page mode on a wide landscape screen (desktop, tablet turned sideways):
   * two pages side by side like an open book, or one narrow page. Narrower
   * screens always show one page.
   */
  spread: boolean;
};

export const TEXT_SIZE = { min: 14, max: 28, default: 18 } as const;

export const THEMES: ReadonlyArray<{ id: ReadingTheme; label: string }> = [
  { id: "light", label: "Light" },
  { id: "sepia", label: "Sepia" },
  { id: "dark", label: "Dark" },
  { id: "black", label: "Black" },
];

/** Self-hosted fonts (public/fonts, SIL Open Font License). */
export const FONTS: ReadonlyArray<{ id: FontId; label: string; family: string; files: string[] }> = [
  {
    id: "literata",
    label: "Literata",
    family: `"Literata", Georgia, serif`,
    files: ["literata-latin-opsz-normal.woff2", "literata-latin-opsz-italic.woff2"],
  },
  {
    id: "source",
    label: "Source Serif",
    family: `"Source Serif 4", Georgia, serif`,
    files: ["source-serif-4-latin-wght-normal.woff2", "source-serif-4-latin-wght-italic.woff2"],
  },
  {
    id: "atkinson",
    label: "Atkinson",
    family: `"Atkinson Hyperlegible", system-ui, sans-serif`,
    files: [
      "atkinson-hyperlegible-latin-400-normal.woff2",
      "atkinson-hyperlegible-latin-400-italic.woff2",
      "atkinson-hyperlegible-latin-700-normal.woff2",
      "atkinson-hyperlegible-latin-700-italic.woff2",
    ],
  },
  { id: "lexend", label: "Lexend", family: `"Lexend", system-ui, sans-serif`, files: ["lexend-latin-wght-normal.woff2"] },
  { id: "public", label: "Public Sans", family: `"Public Sans", system-ui, sans-serif`, files: ["public-sans-latin-wght-normal.woff2"] },
  {
    id: "dyslexic",
    label: "OpenDyslexic",
    family: `"OpenDyslexic", system-ui, sans-serif`,
    files: ["opendyslexic-latin-400-normal.woff2", "opendyslexic-latin-400-italic.woff2", "opendyslexic-latin-700-normal.woff2"],
  },
];

export const SPACINGS: ReadonlyArray<{ id: Spacing; label: string; line: number }> = [
  { id: "tight", label: "Tight", line: 1.45 },
  { id: "normal", label: "Normal", line: 1.62 },
  { id: "airy", label: "Airy", line: 1.85 },
];

export const MARGINS: ReadonlyArray<{ id: Margins; label: string; px: number }> = [
  { id: "narrow", label: "Narrow", px: 16 },
  { id: "normal", label: "Normal", px: 28 },
  { id: "wide", label: "Wide", px: 44 },
];

export const DEFAULT_SETTINGS: ReaderSettings = {
  mode: "scroll",
  size: TEXT_SIZE.default,
  theme: null,
  font: "literata",
  spacing: "normal",
  margins: "normal",
  justify: true,
  high: false,
  spread: true,
};

const KEY = "firelight.reader";

function oneOf<T extends string>(value: unknown, options: ReadonlyArray<{ id: T }>, fallback: T): T {
  return options.some((option) => option.id === value) ? (value as T) : fallback;
}

/** Accepts anything (stored JSON may be old or damaged) and returns valid settings. */
export function normalizeSettings(raw: unknown): ReaderSettings {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const size =
    typeof value.size === "number" && Number.isFinite(value.size)
      ? Math.max(TEXT_SIZE.min, Math.min(TEXT_SIZE.max, Math.round(value.size)))
      : TEXT_SIZE.default;
  return {
    mode: value.mode === "pages" ? "pages" : "scroll",
    size,
    theme: THEMES.some((option) => option.id === value.theme) ? (value.theme as ReadingTheme) : null,
    font: oneOf(value.font, FONTS, DEFAULT_SETTINGS.font),
    spacing: oneOf(value.spacing, SPACINGS, DEFAULT_SETTINGS.spacing),
    margins: oneOf(value.margins, MARGINS, DEFAULT_SETTINGS.margins),
    justify: typeof value.justify === "boolean" ? value.justify : DEFAULT_SETTINGS.justify,
    high: value.high === true,
    spread: value.spread !== false,
  };
}

/** The reading theme shown: the reader's choice, or the app's light or dark. */
export function readingTheme(settings: ReaderSettings, app: "light" | "dark"): ReadingTheme {
  return settings.theme ?? app;
}

export function fontOf(settings: ReaderSettings) {
  return FONTS.find((font) => font.id === settings.font) ?? FONTS[0];
}

/**
 * Everything that changes where lines break. A change re-opens the view at
 * the reader's place; theme and contrast only recolour it.
 */
export function layoutKey(settings: ReaderSettings): string {
  return [settings.mode, settings.size, settings.font, settings.spacing, settings.margins, settings.justify ? "j" : "l"].join("-");
}

/** The reader's CSS variables for these settings. */
export function readerStyle(settings: ReaderSettings): Record<string, string> {
  return {
    "--read-size": `${settings.size}px`,
    "--read-leading": String(SPACINGS.find((item) => item.id === settings.spacing)?.line ?? 1.62),
    "--read-margin": `${MARGINS.find((item) => item.id === settings.margins)?.px ?? 28}px`,
    "--read-align": settings.justify ? "justify" : "left",
    "--font-prose": fontOf(settings).family,
  };
}

/** Screens wide enough for the one-or-two pages choice: landscape and at least 1000 px wide. */
export const SPREAD_QUERY = "(orientation: landscape) and (min-width: 1000px)";

export function readSettings(): ReaderSettings {
  try {
    return normalizeSettings(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function writeSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(normalizeSettings(settings)));
  } catch {
    // Settings still apply for this visit.
  }
}
