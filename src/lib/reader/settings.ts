// Reader display settings kept on this device (docs/product-spec.md "Display
// options": settings stay per device by default). The choices and values are
// based on the approved Display mockup and the options in docs/product-spec.md.

import type { ReadingMode } from "./anchor.ts";

export type ReadingTheme = "light" | "paper" | "sepia" | "sage" | "dark" | "black";
export type ReadingContrast = "standard" | "soft" | "high";
type ReadingWeight = "regular" | "medium";
export type FontId = "literata" | "source" | "atkinson" | "lexend" | "public" | "dyslexic";
export type Spacing = "tight" | "normal" | "airy";
export type Margins = "narrow" | "normal" | "wide";

export type ReaderSettings = {
  mode: ReadingMode;
  size: number;
  /** null: follow the app's light or dark theme. */
  theme: ReadingTheme | null;
  font: FontId;
  spacing: Spacing | number;
  margins: Margins;
  justify: boolean;
  contrast: ReadingContrast;
  textSoftness: number;
  weight: ReadingWeight;
  /**
   * Page mode on a wide landscape screen (desktop, tablet turned sideways):
   * two pages side by side like an open book, or one narrow page. Narrower
   * screens always show one page.
   */
  spread: boolean;
};

export const TEXT_SIZE = { min: 14, max: 40, default: 18 } as const;
export const LINE_SPACING = { min: 1.45, max: 1.85, step: 0.05 } as const;
export const MAX_TEXT_SOFTNESS = 5;

export const THEMES: ReadonlyArray<{ id: ReadingTheme; label: string }> = [
  { id: "light", label: "Light" },
  { id: "paper", label: "Paper" },
  { id: "sepia", label: "Sepia" },
  { id: "sage", label: "Sage" },
  { id: "dark", label: "Dark" },
  { id: "black", label: "Black" },
];

export const CONTRASTS = [
  { id: "soft", label: "Soft" },
  { id: "standard", label: "Standard" },
  { id: "high", label: "High" },
] as const satisfies ReadonlyArray<{ id: ReadingContrast; label: string }>;

export const READING_WEIGHTS = [
  { id: "regular", label: "Regular" },
  { id: "medium", label: "Medium" },
] as const satisfies ReadonlyArray<{ id: ReadingWeight; label: string }>;

/** Self-hosted fonts (public/fonts, SIL Open Font License). */
export const FONTS: ReadonlyArray<{ id: FontId; label: string; family: string; files: string[]; variableWeight?: true }> = [
  {
    id: "literata",
    variableWeight: true,
    label: "Literata",
    family: `"Literata", Georgia, serif`,
    files: ["literata-latin-opsz-normal.woff2", "literata-latin-opsz-italic.woff2"],
  },
  {
    id: "source",
    variableWeight: true,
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
  { id: "lexend", variableWeight: true, label: "Lexend", family: `"Lexend", system-ui, sans-serif`, files: ["lexend-latin-wght-normal.woff2"] },
  { id: "public", variableWeight: true, label: "Public Sans", family: `"Public Sans", system-ui, sans-serif`, files: ["public-sans-latin-wght-normal.woff2"] },
  {
    id: "dyslexic",
    label: "OpenDyslexic",
    family: `"OpenDyslexic", system-ui, sans-serif`,
    files: ["opendyslexic-latin-400-normal.woff2", "opendyslexic-latin-400-italic.woff2", "opendyslexic-latin-700-normal.woff2"],
  },
];

export const SPACINGS: ReadonlyArray<{ id: Spacing; label: string; line: number }> = [
  { id: "tight", label: "Tight", line: LINE_SPACING.min },
  { id: "normal", label: "Normal", line: 1.62 },
  { id: "airy", label: "Airy", line: LINE_SPACING.max },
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
  contrast: "standard",
  textSoftness: 0,
  weight: "regular",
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
    spacing: typeof value.spacing === "number" && Number.isFinite(value.spacing)
      ? Math.min(LINE_SPACING.max, Math.max(LINE_SPACING.min, Math.round(value.spacing * 100) / 100))
      : oneOf(value.spacing, SPACINGS, "normal"),
    margins: oneOf(value.margins, MARGINS, DEFAULT_SETTINGS.margins),
    justify: typeof value.justify === "boolean" ? value.justify : DEFAULT_SETTINGS.justify,
    contrast: oneOf(value.contrast, CONTRASTS, value.high === true ? "high" : "standard"),
    textSoftness: typeof value.textSoftness === "number" && Number.isFinite(value.textSoftness)
      ? Math.min(MAX_TEXT_SOFTNESS, Math.max(0, Math.round(value.textSoftness)))
      : 0,
    weight: oneOf(value.weight, READING_WEIGHTS, DEFAULT_SETTINGS.weight),
    spread: value.spread !== false,
  };
}

/** The reading theme shown: the reader's choice, or the app's light or dark. */
export function readingTheme(settings: ReaderSettings, app: "light" | "dark"): ReadingTheme {
  return settings.theme ?? app;
}

export function supportsSoftContrast(theme: ReadingTheme): boolean {
  return theme === "dark" || theme === "black";
}

export function readingContrast(settings: ReaderSettings, theme: ReadingTheme): ReadingContrast {
  return settings.contrast === "soft" && !supportsSoftContrast(theme) ? "standard" : settings.contrast;
}

export function fontOf(settings: ReaderSettings) {
  return FONTS.find((font) => font.id === settings.font) ?? FONTS[0];
}

function readingWeight(settings: ReaderSettings): number {
  return settings.weight === "medium" && fontOf(settings).variableWeight ? 450 : 400;
}

export function readingLineHeight(spacing: ReaderSettings["spacing"]): number {
  return typeof spacing === "number" ? spacing : (SPACINGS.find((item) => item.id === spacing)?.line ?? 1.62);
}

/**
 * Everything that changes where lines break. A change re-opens the view at
 * the reader's place; theme and contrast only recolour it.
 */
export function layoutKey(settings: ReaderSettings): string {
  return [settings.mode, settings.size, settings.font, readingWeight(settings), readingLineHeight(settings.spacing), settings.margins, settings.justify ? "j" : "l"].join("-");
}

/** The reader's CSS variables for these settings. */
export function readerStyle(settings: ReaderSettings): Record<string, string> {
  return {
    "--read-size": `${settings.size}px`,
    "--read-leading": String(readingLineHeight(settings.spacing)),
    "--read-margin": `${MARGINS.find((item) => item.id === settings.margins)?.px ?? 28}px`,
    "--read-align": settings.justify ? "justify" : "left",
    "--font-prose": fontOf(settings).family,
    "--read-weight": String(readingWeight(settings)),
    // At the 25% maximum, all combinations of theme and contrast still meet 4.5:1.
    ...(settings.textSoftness > 0 && {
      "--read-prose-text": `color-mix(in srgb, var(--read-text), var(--read-bg) ${settings.textSoftness * 5}%)`,
    }),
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
