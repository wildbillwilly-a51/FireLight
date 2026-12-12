import { expect, test, type Locator, type Page } from "@playwright/test";

const CONTROL = "http://127.0.0.1:3401";
test.use({ baseURL: "http://127.0.0.1:3400" });

async function control(path: string) {
  expect((await fetch(`${CONTROL}/${path}`, { method: "POST" })).status).toBe(204);
}

function more(page: Page) {
  return page.getByRole("button", { name: "More", exact: true });
}

async function showCollections(page: Page) {
  await more(page).click();
  await page.getByRole("menuitem", { name: "Collections", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Collections", exact: true })).toBeVisible();
}

const tile = (page: Page, name: RegExp) => page.getByRole("button", { name });

async function openWithBooks(page: Page) {
  await control("books/collections");
  await page.goto("/");
  await expect(page.locator(".fl-status")).toContainText(/Synced/i, { timeout: 30_000 });
  await more(page).click();
  await page.getByRole("menuitem", { name: "Sync now" }).click();
  await expect(tile(page, /^The Shattering, /)).toBeVisible({ timeout: 30_000 });
}

function cardGeometry(card: Locator) {
  return card.evaluate((el) => {
    const frame = el.querySelector(".fl-cover")!;
    const title = getComputedStyle(el.querySelector(".fl-cover-title")!);
    const { width, height } = frame.getBoundingClientRect();
    return { width: Math.round(width), height: Math.round(height), font: title.fontFamily, size: title.fontSize };
  });
}

test.afterEach(async () => {
  await control("online");
  await control("user/test-owner");
});

test("reviewed collections nest, preserve order and browse offline", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openWithBooks(page);
  const structural = tile(page, /^Harbour Tales, 2 books/);
  await expect(structural).toBeVisible({ timeout: 30_000 });
  const reference = await cardGeometry(structural);

  await more(page).click();
  await page.getByRole("menuitem", { name: "Close" }).click();
  await expect(more(page)).toBeFocused();
  await more(page).click();
  await page.locator(".fl-browse-options-backdrop").click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await more(page).click();
  await page.getByRole("menuitemcheckbox", { name: "Edit library" }).click();

  const suggestions = page.getByRole("button", { name: "Suggested collections", exact: true });
  await suggestions.click();
  const review = page.getByRole("dialog", { name: "Suggested collections" });
  await expect(review.getByText("Known Warcraft title and author")).toBeVisible();
  await review.getByRole("checkbox", { name: /The Shattering/ }).check();
  await review.getByRole("button", { name: "Close" }).click();
  await expect(review).toHaveCount(0);
  await expect(suggestions).toBeFocused();
  await suggestions.click();
  await expect(review.getByRole("checkbox", { name: /The Shattering/ })).not.toBeChecked();
  await review.getByRole("checkbox", { name: /The Shattering/ }).check();
  await page.mouse.click(12, 12);
  await expect(review).toHaveCount(0);
  await expect(suggestions).toBeFocused();
  await suggestions.click();
  await expect(review.getByRole("checkbox", { name: /The Shattering/ })).not.toBeChecked();
  await review.getByRole("checkbox", { name: /Tribulation Force/ }).check();
  await review.getByRole("button", { name: "Dismiss selected" }).click();
  await expect(review.getByRole("checkbox", { name: /Tribulation Force/ })).toHaveCount(0);
  await review.getByRole("button", { name: "Select all" }).click();
  await review.getByRole("button", { name: "Add selected (5)" }).click();
  await expect(review.getByText("No new collection suggestions.")).toBeVisible();
  await review.getByRole("button", { name: "Close" }).click();
  await page.getByRole("main").getByRole("button", { name: "Done", exact: true }).click();

  await showCollections(page);
  const warcraft = tile(page, /^Warcraft, 3 books/);
  await expect(warcraft).toBeVisible({ timeout: 30_000 });
  expect(await cardGeometry(warcraft)).toEqual(reference);
  await warcraft.click();
  await expect(page.getByRole("heading", { name: "Warcraft" })).toBeVisible();
  await expect(tile(page, /^The Shattering, /)).toBeVisible();
  await tile(page, /^Dawn of the Aspects, 2 books/).click();
  await expect(page.getByRole("heading", { name: "Dawn of the Aspects" })).toBeVisible();
  const members = page.getByRole("region", { name: "Books in this collection" }).locator(".fl-grid-book");
  await expect(members.nth(0)).toHaveAccessibleName(/Part III.*reading order 3/);
  await expect(members.nth(1)).toHaveAccessibleName(/Part V.*reading order 5/);
  await page.getByRole("button", { name: "Back to Warcraft" }).click();
  await page.getByRole("button", { name: "All books", exact: true }).click();
  await expect(members).toHaveCount(3);

  await expect(page.locator(".fl-status")).toContainText(/Synced|Up to date/i, { timeout: 30_000 });
  await control("offline");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Warcraft" })).toBeVisible({ timeout: 30_000 });
  await tile(page, /^Dawn of the Aspects, 2 books/).click();
  await expect(members.nth(0)).toHaveAccessibleName(/Part III.*reading order 3/);
  await page.getByRole("button", { name: "Back to Warcraft" }).click();
  await page.getByRole("button", { name: "Back to Collections" }).click();
  await tile(page, /^Left Behind, 2 books/).click();
  await expect(tile(page, /^Main Series, 1 book/)).toBeVisible();
  await expect(tile(page, /^Prequels, 1 book/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("admins can make overlapping subcollections; source grants protect collection names", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openWithBooks(page);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Switch to light" }).click();
  const reference = await cardGeometry(tile(page, /^Harbour Tales, 2 books/));
  await showCollections(page);
  await page.getByRole("button", { name: "Manage collections" }).click();
  const manager = page.getByRole("dialog");
  await manager.getByRole("button", { name: "New collection" }).click();
  await manager.getByRole("textbox", { name: "Collection name" }).fill("Fantasy");
  await manager.getByRole("searchbox", { name: "Find books" }).fill("The Shattering");
  await manager.getByRole("checkbox", { name: /The Shattering/ }).check();
  await page.mouse.click(12, 12);
  const discard = page.getByRole("alertdialog", { name: "Discard collection changes?" });
  await expect(discard.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await page.mouse.click(12, 12);
  await expect(discard).toHaveCount(0);
  await expect(manager.getByRole("textbox", { name: "Collection name" })).toHaveValue("Fantasy");
  await manager.getByRole("button", { name: "Close" }).click();
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(manager.getByRole("checkbox", { name: /The Shattering/ })).toBeChecked();
  await manager.getByRole("button", { name: "Save", exact: true }).click();
  await manager.getByRole("button", { name: "Add subcollection to Fantasy" }).click();
  await manager.getByRole("textbox", { name: "Collection name" }).fill("Lore");
  await manager.getByRole("searchbox", { name: "Find books" }).fill("The Shattering");
  await manager.getByRole("checkbox", { name: /The Shattering/ }).check();
  await manager.getByRole("spinbutton", { name: /Reading order/ }).fill("2");
  await manager.getByRole("searchbox", { name: "Find books" }).fill("Salt and Cinder");
  await manager.getByRole("checkbox", { name: /^Salt and Cinder/ }).check();
  await manager.getByRole("button", { name: "Save", exact: true }).click();
  await expect(manager.getByRole("button", { name: "Lore", exact: true })).toBeVisible();
  await manager.getByRole("button", { name: "Close" }).click();
  const fantasy = tile(page, /^Fantasy, 2 books/);
  await expect(fantasy).toBeVisible();
  expect(await cardGeometry(fantasy)).toEqual(reference);
  await fantasy.click();
  await page.getByRole("button", { name: "All books", exact: true }).click();
  await expect(tile(page, /^The Shattering, /)).toHaveCount(1);

  await control("user/reader-two");
  const accountResponse = await page.request.get("/api/account");
  expect(accountResponse.status()).toBe(200);
  const account = (await accountResponse.json()) as { id: string };
  await control("grant/reader-two/fixture");
  const options = { headers: { "X-FireLight-Account": account.id } };
  const manifest = await (await page.request.get("/api/library?formats=prose,blocks1", options)).json();
  expect(manifest.collections.map((item: { name: string; members: unknown[] }) => [item.name, item.members.length])).toEqual([["Fantasy", 0], ["Lore", 1]]);
  expect((await page.request.get("/api/collections", options)).status()).toBe(403);
  expect((await page.request.post("/api/collections", { ...options, data: { action: "dismiss", items: [] } })).status()).toBe(403);
});
