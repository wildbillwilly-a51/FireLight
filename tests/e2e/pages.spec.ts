// Phase 2 acceptance checks (docs/build-plan.md "Page mode"): switching page to
// scroll to page lands on the same sentence at several text sizes, on phone,
// tablet and desktop screens; a chapter's last page is never shared with the
// next chapter; swipes, taps and keys turn pages; the place survives a reload.
// Also: rotating keeps the reader's line at the top of the page, and the one
// footer (both modes) opens a position slider that jumps through the book.
//
// These tests use The Glass Orchard so they never touch the places the
// phase 1 tests (reader.spec.ts) rely on.

import { expect, test, type Page } from "@playwright/test";

const SHOTS = "test-results/screens";
const BOOK = "The Glass Orchard";

test.beforeEach(({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[browser ${message.type()}] ${message.text()}`);
  });
});

/** The page shown: { chapter, page (from 1), pages } from the reader's data-page. */
async function pageNow(page: Page) {
  const value = (await page.locator(".fl-reader").getAttribute("data-page")) ?? "";
  const [chapter, at, pages] = value.split(":").map(Number);
  return { chapter, page: at, pages };
}

async function openInPages(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${BOOK},`) }).first().click();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "pages");
  // Earlier tests may have saved a place in this book: it opens there.
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
}

/** Turns back to the first page of the book. */
async function goToStart(page: Page) {
  for (let turn = 0; turn < 80; turn += 1) {
    const now = await pageNow(page);
    if (now.chapter === 1 && now.page === 1) break;
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(60);
  }
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^1:1:\d+$/);
}

/** The saved place: "chapter:paragraph:offset". */
function place(page: Page) {
  return page.locator(".fl-reader").getAttribute("data-place");
}

/**
 * Whether the place's character is drawn in the visible page or scroll area.
 * In page mode with one page it must also be on the page's first line (unless it is the
 * chapter's start, under its heading), and a continued paragraph's line must
 * start at the page's left edge, not indented.
 */
async function placeShown(page: Page): Promise<string> {
  return page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".fl-reader");
    const [chapter, paragraph, offset] = (reader?.dataset.place ?? "").split(":").map(Number);
    const frame = document.querySelector<HTMLElement>(".fl-page-frame");
    const scope = frame ?? document;
    const element = scope.querySelector<HTMLElement>(`[data-c="${chapter}"][data-p="${paragraph}"]`);
    if (!element) return `no element for ${chapter}:${paragraph}`;
    // The box of one character. A letter just after a hyphenation break also
    // reports a box at the end of the line before: the letter's own comes last.
    const boxOf = (at: number): DOMRect | undefined => {
      let left = at;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (left < node.data.length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          const rects = [...range.getClientRects()];
          return rects.findLast((item) => item.width > 0) ?? rects[0];
        }
        left -= node.data.length;
      }
      return undefined;
    };
    // A space where a line wraps has no place of its own: measure the next letter.
    const text = element.textContent ?? "";
    let letter = offset;
    while (letter < text.length - 1 && /\s/.test(text[letter])) letter += 1;
    const rect = boxOf(letter) ?? element.getClientRects()[0];
    if (!rect) return "no box";
    const area = (frame ?? document.querySelector(".fl-reader-scroll")!).getBoundingClientRect();
    const visible = rect.left >= area.left - 1 && rect.right <= area.right + 1 && rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
    const where = `${chapter}:${paragraph}:${offset} at ${Math.round(rect.left - area.left)},${Math.round(rect.top - area.top)}`;
    if (!visible) return `not visible: ${where} in ${Math.round(area.width)}x${Math.round(area.height)}`;
    if (!frame) return "ok";
    // Two pages side by side: the line is somewhere on them, not always at the
    // top (moving it to the top of the right page would leave a gap on the left).
    if (frame.closest(".fl-pages")?.getAttribute("data-columns") === "2") return "ok";
    const chapterStart = offset === 0 && element.closest("section")?.querySelector("[data-p]") === element;
    if (chapterStart) return "ok";
    const line = parseFloat(getComputedStyle(element).lineHeight);
    if (rect.top - area.top >= line * 0.75) return `not on the first line: ${where}, line ${line}`;
    // A continued paragraph's first line on the page starts at the left edge,
    // not indented: with its whole first word, or (on a page reached by
    // turning) with the rest of a word hyphenated on the page before.
    let word = letter;
    while (word > 0 && !/\s/.test(text[word - 1])) word -= 1;
    if (word > 0) {
      const track = document.querySelector<HTMLElement>(".fl-page-track")!;
      const left = area.left + parseFloat(track.style.getPropertyValue("--page-gap")) / 2;
      const start = boxOf(word);
      const atEdge = (box: DOMRect | undefined) => Boolean(box) && Math.abs(box!.left - left) <= 2;
      if (!atEdge(start) && !atEdge(rect)) return `not at the left edge: ${where}, word at ${start ? Math.round(start.left - area.left) : "?"}, edge ${Math.round(left - area.left)}`;
    }
    return "ok";
  });
}

async function showControls(page: Page) {
  if (await page.locator(".fl-position-panel").isVisible()) return;
  await page.getByRole("button", { name: "Show or hide reading controls" }).click();
  await expect(page.locator(".fl-position-panel")).toBeVisible();
  await expect(page.locator(".fl-reader-top")).toBeVisible();
}

const SCREENS = [
  { name: "phone", use: {} },
  { name: "tablet", use: { viewport: { width: 820, height: 1180 } } },
  { name: "desktop", use: { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 } },
];

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    test.use(screen.use);

    test(`page to scroll to page keeps the same sentence at several text sizes (${screen.name})`, async ({ page }) => {
      await openInPages(page);
      // Opening from scroll mode puts the reader's line at the top of the page.
      await expect.poll(() => placeShown(page)).toBe("ok");
      // Read a few pages in.
      for (let turn = 0; turn < 3; turn += 1) await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(400);
      const where = await place(page);
      expect(where).toMatch(/^\d+:\d+:\d+$/);
      expect(await placeShown(page)).toBe("ok");
      await page.screenshot({ path: `${SHOTS}/pages-${screen.name}.png` });

      // Pages → scroll → pages at the starting size.
      await page.getByRole("button", { name: "Switch to scroll" }).click();
      await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "scroll");
      await expect.poll(() => placeShown(page)).toBe("ok");
      expect(await place(page)).toBe(where);
      // No notice to dismiss after switching (owner's request): the line is just there.
      await expect(page.locator(".fl-reader [role='status']")).toHaveCount(0);
      await page.getByRole("button", { name: "Switch to pages" }).click();
      await expect.poll(() => placeShown(page)).toBe("ok");
      expect(await place(page)).toBe(where);

      // Larger and smaller text: the same sentence stays on screen in both modes.
      for (const clicks of [{ button: "Larger text", times: 6 }, { button: "Smaller text", times: 10 }]) {
        await showControls(page);
        await page.getByRole("button", { name: "Display settings" }).click();
        for (let index = 0; index < clicks.times; index += 1) await page.getByRole("button", { name: clicks.button }).click();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: "Display settings" })).toBeHidden();
        await expect.poll(() => placeShown(page)).toBe("ok");
        expect(await place(page)).toBe(where);
        await page.getByRole("button", { name: "Switch to scroll" }).click();
        await expect.poll(() => placeShown(page)).toBe("ok");
        await page.getByRole("button", { name: "Switch to pages" }).click();
        await expect.poll(() => placeShown(page)).toBe("ok");
        expect(await place(page)).toBe(where);
      }
    });
  });
}

test("turning the phone keeps the reader's line at the top of the page", async ({ page }) => {
  await openInPages(page);
  for (let turn = 0; turn < 2; turn += 1) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(400);
  const where = await place(page);
  expect(await placeShown(page)).toBe("ok");

  for (const viewport of [
    { width: 844, height: 390 },
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => placeShown(page)).toBe("ok");
    expect(await place(page)).toBe(where);
  }
  await page.screenshot({ path: `${SHOTS}/pages-landscape.png` });
  // Turning on and back again from a rotated page reads on normally.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(400);
  expect(await placeShown(page)).toBe("ok");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => placeShown(page)).toBe("ok");
});

test("a chapter's last page is never shared with the next chapter", async ({ page }) => {
  await openInPages(page);
  await goToStart(page);
  const { pages } = await pageNow(page);
  for (let turn = 1; turn < pages; turn += 1) await page.keyboard.press("ArrowRight");
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", `1:${pages}:${pages}`);
  await page.waitForTimeout(400);

  const shares = () =>
    page.evaluate(() => {
      const frame = document.querySelector(".fl-page-frame")!.getBoundingClientRect();
      const shown = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)].some((element) =>
          [...element.getClientRects()].some((rect) => rect.right > frame.left + 1 && rect.left < frame.right - 1 && rect.width > 0),
        );
      return { one: shown('[data-strip="1"] [data-p]'), two: shown('[data-strip="2"] [data-p], [data-strip="2"] .fl-chapter-head') };
    });
  expect(await shares()).toEqual({ one: true, two: false });
  await page.screenshot({ path: `${SHOTS}/pages-chapter-end.png` });

  // A swipe to the left turns to the next chapter's first page.
  const box = (await page.locator(".fl-page-frame").boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.8, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^2:1:/);
  await page.waitForTimeout(400);
  expect(await shares()).toEqual({ one: false, two: true });
  await expect(page.locator('[data-strip="2"] .fl-chapter-head')).toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/pages-chapter-start.png` });

  // A tap on the left goes back to the half-empty last page of chapter 1.
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", `1:${pages}:${pages}`);
  // A tap on the right goes forward again.
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^2:1:/);

  // An arrow key after a mouse tap draws no focus ring on the tapped zone.
  await page.keyboard.press("ArrowRight");
  expect(await page.locator(".fl-page-zones button:focus").count()).toBe(0);

  // Page mode and the place survive a reload.
  await page.waitForTimeout(800);
  const where = await place(page);
  await page.reload();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "pages");
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^2:\d+:/);
  expect(await place(page)).toBe(where);
  await expect.poll(() => placeShown(page)).toBe("ok");
});

test("one footer in both modes opens a position slider that jumps through the book", async ({ page }) => {
  await openInPages(page);
  await goToStart(page);
  const footer = page.locator(".fl-reader-bottom");

  // The same footer as scroll mode, with the switch the other way.
  await expect(footer.getByRole("button", { name: "Library" })).toBeVisible();
  await expect(footer.getByRole("button", { name: "Switch to scroll" })).toBeVisible();
  // Page view shows the page too; the label fits beside the buttons on a phone.
  const label = footer.getByRole("button", { name: "Reading position" });
  await expect(label).toHaveText(/^Ch 1 · 1\/\d+ · \d+%$/);
  expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  // A tap on the footer opens the panel; another closes it.
  await footer.getByRole("button", { name: "Reading position" }).click();
  await expect(page.locator(".fl-position-panel")).toBeVisible();
  await expect(page.locator(".fl-position-panel")).toContainText(/Chapter 1 · 1 of \d+/);
  await page.screenshot({ path: `${SHOTS}/pages-controls.png` });
  await footer.getByRole("button", { name: "Reading position" }).click();
  await expect(page.locator(".fl-position-panel")).toHaveCount(0);

  // The middle of the page opens it too. Drag the slider: a bubble names the
  // chapter under the thumb, and letting go opens the book there.
  await page.getByRole("button", { name: "Show or hide reading controls" }).click();
  const slider = page.getByRole("slider", { name: "Position in book" });
  await expect(slider).toBeVisible();
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, y, { steps: 6 });
  await expect(page.locator(".fl-slider-pop")).toContainText(/Chapter \d+/);
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 6 });
  const bubble = (await page.locator(".fl-slider-pop strong").textContent())!;
  await page.screenshot({ path: `${SHOTS}/pages-slider.png` });
  await page.mouse.up();
  const chapter = Number(/Chapter (\d+)/.exec(bubble)![1]);
  expect(chapter).toBeGreaterThan(1);
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", new RegExp(`^${chapter}:`));
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", new RegExp(`^${chapter}:`));
  await expect.poll(() => placeShown(page)).toBe("ok");
  // Dragging never selects text.
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");

  // Keys move it too, and the place is saved: it survives a reload.
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^1:/);
  await slider.focus();
  await page.keyboard.press("End");
  await expect(page.locator(".fl-reader")).not.toHaveAttribute("data-place", /^1:/);
  const where = await place(page);
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "pages");
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", where!);

  // Scroll mode: the same footer and the same slider.
  await page.getByRole("button", { name: "Switch to scroll" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "scroll");
  await expect(footer.getByRole("button", { name: "Switch to pages" })).toBeVisible();
  // Scroll view: the chapter and percentage only.
  await expect(footer.getByRole("button", { name: "Reading position" })).toHaveText(/^Chapter \d+ · \d+%$/);
  await footer.getByRole("button", { name: "Reading position" }).click();
  await expect(slider).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/scroll-controls.png` });
  const scrollBox = (await slider.boundingBox())!;
  await page.mouse.click(scrollBox.x + scrollBox.width * 0.02, scrollBox.y + scrollBox.height / 2);
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^1:/);
  await expect.poll(() => placeShown(page)).toBe("ok");
});

// Wide screens (owner, 2026-11-14): in landscape on a tablet or desktop the
// footer offers "One page" (the narrow single page) or "Two pages" side by
// side like an open book. Narrower or portrait screens always show one page.
test.describe("wide landscape screen", () => {
  test.use({ viewport: { width: 1366, height: 1024 } });

  /** Which halves of the frame show text: [left, right]. */
  const halvesWithText = (page: Page) =>
    page.evaluate(() => {
      const frame = document.querySelector(".fl-page-frame")!.getBoundingClientRect();
      const middle = frame.left + frame.width / 2;
      const rects = [...document.querySelectorAll<HTMLElement>(".fl-page-track [data-p]")].flatMap((element) => [...element.getClientRects()]);
      const shown = rects.filter((rect) => rect.width > 0 && rect.right > frame.left + 1 && rect.left < frame.right - 1);
      return [shown.some((rect) => rect.right <= middle + 1), shown.some((rect) => rect.left >= middle - 1)];
    });

  test("offers one or two pages and keeps the place when switching", async ({ page }) => {
    await openInPages(page);
    await goToStart(page);
    const footer = page.locator(".fl-reader-bottom");
    const one = footer.getByRole("button", { name: "One page" });
    const two = footer.getByRole("button", { name: "Two pages" });

    // Two pages by default on a wide landscape screen.
    await expect(two).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "2");
    await page.waitForTimeout(300);
    expect(await halvesWithText(page)).toEqual([true, true]);
    // The chapter starts on the left-hand page.
    const head = (await page.locator('[data-strip="1"] .fl-chapter-head').boundingBox())!;
    const frame = (await page.locator(".fl-page-frame").boundingBox())!;
    expect(head.x + head.width).toBeLessThanOrEqual(frame.x + frame.width / 2);
    // The footer names both pages showing.
    await expect(footer.getByRole("button", { name: "Reading position" })).toHaveText(/^Ch 1 · 1–2\/\d+ · \d+%$/);
    await page.screenshot({ path: `${SHOTS}/pages-two.png` });

    // Read on, then switch to one page and back: the place stays on screen.
    for (let turn = 0; turn < 2; turn += 1) await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(400);
    const where = await place(page);
    expect(await placeShown(page)).toBe("ok");
    await one.click();
    await expect(one).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "1");
    await expect.poll(() => placeShown(page)).toBe("ok");
    expect(await place(page)).toBe(where);
    await page.screenshot({ path: `${SHOTS}/pages-one-wide.png` });
    await two.click();
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "2");
    await expect.poll(() => placeShown(page)).toBe("ok");
    expect(await place(page)).toBe(where);

    // The choice is kept on this device.
    await one.click();
    await page.reload();
    await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "pages");
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "1");
    await expect(footer.getByRole("button", { name: "One page" })).toHaveAttribute("aria-pressed", "true");
    await footer.getByRole("button", { name: "Two pages" }).click();

    // Turned to portrait: one page, no choice offered, the same place.
    await page.setViewportSize({ width: 1024, height: 1366 });
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "1");
    await expect(footer.getByRole("group", { name: "Pages on screen" })).toHaveCount(0);
    await expect.poll(() => placeShown(page)).toBe("ok");
    expect(await place(page)).toBe(where);
    // And back to landscape: two pages again.
    await page.setViewportSize({ width: 1366, height: 1024 });
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "2");
    await expect.poll(() => placeShown(page)).toBe("ok");
    expect(await place(page)).toBe(where);

    // Scroll mode has no page choice.
    await page.getByRole("button", { name: "Switch to scroll" }).click();
    await expect(footer.getByRole("group", { name: "Pages on screen" })).toHaveCount(0);
  });

  test("a phone turned sideways keeps one page", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openInPages(page);
    await expect(page.locator(".fl-pages")).toHaveAttribute("data-columns", "1");
    await expect(page.locator(".fl-reader-bottom").getByRole("group", { name: "Pages on screen" })).toHaveCount(0);
  });
});

// iPhone Home Screen app (iOS 26 and later): the page's box can stop short of
// the screen by about the status bar's height, and iOS keeps that strip below
// the page (src/lib/home-screen-gap.ts). Simulated here: a Home Screen app
// (navigator.standalone) whose 873 pt box sits on a 932 pt screen.
test.describe("iPhone Home Screen app with a short page box", () => {
  test.use({ viewport: { width: 430, height: 873 }, screen: { width: 430, height: 932 } });

  test("the footer does not add the home-bar space again, and the strip matches the book", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true, configurable: true }));
    await openInPages(page);
    const root = page.locator("html");
    const footer = page.locator(".fl-reader-bottom");
    await expect.poll(() => root.evaluate((element) => element.style.getPropertyValue("--fl-vp-gap"))).toBe("59px");
    // Designed space below the row is 14 px plus the home-bar inset (0 in this
    // browser); the 59 px strip already exceeds it, so the footer adds none.
    await expect(footer).toHaveCSS("padding-bottom", "0px");
    const row = (await page.locator(".fl-reader-bottom-row").boundingBox())!;
    expect(Math.round(row.y + row.height)).toBe(873);
    await page.screenshot({ path: `${SHOTS}/home-screen-gap.png` });
    await footer.getByRole("button", { name: "Reading position" }).click();
    await expect(page.locator(".fl-position-panel")).toBeVisible();
    await expect(footer).toHaveCSS("padding-bottom", "0px");
    await page.screenshot({ path: `${SHOTS}/home-screen-gap-controls.png` });

    // The page behind the reader is the reading colour, and the library's again after.
    const readerColour = await page.locator(".fl-reader").evaluate((element) => getComputedStyle(element).backgroundColor);
    await expect(root).toHaveCSS("background-color", readerColour);
    await footer.getByRole("button", { name: "Library" }).click();
    await expect(page.locator(".fl-reader")).toHaveCount(0);
    expect(await root.getAttribute("data-reading-theme")).toBeNull();
  });

  test("a browser tab of the same size keeps the designed spacing", async ({ page }) => {
    await openInPages(page);
    expect(await page.locator("html").evaluate((element) => element.style.getPropertyValue("--fl-vp-gap"))).toBe("");
    await expect(page.locator(".fl-reader-bottom")).toHaveCSS("padding-bottom", "14px");
  });
});
