import { expect, test, type Page } from "@playwright/test";
import { showReadingControls } from "./reader-controls.ts";

const nav = (page: Page) => page.getByRole("navigation", { name: "FireLight sections" });
const more = (page: Page) => nav(page).getByRole("button", { name: "More", exact: true });

test("My Reads starts after reading, leaves the reader clear, and resumes from its own list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await nav(page).getByRole("button", { name: "My Reads" }).click();
  await expect(page.getByRole("heading", { name: "My Reads", exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("The Lantern Road: Second Telling", { exact: true })).toHaveCount(0);
  await nav(page).getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: /^The Lantern Road,/ }).first().click();
  const title = "The Lantern Road: Second Telling";
  await page.getByRole("button", { name: /^The Lantern Road: Second Telling,/ }).click();
  await expect(page.locator(".fl-reader")).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
  await expect(page.locator(".fl-chapter").first()).toBeVisible();
  await showReadingControls(page);
  const switchToPages = page.getByRole("button", { name: "Switch to pages" });
  if (await switchToPages.isVisible()) await switchToPages.click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-mode", "pages");
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
  await showReadingControls(page);
  await page.getByRole("button", { name: "Back to library" }).click();
  await nav(page).getByRole("button", { name: "My Reads" }).click();
  await expect(page.getByRole("main").getByText(title, { exact: true })).toHaveCount(0);
  await nav(page).getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: /^The Lantern Road: Second Telling,/ }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-page", /^\d+:\d+:\d+$/);
  const before = await page.locator(".fl-reader").getAttribute("data-page");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".fl-reader")).not.toHaveAttribute("data-page", before!);
  const one = await page.locator(".fl-reader").getAttribute("data-page");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".fl-reader")).not.toHaveAttribute("data-page", one!);
  await showReadingControls(page);
  await page.getByRole("button", { name: "Back to library" }).click();
  await nav(page).getByRole("button", { name: "My Reads" }).click();
  await expect(page.getByRole("main").getByText(title, { exact: true })).toHaveCount(1);
  const search = page.getByRole("searchbox", { name: "Search My Reads" });
  await search.fill("no title matches this");
  await expect(page.getByRole("main").getByText(title, { exact: true })).toHaveCount(0);
  await search.clear();
  await page.getByRole("button", { name: "List view. Switch to icon view" }).click();
  const tile = page.getByRole("button", { name: new RegExp(title) });
  await expect(tile).toHaveClass("fl-grid-book");
  await tile.click();
  const detail = page.getByRole("dialog", { name: title, exact: true });
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "Close" }).click();
  await expect(tile).toBeFocused();
  await page.getByRole("button", { name: "Icon view. Switch to list view" }).click();
  await page.getByRole("button", { name: `Resume ${title}` }).click();
  await expect(nav(page)).toHaveCount(0);
  await expect(page.locator(".fl-reader")).toBeVisible();
  await showReadingControls(page);
  await page.getByRole("button", { name: "Back to library" }).click();
  await expect(page).toHaveURL(/my-reads/);
  await expect(nav(page).getByRole("button", { name: "My Reads" })).toHaveAttribute("aria-current", "page");
  expect(errors).toEqual([]);
});

test("a paperback survives reopening offline and can finish without losing its reread history", async ({ page, context }) => {
  await page.goto("/");
  await nav(page).getByRole("button", { name: "My Reads" }).click();
  await expect.poll(() => page.evaluate(async () => {
    const pointer = await (await caches.open("firelight-meta")).match("/__firelight/current-shell");
    return Boolean(navigator.serviceWorker.controller && pointer && await (await caches.open(await pointer.text())).match("/"));
  }), { timeout: 30_000 }).toBe(true);
  const control = "http://127.0.0.1:3201";
  expect((await fetch(control + "/offline", { method: "POST" })).status).toBe(204);
  await context.setOffline(true);
  try {
    await page.getByRole("button", { name: "Add book", exact: true }).click();
    const form = page.getByRole("dialog", { name: "Add book" });
    await form.getByLabel("Title").fill("Paper Compass");
    await form.getByLabel("Author").fill("Ada Quill");
    await page.keyboard.press("Escape");
    const draft = page.getByRole("alertdialog", { name: "Discard these changes?" });
    await expect(draft).toBeVisible();
    await draft.getByRole("button", { name: "Keep editing" }).click();
    await expect(form.getByLabel("Title")).toHaveValue("Paper Compass");
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("main").getByText("Paper Compass", { exact: true })).toBeVisible();
    const cold = await context.newPage();
    await cold.goto("/");
    await nav(cold).getByRole("button", { name: "My Reads" }).click();
    await cold.getByRole("button", { name: /Paper Compass/ }).click();
    const detail = cold.getByRole("dialog", { name: "Paper Compass" });
    await detail.getByRole("button", { name: "Mark read", exact: true }).click();
    await detail.getByRole("button", { name: "Read again", exact: true }).click();
    await expect(detail.locator(".fl-my-reads-history")).toHaveCount(2);
    await expect(detail.getByText(/^Finished /)).toBeVisible();
    await detail.getByRole("button", { name: "Close" }).click();
    await expect(cold.getByText(/Waiting to sync/)).toBeVisible();
    await more(cold).click();
    await cold.getByRole("menuitem", { name: "Sign out" }).click();
    const signOut = cold.getByRole("alertdialog", { name: /not been saved to FireLight/ });
    await expect(signOut).toBeVisible();
    await signOut.getByRole("button", { name: "Stay signed in" }).click();
    await expect(cold.getByRole("main").getByText("Paper Compass", { exact: true })).toBeVisible();
  } finally {
    expect((await fetch(control + "/online", { method: "POST" })).status).toBe(204);
    await context.setOffline(false);
  }
  await expect(page.getByText(/Waiting to sync/)).toHaveCount(0);
  const other = await page.context().browser()!.newPage();
  try {
    await other.goto("http://127.0.0.1:3200/?my-reads");
    await expect(other.getByRole("main").getByText("Paper Compass", { exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
});

test("scrolling starts an ebook and a confirmed paperback match preserves both readings", async ({ page }) => {
  await page.goto("/?my-reads");
  await page.getByRole("button", { name: "Add book", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add book" });
  await form.getByLabel("Title").fill("Salt and Cinder");
  await form.getByLabel("Status").selectOption("read");
  await form.getByLabel("Finish date").fill("2026-11-20");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("main").getByText("Salt and Cinder", { exact: true })).toBeVisible();
  await nav(page).getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: /^Salt and Cinder,/ }).first().click();
  const scroll = page.locator(".fl-reader-scroll");
  await expect(scroll.locator(".fl-chapter").first()).toBeVisible();
  await scroll.hover();
  await page.mouse.wheel(0, 1450);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(870);
  await showReadingControls(page);
  await page.getByRole("button", { name: "Back to library" }).click();
  await nav(page).getByRole("button", { name: "My Reads" }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  const list = page.getByRole("main");
  const paper = list.locator(".fl-my-read-row").filter({ hasText: "Added by you" }).filter({ hasText: "Salt and Cinder" });
  await expect(list.getByText("Salt and Cinder", { exact: true })).toHaveCount(2);
  await paper.getByRole("button", { name: /Salt and Cinder/ }).click();
  await page.getByRole("button", { name: "Match in Library" }).click();
  const link = page.getByRole("dialog", { name: "Link ebook" });
  await link.getByLabel("Library book").selectOption({ label: "Salt and Cinder" });
  await link.getByRole("button", { name: "Combine entries" }).click();
  const detail = page.getByRole("dialog", { name: "Salt and Cinder" });
  await expect(detail.locator(".fl-my-reads-history")).toHaveCount(2);
  await expect(detail.getByRole("button", { name: "Read again" })).toHaveCount(0);
  await detail.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "In progress", exact: true }).click();
  await expect(list.getByText("Salt and Cinder", { exact: true })).toHaveCount(1);
});

test("the bottom menu closes safely and keeps FireLight's compact scale", async ({ page }) => {
  await page.goto("http://127.0.0.1:3400/?my-reads");
  await expect(page.getByRole("heading", { name: "My Reads", exact: true })).toBeVisible();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 1280) {
      await more(page).click();
      await page.getByRole("menuitem", { name: "Switch to light" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    }
    const bar = nav(page);
    await expect(bar.getByRole("button")).toHaveCount(4);
    await expect(bar).toHaveCSS("min-height", "52px");
    await expect(more(page)).toHaveCSS("min-height", "44px");
    await expect(page.getByRole("heading", { name: "My Reads", exact: true })).toHaveCSS("width", "1px");
    await page.getByRole("button", { name: "Sort: Recent activity" }).click();
    const sort = page.getByRole("menu", { name: "Sort and show" });
    await expect(sort.getByRole("menuitemradio", { name: "Title" })).toBeVisible();
    await sort.getByRole("menuitem", { name: "Close" }).click();
    await expect(page.getByRole("button", { name: "In progress", exact: true })).toHaveCSS("height", "30px");
    await page.screenshot({ path: `test-results/screens/my-reads-${width}.png` });
    for (const dismissal of ["close", "outside", "escape"]) {
      await more(page).click();
      const menu = page.getByRole("menu", { name: "More options" });
      await expect(menu.getByRole("menuitem", { name: /Switch to (light|dark)/ })).toBeVisible();
      if (dismissal === "close") {
        await page.screenshot({ path: `test-results/screens/my-reads-more-${width}.png` });
        await menu.getByRole("menuitem", { name: "Close" }).click();
      } else if (dismissal === "outside") await page.locator(".fl-browse-options-backdrop").click({ position: { x: 8, y: 8 } });
      else await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(more(page)).toBeFocused();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
