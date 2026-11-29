// Phase 3 acceptance checks (docs/build-plan.md "Reader controls"): the display
// menu changes the page live and keeps the place; bookmarks are added,
// listed, jumped to and removed, and sync to another device; the other-device
// prompt appears only for a newer, different place and "Stay here" holds until
// that device moves again; downloads can be removed per series and all at once.
//
// This file runs after reader.spec.ts and pages.spec.ts (alphabetical order)
// and uses The Lantern Road, so the places those tests rely on are untouched.

import { devices, expect, test, type Browser, type Page } from "@playwright/test";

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

async function showControls(page: Page) {
  if (await page.locator(".fl-reader-top").isVisible()) return;
  // The middle of the page (page mode) or of the text (scroll mode).
  const zone = page.getByRole("button", { name: "Show or hide reading controls" });
  if (await zone.count()) await zone.click();
  else await page.getByRole("button", { name: "Reading position" }).click();
  await expect(page.locator(".fl-reader-top")).toBeVisible();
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
  await menu.getByRole("switch", { name: "High contrast" }).click();
  await expect(reader).toHaveAttribute("data-contrast", "high");
  for (let step = 0; step < 4; step += 1) await menu.getByRole("button", { name: "Larger text" }).click();
  await expect(menu.getByLabel("Text size")).toHaveText("22");
  await expect.poll(() => track.evaluate((element) => getComputedStyle(element).fontSize)).toBe("22px");

  // Font, spacing, margins and justify are under "More options".
  await expect(menu.getByRole("button", { name: "Lexend font" })).toHaveCount(0);
  await menu.getByRole("button", { name: "More options" }).click();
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
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The library shows light too, and its button still switches both.
  await page.getByRole("button", { name: "Back to library" }).click();
  const toggle = page.getByRole("button", { name: "Switch to dark" });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: new RegExp(`^${BOOK},`) }).first().click();
  await expect(reader).toHaveAttribute("data-reading-theme", "dark");
});

test("bookmarks: add, list, jump to, remove, and sync to another device", async ({ page, browser }) => {
  await openBook(page);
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
  // Page view, so a key that leaked past the prompt would turn the page.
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
  await page.getByRole("button", { name: "Library" }).click();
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
  await page.getByRole("button", { name: "Library" }).click();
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
    // Escape closes it; the display menu returns to "Aa" (the contents sheet
    // hides the top bar when it opens, so its button cannot take focus back).
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    if (name === "Display settings") await expect(opener).toBeFocused();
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
    for (let step = 0; step < 20 && (await control.isEnabled()); step += 1) await page.keyboard.press("Enter");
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
  await expect(page.getByRole("menuitem", { name: "Done" })).toBeFocused();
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
  await expect(page.getByRole("menuitemradio", { name: "Last read" })).toBeFocused();
  await page.getByRole("menuitemradio", { name: "Title" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Title" })).toHaveAttribute("aria-checked", "true");
  await expect(sortMenu).toBeVisible();
  await page.getByRole("menuitem", { name: "Done" }).click();
  await expect(sortMenu).toHaveCount(0);

  // The More menu: Tab out of its last item.
  const more = page.getByRole("button", { name: "More" });
  await more.click();
  const moreMenu = page.locator(".fl-menu[role=menu]").filter({ hasText: "Sync now" });
  await expect(moreMenu).toBeVisible();
  await moreMenu.getByRole("menuitem", { name: "Done" }).focus();
  await page.keyboard.press("Tab");
  await expect(moreMenu).toHaveCount(0);
  // Backwards from inside onto More keeps it; past More closes it.
  await more.click();
  await page.getByRole("menuitemcheckbox", { name: "Show archived books" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(more).toBeFocused();
  await expect(moreMenu).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(moreMenu).toHaveCount(0);
});
