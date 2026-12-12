// Phase 3 acceptance checks (docs/build-plan.md "Reader controls"): the display
// menu changes the page live and keeps the place; bookmarks are added,
// listed, jumped to and removed, and sync to another device; the other-device
// prompt appears only for a newer, different place and "Stay here" holds until
// that device moves again; downloads can be removed per series and all at once.
//
// This file runs after reader.spec.ts and pages.spec.ts (alphabetical order)
// and uses The Lantern Road, so the places those tests rely on are untouched.

import { devices, expect, test, type Browser, type Page } from "@playwright/test";
import { TEXT_SIZE } from "../../src/lib/reader/settings.ts";
import { showReadingControls as showControls } from "./reader-controls.ts";

const SHOTS = "test-results/screens";
const BOOK = "The Lantern Road";

test.beforeEach(({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[browser ${message.type()}] ${message.text()}`);
  });
});

/** A second device: its own browser storage, so its own device id and places. */
async function otherDevice(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    ...devices["Pixel 7"],
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    colorScheme: "dark",
    baseURL: "http://127.0.0.1:3200",
    serviceWorkers: "allow",
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[other device ${message.type()}] ${message.text()}`);
  });
  return page;
}

async function openBook(page: Page) {
  await page.goto("/");
  // The Lantern Road has two books, so its tile opens the collection first.
  await page.getByRole("button", { name: new RegExp(`^${BOOK},`) }).first().click();
  await expect(page.locator(".fl-collection-title")).toHaveText(BOOK);
  await page.getByRole("button", { name: new RegExp(`^${BOOK},`) }).first().click();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^\d+:\d+:\d+$/);
}

function place(page: Page) {
  return page.locator(".fl-reader").getAttribute("data-place");
}

/** Waits for the next upload of places or bookmarks to the server. */
function nextUpload(page: Page) {
  return page.waitForResponse((response) => response.url().endsWith("/api/sync") && response.request().method() === "POST", {
    timeout: 20_000,
  });
}

/** Asks the app to sync now, as returning to it or reconnecting does. */
async function syncNow(page: Page) {
  const done = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 20_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await done;
}

async function jumpToChapter(page: Page, chapter: number) {
  await showControls(page);
  await page.getByRole("button", { name: "Contents and bookmarks" }).click();
  const sheet = page.getByRole("dialog", { name: "Contents and bookmarks" });
  await expect(sheet).toBeVisible();
  await sheet.locator(".fl-contents-row").nth(chapter - 1).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", new RegExp(`^${chapter}:`));
}

test("the display menu changes the page live and keeps the reader's place", async ({ page }) => {
  await openBook(page);
  await showControls(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
  for (let turn = 0; turn < 3; turn += 1) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(400);
  const where = await place(page);
  const reader = page.locator(".fl-reader");
  const track = page.locator(".fl-page-track");

  await showControls(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  const menu = page.getByRole("dialog", { name: "Display settings" });
  await expect(menu).toBeVisible();
  // A small menu under "Aa" (owner, 2026-11-13), not a sheet across the page.
  const box = (await menu.boundingBox())!;
  const screen = page.viewportSize()!;
  expect(box.width).toBeLessThanOrEqual(300);
  expect(box.height).toBeLessThan(screen.height * 0.45);
  await page.screenshot({ path: `${SHOTS}/menu-display.png` });

  await menu.getByRole("button", { name: "Sepia theme" }).click();
  await expect(reader).toHaveAttribute("data-reading-theme", "sepia");
  await expect(menu).toHaveCSS("background-color", "rgb(244, 235, 217)");
  await expect(page.locator(".fl-reader-top")).toHaveCSS("background-color", "rgb(244, 235, 217)");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const contrast = menu.getByRole("group", { name: "Contrast" });
  await expect(contrast.getByRole("button", { name: "Soft" })).toHaveCount(0);
  await contrast.getByRole("button", { name: "High" }).click();
  await expect(reader).toHaveAttribute("data-contrast", "high");
  for (let step = 0; step < 4; step += 1) await menu.getByRole("button", { name: "Larger text" }).click();
  await expect(menu.getByLabel("Text size")).toHaveText("22");
  await expect.poll(() => track.evaluate((element) => getComputedStyle(element).fontSize)).toBe("22px");

  // Font, weight, spacing, margins and justify are under "More options".
  await expect(menu.getByRole("button", { name: "Lexend font" })).toHaveCount(0);
  await menu.getByRole("button", { name: "More options" }).click();
  await menu.getByRole("group", { name: "Text weight" }).getByRole("button", { name: "Medium" }).click();
  await expect(track).toHaveCSS("font-weight", "450");
  await expect(reader).toHaveAttribute("data-place", where!);
  await menu.getByRole("button", { name: "Lexend font" }).click();
  await expect.poll(() => track.evaluate((element) => getComputedStyle(element).fontFamily)).toContain("Lexend");
  expect(await page.evaluate(() => document.fonts.check("1em Lexend"))).toBe(true);
  await menu.getByRole("button", { name: "Airy line spacing" }).click();
  await menu.getByRole("button", { name: "Wide margins" }).click();
  await menu.getByRole("switch", { name: "Justify text" }).click();
  await expect(track).toHaveCSS("text-align", "left");
  // Every change re-laid the page out at the same place.
  expect(await place(page)).toBe(where);
  await page.screenshot({ path: `${SHOTS}/menu-display-more.png` });

  // The view switch in the menu keeps it open and the place too.
  await menu.getByRole("button", { name: "Scroll" }).click();
  await expect(reader).toHaveAttribute("data-mode", "scroll");
  await menu.getByRole("button", { name: "Pages" }).click();
  await expect(reader).toHaveAttribute("data-mode", "pages");
  expect(await place(page)).toBe(where);

  // A tap outside closes it without turning the page.
  await page.mouse.click(30, screen.height / 2);
  await expect(menu).toBeHidden();
  expect(await place(page)).toBe(where);

  // The choices stay on this device.
  await page.reload();
  await expect(reader).toHaveAttribute("data-reading-theme", "sepia");
  await expect(reader).toHaveAttribute("data-contrast", "high");
  await expect(reader).toHaveAttribute("data-mode", "pages");
  await expect(reader).toHaveAttribute("data-place", where!);
  await expect.poll(() => track.evaluate((element) => getComputedStyle(element).fontFamily)).toContain("Lexend");
  await expect(track).toHaveCSS("font-weight", "450");
});

test("large type, fine spacing and softened prose work in the reader", async ({ page }) => {
  await page.addInitScript((size) => {
    if (!localStorage.getItem("firelight.reader")) {
      localStorage.setItem("firelight.reader", JSON.stringify({ size, mode: "pages", theme: "sepia" }));
    }
  }, TEXT_SIZE.max - 1);
  await openBook(page);
  const reader = page.locator(".fl-reader");
  const track = page.locator(".fl-page-track");
  const trigger = page.getByRole("button", { name: "Display settings" });
  const menu = page.getByRole("dialog", { name: "Display settings" });
  await expect(reader).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const previousPage = await reader.getAttribute("data-page");
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(reader).not.toHaveAttribute("data-page", previousPage!);
  await expect(track).toHaveCSS("transition-duration", "0s");
  const where = await place(page);

  await showControls(page);
  await trigger.click();
  const larger = menu.getByRole("button", { name: "Larger text" });
  await larger.click();
  await expect(larger).toBeDisabled();
  await expect(track).toHaveCSS("font-size", `${TEXT_SIZE.max}px`);
  await menu.getByRole("button", { name: "More options" }).click();
  await menu.getByRole("button", { name: "Increase line spacing" }).click();
  await expect(menu.getByLabel("Line height")).toHaveText("1.67");
  await expect(track).toHaveCSS("line-height", "66.8px");
  await expect(reader).toHaveAttribute("data-place", where!);

  const paginated = await track.elementHandle();
  const originalProse = await track.evaluate((element) => getComputedStyle(element).color);
  const controlsColor = await menu.evaluate((element) => getComputedStyle(element).color);
  const softer = menu.getByRole("button", { name: "More text softness" });
  for (let step = 0; step < 5; step += 1) await softer.click();
  await expect(softer).toBeDisabled();
  await expect(track).not.toHaveCSS("color", originalProse);
  await expect(menu).toHaveCSS("color", controlsColor);
  expect(await paginated!.evaluate((element) => element.isConnected)).toBe(true);
  const contrast = await track.evaluate((element) => {
    const canvas = document.createElement("canvas");
    const pixel = canvas.getContext("2d")!;
    const luminance = (color: string) => {
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      const [red, green, blue] = pixel.getImageData(0, 0, 1, 1).data;
      const linear = (channel: number) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
    };
    const foreground = luminance(getComputedStyle(element).color);
    const background = luminance(getComputedStyle(element.closest(".fl-reader")!).backgroundColor);
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: `${SHOTS}/display-reading-adjustments.png` });

  await page.mouse.click(30, page.viewportSize()!.height / 2);
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(reader).toHaveAttribute("data-place", where!);
  await page.reload();
  await expect(track).toHaveCSS("font-size", `${TEXT_SIZE.max}px`);
  await expect(track).toHaveCSS("line-height", "66.8px");
  await expect(track).not.toHaveCSS("color", originalProse);
  await showControls(page);
  await trigger.click();
  await menu.getByRole("button", { name: "More options" }).click();
  await expect(menu.getByLabel("Text softness level")).toHaveText("5");
  const reset = menu.getByRole("button", { name: "Reset text softness" });
  await reset.focus();
  await reset.press("Enter");
  await expect(reset).toBeFocused();
  await expect(track).toHaveCSS("color", originalProse);
  await menu.getByRole("button", { name: "Close display settings" }).click();
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(reader).toHaveAttribute("data-place", where!);
});

test("light and dark in the reader are the library's light/dark button", async ({ page }) => {
  const html = page.locator("html");
  const reader = page.locator(".fl-reader");
  await openBook(page);
  await expect(html).toHaveAttribute("data-theme", "dark");
  await showControls(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  const menu = page.getByRole("dialog", { name: "Display settings" });
  await menu.getByRole("button", { name: "Light theme" }).click();
  await expect(reader).toHaveAttribute("data-reading-theme", "light");
  await expect(html).toHaveAttribute("data-theme", "light");

  await menu.getByRole("button", { name: "Black theme" }).click();
  await expect(reader).toHaveAttribute("data-reading-theme", "black");
  await expect(menu).toHaveCSS("background-color", "rgb(16, 16, 15)");
  await expect(page.locator(".fl-reader-top")).toHaveCSS("background-color", "rgb(16, 16, 15)");
  await expect(html).toHaveAttribute("data-theme", "light");
  await menu.getByRole("group", { name: "Contrast" }).getByRole("button", { name: "Soft" }).click();
  await expect(reader).toHaveCSS("color", "rgb(177, 171, 162)");
  await menu.getByRole("button", { name: "Close display settings" }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole("button", { name: "Display settings" })).toBeFocused();

  // The library shows light too, and its button still switches both.
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  const toggle = page.getByRole("menuitem", { name: "Switch to dark" });
  await expect(toggle).toBeVisible();
  await expect(html).not.toHaveAttribute("data-reading-theme", "black");
  await toggle.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: new RegExp(`^${BOOK},`) }).first().click();
  await expect(reader).toHaveAttribute("data-reading-theme", "black");
  await showControls(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  await menu.getByRole("button", { name: "Dark theme" }).click();
  await expect(reader).toHaveAttribute("data-reading-theme", "dark");
});

test("every reader palette colors the whole reader and restores the library", async ({ page }) => {
  await page.goto("/");
  const root = page.locator("html");
  const reader = page.locator(".fl-reader");
  const header = page.locator(".fl-reader-top");
  const displayTrigger = page.getByRole("button", { name: "Display settings" });
  const display = page.getByRole("dialog", { name: "Display settings" });
  const contents = page.getByRole("dialog", { name: "Contents and bookmarks" });
  const themeColors = page.locator('meta[name="theme-color"]');
  const libraryColors = await themeColors.evaluateAll((tags) => tags.map((tag) => tag.getAttribute("content")));
  await openBook(page);
  const where = await place(page);
  const palettes = [
    { name: "Light", background: "rgb(251, 249, 245)", panel: "rgb(248, 246, 242)", scheme: "light" },
    { name: "Black", background: "rgb(0, 0, 0)", panel: "rgb(16, 16, 15)", scheme: "dark" },
    { name: "Dark", background: "rgb(36, 34, 32)", panel: "rgb(42, 40, 37)", scheme: "dark" },
    { name: "Paper", background: "rgb(229, 227, 224)", panel: "rgb(231, 229, 226)", scheme: "light" },
    { name: "Sepia", background: "rgb(243, 233, 214)", panel: "rgb(244, 235, 217)", scheme: "light" },
    { name: "Sage", background: "rgb(220, 232, 220)", panel: "rgb(223, 234, 223)", scheme: "light" },
  ];

  for (const { name, background, panel, scheme } of palettes) {
    await showControls(page);
    await displayTrigger.click();
    await display.getByRole("button", { name: name + " theme", exact: true }).click();
    const theme = name.toLowerCase();
    await expect(root).toHaveAttribute("data-reading-theme", theme);
    await expect(root).toHaveAttribute("data-theme", name === "Light" || name === "Black" ? "light" : "dark");
    await expect(root).toHaveCSS("color-scheme", scheme);
    for (const pageSurface of [root, page.locator("body"), reader]) await expect(pageSurface).toHaveCSS("background-color", background);
    expect(await themeColors.evaluateAll((tags) => tags.map((tag) => tag.getAttribute("content")))).toEqual(
      libraryColors.map(() => background),
    );
    for (const control of [header, page.locator(".fl-reader-bottom"), page.locator(".fl-position-panel"), display]) {
      await expect(control).toHaveCSS("background-color", panel);
    }
    await display.getByRole("button", { name: "Close display settings" }).click();
    await expect(displayTrigger).toBeFocused();
    await page.getByRole("button", { name: "Contents and bookmarks" }).click();
    await expect(contents).toHaveCSS("background-color", panel);
    await contents.getByRole("button", { name: "Close", exact: true }).click();
    await expect(contents).toBeHidden();
    expect(await place(page)).toBe(where);
  }

  await page.goBack();
  await expect(reader).toHaveCount(0);
  await expect(page.locator("html[data-reading-theme]")).toHaveCount(0);
  await expect(root).toHaveCSS("background-color", "rgb(36, 34, 32)");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(36, 34, 32)");
  expect(await themeColors.evaluateAll((tags) => tags.map((tag) => tag.getAttribute("content")))).toEqual(libraryColors);
});


test("bookmarks: add, list, jump to, remove, and sync to another device", async ({ page, browser }) => {
  await openBook(page);
  await showControls(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await jumpToChapter(page, 2);
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^2:1:\d+$/);
  for (let turn = 0; turn < 2; turn += 1) await page.keyboard.press("ArrowRight");
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^2:3:\d+$/);
  const ribbon = page.getByRole("img", { name: "This page is bookmarked" });
  await expect(ribbon).toHaveCount(0);

  await showControls(page);
  const uploaded = nextUpload(page);
  await page.getByRole("button", { name: "Bookmark this page" }).click();
  await expect(ribbon).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: `${SHOTS}/bookmark-ribbon.png` });

  // The next page is not bookmarked; the list has the one bookmark.
  await page.keyboard.press("ArrowRight");
  await expect(ribbon).toHaveCount(0);
  await showControls(page);
  await page.getByRole("button", { name: "Contents and bookmarks" }).click();
  const sheet = page.getByRole("dialog", { name: "Contents and bookmarks" });
  await expect(sheet.locator(".fl-contents-row[aria-current='true']")).toContainText("Reading · page 4");
  await page.screenshot({ path: `${SHOTS}/sheet-contents.png` });
  await sheet.getByRole("tab", { name: "Bookmarks (1)" }).click();
  await expect(sheet.locator(".fl-bookmark-card")).toHaveCount(1);
  await expect(sheet.locator(".fl-bookmark-card")).toContainText("Chapter 2 ·");
  await page.screenshot({ path: `${SHOTS}/sheet-bookmarks.png` });

  // Jumping to it shows the bookmarked page.
  await sheet.locator(".fl-bookmark-open").click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^2:\d+:\d+$/);
  await expect(ribbon).toBeVisible();
  await uploaded;

  // Another device sees it, and removes it.
  const other = await otherDevice(browser);
  await openBook(other);
  await showControls(other);
  await other.getByRole("button", { name: "Contents and bookmarks" }).click();
  const otherSheet = other.getByRole("dialog", { name: "Contents and bookmarks" });
  await otherSheet.getByRole("tab", { name: "Bookmarks (1)" }).click();
  const removed = nextUpload(other);
  await otherSheet.getByRole("button", { name: "Remove bookmark in chapter 2" }).click();
  await expect(otherSheet.getByRole("tab", { name: "Bookmarks (0)" })).toBeVisible();
  await removed;
  await other.context().close();

  // The first device takes the delete in on its next sync.
  await syncNow(page);
  await expect(ribbon).toHaveCount(0);
  await showControls(page);
  await page.getByRole("button", { name: "Contents and bookmarks" }).click();
  await expect(page.getByRole("tab", { name: "Bookmarks (0)" })).toBeVisible();
});

test("another device's newer place is offered once, until that device moves again", async ({ page, browser }) => {
  await openBook(page);
  await showControls(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  const display = page.getByRole("dialog", { name: "Display settings" });
  await display.getByRole("button", { name: "Sage theme" }).click();
  await display.getByRole("button", { name: "Close display settings" }).click();
  // Page view, so a key that leaked past the prompt would turn the page.
  await showControls(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
  let uploaded = nextUpload(page);
  await jumpToChapter(page, 1);
  await uploaded;

  // The other device reads on to chapter 6.
  const other = await otherDevice(browser);
  await openBook(other);
  uploaded = nextUpload(other);
  await jumpToChapter(other, 6);
  await uploaded;

  // Back on the first device: the prompt.
  await syncNow(page);
  const prompt = page.getByRole("dialog", { name: /You read further on your/ });
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText("Chapter 6");
  await expect(prompt).toHaveCSS("background-color", "rgb(223, 234, 223)");
  await page.screenshot({ path: `${SHOTS}/prompt-other-device.png` });

  // The keyboard stays in the prompt, and its keys never turn the page behind it.
  const go = prompt.getByRole("button", { name: "Go to Chapter 6" });
  const stay = prompt.getByRole("button", { name: "Stay here" });
  const before = await place(page);
  const shown = await page.locator(".fl-reader").getAttribute("data-page");
  await expect(go).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(stay).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(go).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(stay).toBeFocused();
  // (Not Space or Enter: on a focused button those answer the prompt.)
  for (const key of ["ArrowRight", "PageDown", "ArrowLeft"]) await page.keyboard.press(key);
  await page.waitForTimeout(400);
  await expect(prompt).toBeVisible();
  expect(await place(page)).toBe(before);
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", shown!);
  await prompt.getByRole("button", { name: "Stay here" }).click();
  await expect(prompt).toBeHidden();
  await syncNow(page);
  await expect(prompt).toBeHidden();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^1:/);

  // The other device moves again: the prompt returns, and "Go" goes there.
  uploaded = nextUpload(other);
  await jumpToChapter(other, 8);
  await uploaded;
  await other.context().close();
  await syncNow(page);
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Go to Chapter 8" }).click();
  await expect(prompt).toBeHidden();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^8:/);
});

test("downloads can be removed for one series or all at once", async ({ page }) => {
  await openBook(page);
  // Back from the book: the collection page, where "Remove download" is.
  await showControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.locator(".fl-collection-title")).toHaveText(BOOK);
  const series = page.locator(".fl-app");
  await expect(series.getByRole("img", { name: "Available offline" }).first()).toBeVisible({ timeout: 60_000 });

  await series.getByRole("button", { name: "Remove download" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(`Remove “${BOOK}” from this device?`);
  await page.screenshot({ path: `${SHOTS}/prompt-remove-download.png` });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect(series.getByRole("img", { name: "Available offline" })).toHaveCount(0);
  await expect(series.getByRole("button", { name: "Remove download" })).toHaveCount(0);

  // Opening a book downloads its series again.
  await openBook(page);
  await showControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(series.getByRole("img", { name: "Available offline" }).first()).toBeVisible({ timeout: 60_000 });

  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove all downloads" }).click();
  // The confirmation starts on Cancel and keeps the keyboard; Escape cancels
  // and returns to More (the menu item that opened it has gone).
  const all = page.getByRole("alertdialog");
  await expect(all.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(all.getByRole("button", { name: "Remove" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(all.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(all).toBeHidden();
  await expect(page.getByRole("button", { name: "More" })).toBeFocused();
  await expect(series.getByRole("img", { name: "Available offline" }).first()).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove all downloads" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("img", { name: "Available offline" })).toHaveCount(0);
  await expect(page.locator(".fl-status")).not.toContainText("Downloaded books available offline");
  // Places stay: the book still shows where it was read to.
  await expect(page.getByRole("button", { name: new RegExp(`^${BOOK}, Ch \\d+ of`) })).toBeVisible();
});

/** Whether keyboard focus is inside the open dialog with this name. */
function focusInside(page: Page, name: string) {
  return page.evaluate((label) => {
    const dialog = document.querySelector(`[role="dialog"][aria-label="${label}"]`);
    return Boolean(dialog?.contains(document.activeElement));
  }, name);
}

/** Whether the focused control is on screen, inside every scrolling box around it. */
function focusVisible(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return false;
    const box = element.getBoundingClientRect();
    if (box.top < -1 || box.bottom > innerHeight + 1) return false;
    for (let up = element.parentElement; up; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (!/(auto|scroll)/.test(style.overflowY) || up.scrollHeight <= up.clientHeight) continue;
      const frame = up.getBoundingClientRect();
      if (box.top < frame.top - 1 || box.bottom > frame.bottom + 1) return false;
    }
    return true;
  });
}

test("the keyboard stays inside the reader's menus and sheets, and their keys never turn the page", async ({ page }) => {
  await openBook(page);
  await showControls(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
  await page.waitForTimeout(400);
  const where = await place(page);
  const shown = await page.locator(".fl-reader").getAttribute("data-page");

  for (const name of ["Display settings", "Contents and bookmarks"]) {
    await showControls(page);
    const opener = page.getByRole("button", { name });
    await opener.click();
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    // Forwards past the last control and backwards past the first.
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Tab");
      expect(await focusInside(page, name), `${name}: Tab ${step + 1}`).toBe(true);
      expect(await focusVisible(page), `${name}: Tab ${step + 1} on screen`).toBe(true);
    }
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(await focusInside(page, name), `${name}: Shift+Tab ${step + 1}`).toBe(true);
    }
    // Focus moved outside by other means comes back.
    await page.evaluate(() => {
      const outside = document.createElement("button");
      outside.textContent = "outside";
      document.body.append(outside);
      outside.focus();
      outside.remove();
    });
    expect(await focusInside(page, name)).toBe(true);
    for (const key of ["ArrowRight", "PageDown", "ArrowLeft"]) await page.keyboard.press(key);
    await page.waitForTimeout(300);
    expect(await place(page)).toBe(where);
    await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", shown!);
    // Escape closes the dialog and returns focus to its own opener.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  }

  // Changing a setting from the keyboard keeps focus on that control.
  await showControls(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  const menu = page.getByRole("dialog", { name: "Display settings" });
  const larger = menu.getByRole("button", { name: "Larger text" });
  const size = await menu.getByLabel("Text size").textContent();
  await larger.focus();
  await page.keyboard.press("Enter");
  await expect(menu.getByLabel("Text size")).not.toHaveText(size!);
  await expect(larger).toBeFocused();
  await menu.getByRole("button", { name: "More options" }).click();
  const lexend = menu.getByRole("button", { name: "Lexend font" });
  await lexend.focus();
  await page.keyboard.press("Enter");
  await expect(lexend).toBeFocused();
  // The newly shown options are in the Tab cycle too, and scrolled to.
  const seen = new Set<string>();
  for (let step = 0; step < 60; step += 1) {
    await page.keyboard.press("Tab");
    expect(await focusInside(page, "Display settings")).toBe(true);
    expect(await focusVisible(page), `Display settings: Tab ${step + 1} on screen`).toBe(true);
    seen.add(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? ""));
  }
  expect(seen.has("Lexend font")).toBe(true);

  // At the largest and smallest size the size button turns off while it has
  // focus: focus stays in the menu and an arrow pressed at once turns no page.
  for (const button of ["Larger text", "Smaller text"]) {
    const control = menu.getByRole("button", { name: button });
    await control.focus();
    for (let step = TEXT_SIZE.min; step < TEXT_SIZE.max && (await control.isEnabled()); step += 1) await page.keyboard.press("Enter");
    await expect(control).toBeDisabled();
    const pageNow = await page.locator(".fl-reader").getAttribute("data-page");
    for (const key of ["ArrowRight", "ArrowRight", "PageDown"]) await page.keyboard.press(key);
    await page.waitForTimeout(300);
    expect(await focusInside(page, "Display settings"), `${button}: focus kept`).toBe(true);
    await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", pageNow!);
    expect(await place(page)).toBe(where);
  }
  // A tap outside still closes it.
  await page.mouse.click(30, page.viewportSize()!.height / 2);
  await expect(menu).toBeHidden();
});

test("Tab past the library's drop-downs closes them; a tap on a sort choice still works", async ({ page }) => {
  await page.goto("/");
  const sortButton = page.getByRole("button", { name: /^Sort: / });
  const sortMenu = page.getByRole("menu", { name: "Sort and show" });

  // Forwards out of the last item.
  await sortButton.click();
  await expect(page.getByRole("menuitemradio", { name: "Library order" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sortMenu).toHaveCount(0);

  // Backwards: onto its own button the menu stays; past it, it closes.
  await sortButton.click();
  await page.keyboard.press("Shift+Tab");
  await expect(sortButton).toBeFocused();
  await expect(sortMenu).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(sortMenu).toHaveCount(0);

  // After the arrows moved focus, a tap on another choice still picks it and keeps the menu open.
  await sortButton.click();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitemradio", { name: "Recent activity" })).toBeFocused();
  await page.getByRole("menuitemradio", { name: "Title" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Title" })).toHaveAttribute("aria-checked", "true");
  await expect(sortMenu).toBeVisible();
  await page.getByRole("menuitem", { name: "Close" }).click();
  await expect(sortMenu).toHaveCount(0);

  // The shared More sheet contains keyboard focus until it is dismissed.
  const more = page.getByRole("button", { name: "More", exact: true });
  const moreMenu = page.getByRole("menu", { name: "More options" });
  await more.click();
  await expect(moreMenu).toBeVisible();
  await moreMenu.getByRole("menuitem", { name: "Close" }).focus();
  await page.keyboard.press("Tab");
  await expect(moreMenu.getByRole("menuitemcheckbox", { name: "Show archived books" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(moreMenu.getByRole("menuitem", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(moreMenu).toHaveCount(0);
  await expect(more).toBeFocused();
});
