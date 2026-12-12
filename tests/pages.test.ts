import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { END, minutesLeft, pageAt, pageNumbers, pagesFromExtent, step, swipeTurn, windowAround } from "../src/lib/reader/pages.ts";
import { DEFAULT_SETTINGS, FONTS, layoutKey, normalizeSettings, readerStyle, readingTheme, TEXT_SIZE } from "../src/lib/reader/settings.ts";

const STRIDE = 390; // a 330 px column plus a 60 px gap

test("a chapter's page count comes from how far its last line reaches", () => {
  assert.equal(pagesFromExtent(200, STRIDE), 1); // ends partway down page 1
  assert.equal(pagesFromExtent(330, STRIDE), 1); // fills page 1 exactly
  assert.equal(pagesFromExtent(390 + 10, STRIDE), 2); // a line on page 2
  assert.equal(pagesFromExtent(3 * 390 + 330, STRIDE), 4);
  assert.equal(pagesFromExtent(0, STRIDE), 1); // an empty chapter still has its page
  assert.equal(pagesFromExtent(500, 0), 1);
});

test("a point maps to the page whose column holds it", () => {
  assert.equal(pageAt(0, STRIDE, 5), 0);
  assert.equal(pageAt(329, STRIDE, 5), 0);
  assert.equal(pageAt(390, STRIDE, 5), 1);
  assert.equal(pageAt(389.5, STRIDE, 5), 1); // sub-pixel rounding at a column start
  assert.equal(pageAt(10_000, STRIDE, 5), 4);
  assert.equal(pageAt(-5, STRIDE, 5), 0);
});

test("turning pages crosses chapters and never shares a page between them", () => {
  const sequence = [1, 2, 3, END];
  const pages = new Map([
    [1, 3],
    [2, 1],
    [3, 2],
    [END, 1],
  ]);
  const of = (chapter: number) => pages.get(chapter);
  assert.deepEqual(step({ chapter: 1, page: 0 }, 1, sequence, of), { chapter: 1, page: 1 });
  // The last (possibly half-empty) page of chapter 1 is followed by chapter 2's first page.
  assert.deepEqual(step({ chapter: 1, page: 2 }, 1, sequence, of), { chapter: 2, page: 0 });
  assert.deepEqual(step({ chapter: 2, page: 0 }, 1, sequence, of), { chapter: 3, page: 0 });
  assert.deepEqual(step({ chapter: 3, page: 0 }, -1, sequence, of), { chapter: 2, page: 0 });
  assert.deepEqual(step({ chapter: 2, page: 0 }, -1, sequence, of), { chapter: 1, page: 2 });
  assert.deepEqual(step({ chapter: 3, page: 1 }, 1, sequence, of), { chapter: END, page: 0 });
  assert.equal(step({ chapter: END, page: 0 }, 1, sequence, of), null);
  assert.equal(step({ chapter: 1, page: 0 }, -1, sequence, of), null);
});

test("a turn into a chapter that is not laid out yet waits", () => {
  const of = (chapter: number) => (chapter === 1 ? 2 : undefined);
  assert.equal(step({ chapter: 1, page: 1 }, 1, [1, 2, END], of), null);
  assert.equal(step({ chapter: 5, page: 0 }, 1, [1, 2, END], of), null);
});

test("the layout window is the current chapter and one on each side", () => {
  const sequence = [1, 2, 3, 4, END];
  assert.deepEqual(windowAround(1, sequence), [1, 2]);
  assert.deepEqual(windowAround(3, sequence), [2, 3, 4]);
  assert.deepEqual(windowAround(4, sequence), [3, 4, END]);
  assert.deepEqual(windowAround(END, sequence), [4, END]);
  assert.deepEqual(windowAround(99, sequence), [1, 2]);
});

test("a swipe turns the page when it is long or quick enough", () => {
  assert.equal(swipeTurn(-120, 400, STRIDE), 1);
  assert.equal(swipeTurn(120, 400, STRIDE), -1);
  assert.equal(swipeTurn(-30, 60, STRIDE), 1); // a flick
  assert.equal(swipeTurn(-30, 400, STRIDE), 0); // a slow nudge springs back
  assert.equal(swipeTurn(-10, 5, STRIDE), 0); // too short to be a swipe
});

test("page numbers name both pages when two are side by side", () => {
  const view = (page: number, across: number, singles: number) => pageNumbers({ chapter: 1, page, pages: Math.ceil(singles / across), across, singles });
  assert.deepEqual(view(0, 1, 9), { shown: "1", total: 9 });
  assert.deepEqual(view(4, 1, 9), { shown: "5", total: 9 });
  assert.deepEqual(view(0, 2, 9), { shown: "1–2", total: 9 });
  assert.deepEqual(view(3, 2, 9), { shown: "7–8", total: 9 });
  // The last pair of an odd-length chapter has only its left page.
  assert.deepEqual(view(4, 2, 9), { shown: "9", total: 9 });
});

test("minutes left in a chapter", () => {
  assert.equal(minutesLeft(2300, 0), 10);
  assert.equal(minutesLeft(2300, 0.5), 5);
  assert.equal(minutesLeft(2300, 1), 0);
  assert.equal(minutesLeft(100, 0.5), 1);
});

test("stored reader settings are checked and clamped", () => {
  const pick = (raw: unknown) => {
    const { mode, size } = normalizeSettings(raw);
    return { mode, size };
  };
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(pick({ mode: "pages", size: 22 }), { mode: "pages", size: 22 });
  assert.deepEqual(pick({ mode: "sideways", size: 99 }), { mode: "scroll", size: TEXT_SIZE.max });
  assert.deepEqual(pick({ size: 3.4 }), { mode: "scroll", size: TEXT_SIZE.min });
  assert.deepEqual(pick({ size: "big" }), { mode: "scroll", size: TEXT_SIZE.default });
  // Phase 2 settings (mode and size only) keep working, with the new defaults.
  assert.deepEqual(normalizeSettings({ mode: "pages", size: 20 }), { ...DEFAULT_SETTINGS, mode: "pages", size: 20 });
  const chosen = { mode: "pages", size: 16, theme: "sepia", font: "dyslexic", spacing: "airy", margins: "wide", justify: false, high: true, spread: false };
  const { high, ...saved } = chosen;
  assert.deepEqual(normalizeSettings({ ...saved, high }), { ...DEFAULT_SETTINGS, ...saved, contrast: "high" });
  assert.equal(normalizeSettings({ contrast: "soft", high: true }).contrast, "soft");
  assert.equal(normalizeSettings({ weight: "medium" }).weight, "medium");
  // Two pages on wide screens unless the reader chose one; settings saved before the choice existed get two.
  assert.equal(normalizeSettings({ mode: "pages" }).spread, true);
  assert.equal(normalizeSettings({ spread: "no" }).spread, true);
  assert.deepEqual(
    normalizeSettings({ theme: "neon", font: "comic", spacing: "loose", margins: "huge", justify: "yes", high: 1 }),
    DEFAULT_SETTINGS,
  );
  assert.equal(normalizeSettings({ spacing: 1.734 }).spacing, 1.73);
  assert.equal(normalizeSettings({ spacing: 3 }).spacing, 1.85);
  assert.equal(normalizeSettings({ spacing: Infinity }).spacing, "normal");
  assert.equal(normalizeSettings({ textSoftness: 12 }).textSoftness, 5);
  assert.equal(normalizeSettings({ textSoftness: "3" }).textSoftness, 0);
});

test("display settings: theme follows the app until chosen; only layout changes re-open the view", () => {
  assert.equal(readingTheme(DEFAULT_SETTINGS, "dark"), "dark");
  assert.equal(readingTheme({ ...DEFAULT_SETTINGS, theme: "black" }, "light"), "black");
  const base = layoutKey(DEFAULT_SETTINGS);
  assert.equal(layoutKey({ ...DEFAULT_SETTINGS, theme: "sepia", contrast: "high" }), base);
  assert.equal(layoutKey({ ...DEFAULT_SETTINGS, theme: "paper", contrast: "soft" }), base);
  assert.equal(layoutKey({ ...DEFAULT_SETTINGS, textSoftness: 3 }), base);
  assert.equal(layoutKey({ ...DEFAULT_SETTINGS, spacing: 1.62 }), base);
  assert.equal(layoutKey({ ...DEFAULT_SETTINGS, font: "atkinson", weight: "medium" }), layoutKey({ ...DEFAULT_SETTINGS, font: "atkinson" }));
  for (const change of [{ size: 19 }, { font: "lexend" }, { spacing: "tight" }, { spacing: 1.67 }, { margins: "wide" }, { justify: false }, { mode: "pages" }, { weight: "medium" }] as const) {
    assert.notEqual(layoutKey({ ...DEFAULT_SETTINGS, ...change }), base, JSON.stringify(change));
  }
  const style = readerStyle({ ...DEFAULT_SETTINGS, spacing: "airy", margins: "narrow", justify: false, font: "source" });
  assert.equal(style["--read-leading"], "1.85");
  assert.equal(style["--read-margin"], "16px");
  assert.equal(style["--read-align"], "left");
  assert.match(style["--font-prose"], /Source Serif 4/);
  assert.equal(readerStyle({ ...DEFAULT_SETTINGS, weight: "medium" })["--read-weight"], "450");
  assert.equal(readerStyle({ ...DEFAULT_SETTINGS, spacing: 1.67 })["--read-leading"], "1.67");
  assert.equal(readerStyle(DEFAULT_SETTINGS)["--read-prose-text"], undefined);
  assert.equal(readerStyle({ ...DEFAULT_SETTINGS, textSoftness: 5 })["--read-prose-text"], "color-mix(in srgb, var(--read-text), var(--read-bg) 25%)");
  // Every font's files are in public/fonts.
  for (const font of FONTS) for (const file of font.files) assert.ok(existsSync(new URL(`../public/fonts/${file}`, import.meta.url)), file);
});

test("places start on a letter, and page breaks at the start of a word", async () => {
  const { visibleOffset, wordStart } = await import("../src/lib/reader/text-dom.ts");
  const text = "the harbor of- fice  Corwen";
  assert.equal(visibleOffset(text, 3), 4); // the space before "harbor"
  assert.equal(visibleOffset(text, 19), 21); // two spaces before "Corwen"
  assert.equal(visibleOffset(text, 5), 5);
  assert.equal(visibleOffset("end  ", 3), 3); // only spaces after: unchanged
  assert.equal(wordStart(text, 7), 4); // inside "harbor"
  assert.equal(wordStart(text, 4), 4);
  assert.equal(wordStart(text, 1), 0);
});
