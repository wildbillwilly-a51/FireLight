// Phase 1 acceptance checks in a real browser (docs/build-plan.md):
// library, scroll reader, place restore, offline start, new chapters.

import { expect, test, type Page } from "@playwright/test";

const CONTROL = "http://127.0.0.1:3201";

// Browser warnings and errors go to the CI log, which helps when a check fails.
test.beforeEach(({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[browser ${message.type()}] ${message.text()}`);
  });
});
const SHOTS = "test-results/screens";

async function control(action: "offline" | "online" | "stage/2") {
  const response = await fetch(`${CONTROL}/${action}`, { method: "POST" });
  expect(response.status).toBe(204);
}

/** The paragraph the reader is at: first one more than half visible at the top. */
async function topParagraph(page: Page): Promise<string> {
  return page.evaluate(() => {
    const container = document.querySelector(".fl-reader-scroll")!;
    const top = container.getBoundingClientRect().top;
    for (const element of document.querySelectorAll<HTMLElement>("[data-p]")) {
      const rect = element.getBoundingClientRect();
      if (rect.top + rect.height / 2 >= top) return `${element.dataset.c}:${element.dataset.p}`;
    }
    return "";
  });
}

/**
 * Opens a book from the library. A story with several books is a collection
 * tile: tapping it shows its books first. Already on that collection's page,
 * the book is tapped directly.
 */
async function openBook(page: Page, series: string, book: string) {
  const collectionPage = page.locator(".fl-collection-title");
  if (!(await collectionPage.isVisible())) {
    await page.getByRole("button", { name: new RegExp(`^${series},`) }).first().click();
    await page.locator(".fl-reader, .fl-collection-title").first().waitFor();
  }
  if (await collectionPage.isVisible()) {
    await expect(collectionPage).toHaveText(series);
    await page.getByRole("button", { name: new RegExp(`^${book},`) }).first().click();
  }
  await expect(page.locator(".fl-reader")).toBeVisible();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
}

async function readTo(page: Page, chapter: number, paragraph: number) {
  const scroller = page.locator(".fl-reader-scroll");
  await expect(page.locator(`[data-c="${chapter}"][data-p="${paragraph}"]`)).toBeAttached({ timeout: 15_000 });
  // A reader's key press, so the app saves the place it is moved to. Shift
  // scrolls nothing: a wheel scroll here animated on its own clock and could
  // land after the jump below, moving the place a few paragraphs on.
  await scroller.focus();
  await page.keyboard.press("Shift");
  await page.evaluate(
    ({ chapter, paragraph }) => {
      const container = document.querySelector<HTMLElement>(".fl-reader-scroll")!;
      const element = document.querySelector<HTMLElement>(`[data-c="${chapter}"][data-p="${paragraph}"]`)!;
      container.scrollTop = element.offsetTop - 24;
    },
    { chapter, paragraph },
  );
  await page.waitForTimeout(1500); // the place is saved 0.7 s after scrolling stops
}

// No pinch or double-tap zoom (owner, 2026-11-14): text size is in the Aa menu,
// and zooming an installed iPhone app left its header and footer too tall.
test("the app does not zoom and the page is no taller than the screen", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible({ timeout: 30_000 });
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewport).toContain("maximum-scale=1");
  expect(viewport).toContain("user-scalable=no");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe("pan-x pan-y");
  // The page itself has no padding of its own: each bar adds the safe-area inset once.
  expect(await page.evaluate(() => getComputedStyle(document.body).paddingTop)).toBe("0px");
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
});

test("vertical swipes stay in the library list, including at its ends", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 520 });
  await page.goto("/");
  const list = page.getByRole("main");
  const header = page.getByRole("banner");
  const footer = page.getByRole("status");
  await expect(list.locator(".fl-shelf > button")).toHaveCount(3);
  await expect.poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);

  // Model the extra scrollable space an installed iPhone web app can expose
  // outside its inner scroller, even though the library shell fits the viewport.
  await page.evaluate(() => { document.body.style.minHeight = `${innerHeight + 48}px`; });
  const headerTop = (await header.boundingBox())!.y;
  const footerTop = (await footer.boundingBox())!.y;
  const bounds = (await list.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  const swipe = async (y: number, distance: number) => {
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 160, y }] });
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove", touchPoints: [{ x: 160, y: y + distance * fraction }],
      });
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const listCenter = Math.round(bounds.y + bounds.height / 2);

  await swipe(listCenter, -120);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await swipe(listCenter, -100);
  await swipe(70, -48); // A swipe over the fixed library controls.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect((await header.boundingBox())!.y).toBe(headerTop);
  expect((await footer.boundingBox())!.y).toBe(footerTop);

  await list.evaluate((element) => { element.scrollTop = 0; });
  await swipe(listCenter, 100);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("the library shows one tile per story, in started order, and a story's books behind it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  const tiles = page.locator(".fl-shelf > button");
  // The Lantern Road has two books: one collection tile. The others have one
  // book each (The Glass Orchard's second is archived), shown as that book.
  await expect(tiles).toHaveCount(3);
  await expect(tiles.nth(0)).toHaveAccessibleName(/^The Lantern Road, 2 books, /);
  await expect(tiles.nth(1)).toHaveAccessibleName(/^Salt and Cinder, /);
  await expect(tiles.nth(2)).toHaveAccessibleName(/^The Glass Orchard, /);
  await expect(page.getByText("Second Telling")).toHaveCount(0);
  await expect(page.getByText("Abandoned Draft")).toHaveCount(0);
  await expect(page.getByText(/^Book \d/)).toHaveCount(0);
  await expect(page.locator(".fl-status")).toContainText(/Synced|offline/);
  await page.screenshot({ path: `${SHOTS}/library-grid-dark.png` });

  // The collection page lists the story's books; back returns to the library.
  await tiles.nth(0).click();
  await expect(page).toHaveURL(/\?collection=s_[0-9a-f]{20}$/);
  await expect(page.getByRole("heading", { name: "The Lantern Road", level: 1 })).toBeVisible();
  await expect(page.locator(".fl-grid > button")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^The Lantern Road: Second Telling, / })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/collection-grid-dark.png` });
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();

  // One view button, showing the view you are in.
  await page.getByRole("button", { name: "Icon view. Switch to list view" }).click();
  await expect(page.getByRole("button", { name: "List view. Switch to icon view" })).toBeVisible();
  await page.getByRole("button", { name: "Switch to light" }).click();
  await page.screenshot({ path: `${SHOTS}/library-list-light.png` });

  // Preferences persist across a reload.
  await page.reload();
  await expect(page.getByRole("button", { name: "List view. Switch to icon view" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // A collection page opened by its address (a reload) goes back to the library.
  await page.getByRole("button", { name: /^The Lantern Road, 2 books/ }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "The Lantern Road", level: 1 })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/collection-list-light.png` });
  await page.getByRole("button", { name: "Back to library" }).click();
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();

  // Showing archived books turns The Glass Orchard into a collection of two.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Show archived books" }).click();
  await page.getByRole("button", { name: /^The Glass Orchard, 2 books/ }).click();
  await expect(page.getByText("The Glass Orchard: Abandoned Draft")).toBeVisible();
});

test("search, sort and 'only on this device' narrow and order the library; search survives reading a book", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  const tiles = page.locator(".fl-shelf > button");
  await expect(tiles).toHaveCount(3);
  // The header fits a phone: nothing scrolls sideways and the search box is usable.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const search = page.getByRole("searchbox", { name: "Search library" });
  expect((await search.boundingBox())!.width).toBeGreaterThan(120);
  for (const active of ["Reading", "Finished", "All"]) {
    await page.getByRole("button", { name: active, exact: true }).click();
    for (const label of ["All", "Reading", "Finished"]) {
      const chip = page.getByRole("button", { name: label, exact: true });
      await expect(chip).toHaveAttribute("aria-pressed", String(label === active));
      if (label === active) {
        await expect(chip).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
        await expect(chip).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(chip).toHaveCSS("font-weight", "600");
      } else {
        await expect(chip).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
      }
    }
  }
  await page.screenshot({ path: `${SHOTS}/library-header.png` });

  // A search shows matching books themselves, even from inside a collection.
  await search.fill("second");
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAccessibleName(/^The Lantern Road: Second Telling, /);
  await expect(page.getByText("1 book matches “second”")).toBeVisible();
  await expect(page.getByRole("region", { name: "Continue reading" })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/library-search.png` });
  await search.fill("orchard nothing");
  await expect(tiles).toHaveCount(0);
  await expect(page.getByText("No books match “orchard nothing”.")).toBeVisible();

  // Opening a result and coming back keeps the search.
  await search.fill("second");
  await tiles.first().click();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(page.getByRole("searchbox", { name: "Search library" })).toHaveValue("second");
  await page.getByRole("button", { name: "Clear search" }).first().click();
  await expect(tiles).toHaveCount(3);

  // Sort by title, A to Z then Z to A ("The" is ignored).
  const names = () => tiles.evaluateAll((items) => items.map((item) => (item.getAttribute("aria-label") ?? "").split(",")[0]));
  await page.getByRole("button", { name: "Sort: Library order" }).click();
  await page.getByRole("menuitemradio", { name: "Title" }).click();
  expect(await names()).toEqual(["The Glass Orchard", "The Lantern Road", "Salt and Cinder"]);
  await page.getByRole("menuitemradio", { name: "Z to A" }).click();
  expect(await names()).toEqual(["Salt and Cinder", "The Lantern Road", "The Glass Orchard"]);
  await page.screenshot({ path: `${SHOTS}/library-sort-menu.png` });
  // Escape closes the menu and returns to its button.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Sort and show" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sort: Title, Z to A" })).toBeFocused();
  // Opening the menu starts on the current choice; arrows move; Done closes it.
  await page.getByRole("button", { name: "Sort: Title, Z to A" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Title" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitemradio", { name: "Author" })).toBeFocused();
  await page.getByRole("menuitem", { name: "Done" }).click();
  await expect(page.getByRole("menu", { name: "Sort and show" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sort: Title, Z to A" })).toBeFocused();
  // The sort is kept on this device.
  await page.reload();
  await expect(page.getByRole("button", { name: "Sort: Title, Z to A" })).toBeVisible();
  expect(await names()).toEqual(["Salt and Cinder", "The Lantern Road", "The Glass Orchard"]);

  // Only books on this device: the story opened above was downloaded whole.
  await page.getByRole("button", { name: "Sort: Title, Z to A" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Only books on this device" }).click();
  await page.mouse.click(5, 400);
  await expect(page.getByRole("menu", { name: "Sort and show" })).toHaveCount(0);
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAccessibleName(/^The Lantern Road, 2 books/);
  await expect(page.getByText("Showing books on this device")).toBeVisible();
  await page.getByRole("button", { name: "Show all books" }).click();
  await expect(tiles).toHaveCount(3);
});

test("the reader returns to the same place after a reload and after reading another book", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto("/");
  await openBook(page, "Salt and Cinder", "Salt and Cinder");
  await page.screenshot({ path: `${SHOTS}/reader-chapter-start.png` });

  await readTo(page, 2, 6);
  const place = await topParagraph(page);
  expect(place).toBe("2:6");
  await page.screenshot({ path: `${SHOTS}/reader-mid-chapter.png` });

  await page.reload();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible();
  await expect.poll(() => topParagraph(page)).toBe(place);

  await page.getByRole("button", { name: "Library" }).click();
  await expect(page.locator(".fl-continue")).toContainText("Salt and Cinder");
  await openBook(page, "The Lantern Road", "The Lantern Road");
  // Back from a book opened in a collection goes to that collection, then the library.
  await page.getByRole("button", { name: "Library" }).click();
  await expect(page.locator(".fl-collection-title")).toHaveText("The Lantern Road");
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.locator(".fl-continue").getByRole("button", { name: "Resume" }).click();
  await expect.poll(() => topParagraph(page)).toBe(place);

  expect(errors.filter((text) => /Content Security Policy|Refused/i.test(text))).toEqual([]);
});

test("the app opens offline with downloaded books at the saved place", async ({ page, context }) => {
  await page.goto("/");
  await openBook(page, "Salt and Cinder", "Salt and Cinder");
  // A fresh browser adopts the place saved by the previous test's device.
  await expect.poll(() => topParagraph(page)).toBe("2:6");
  await page.getByRole("button", { name: "Library" }).click();
  await expect(page.locator(".fl-status")).toContainText("Downloaded books available offline", { timeout: 60_000 });

  await control("offline");
  await context.setOffline(true);
  try {
    const cold = await context.newPage();
    await cold.goto("/");
    await expect(cold.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
    await expect(cold.locator(".fl-status")).toContainText(/Offline|Can.t reach/);
    await cold.screenshot({ path: `${SHOTS}/library-offline.png` });
    await openBook(cold, "Salt and Cinder", "Salt and Cinder");
    await expect.poll(() => topParagraph(cold)).toBe("2:6");
    await cold.close();
  } finally {
    await context.setOffline(false);
    await control("online");
  }
});

test("a newly accepted chapter appears after reconnecting, with no manual step", async ({ page }) => {
  await page.goto("/");
  await openBook(page, "The Lantern Road", "The Lantern Road: Second Telling");
  await page.getByRole("button", { name: "Library" }).click();
  await expect(page.locator(".fl-status")).toContainText(/synced/i, { timeout: 30_000 });
  await expect(page.getByText(/\d+ new/)).toHaveCount(0);

  await control("stage/2");
  // Returning to the app (or reconnecting) triggers a sync.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("1 new").first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/library-new-chapter.png` });

  // The new chapter is downloaded too, so it is readable offline.
  await expect(page.locator(".fl-status")).toContainText("Downloaded books available offline", { timeout: 30_000 });
  await openBook(page, "The Lantern Road", "The Lantern Road: Second Telling");
  await expect(page.getByText("1 new")).toHaveCount(0);
});
