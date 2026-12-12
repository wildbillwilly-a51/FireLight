// Phase 5 acceptance checks (docs/build-plan.md "Book files"), on the second
// test server: the sample library plus fixture book files in a books folder
// (scripts/book-fixtures.ts), including hostile and broken ones.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { showReadingControls } from "./reader-controls.ts";

const CONTROL = "http://127.0.0.1:3401";
const SHOTS = "test-results/screens";

test.use({ baseURL: "http://127.0.0.1:3400" });

// A test that fails while the server is "offline" must not take the next tests down with it.
test.afterEach(async () => {
  await fetch(`${CONTROL}/online`, { method: "POST" }).catch(() => undefined);
});

test.beforeEach(({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[browser ${message.type()}] ${message.text()}`);
  });
});

async function control(action: "offline" | "online" | "books/upgrade" | "books/remove") {
  const response = await fetch(`${CONTROL}/${action}`, { method: "POST" });
  expect(response.status).toBe(204);
}

async function listView(page: Page) {
  await page.getByRole("button", { name: /^Icon view\. Switch to list view/ }).click();
  await expect(page.getByRole("button", { name: /^List view\./ })).toBeVisible();
}

async function openTile(page: Page, title: string) {
  await page.getByRole("button", { name: new RegExp(`^${title}, `) }).first().click();
  await expect(page.locator(".fl-reader")).toBeVisible();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
}

/** The paragraph the reader is at in scroll view: first one more than half visible at the top. */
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

async function readTo(page: Page, chapter: number, paragraph: number) {
  await expect(page.locator(`[data-c="${chapter}"][data-p="${paragraph}"]`)).toBeAttached({ timeout: 15_000 });
  await page.locator(".fl-reader-scroll").focus();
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

async function syncNow(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  const done = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 30_000 });
  await page.getByRole("menuitem", { name: /Sync now/ }).click();
  await done;
}

/** Book ids installed on this device, with their chapter counts (IndexedDB "installed" record). */
function installed(page: Page): Promise<Record<string, number>> {
  return page.evaluate(
    () =>
      new Promise<Record<string, number>>((resolve, reject) => {
        const request = indexedDB.open("firelight");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const get = request.result.transaction("kv").objectStore("kv").get("installed");
          get.onsuccess = () => {
            const value = (get.result ?? {}) as Record<string, { book: { chapters: unknown[] } }>;
            resolve(Object.fromEntries(Object.entries(value).map(([id, item]) => [id, item.book.chapters.length])));
          };
        };
      }),
  );
}

function bookIdOf(page: Page): string {
  return new URL(page.url()).searchParams.get("book") ?? "";
}

function storedCover(page: Page, bookId: string, clear = false): Promise<boolean> {
  return page.evaluate(({ bookId, clear }) => new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open("firelight");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("kv", clear ? "readwrite" : "readonly");
      const kv = tx.objectStore("kv");
      const get = kv.get("installed");
      let found = false;
      get.onsuccess = () => {
        const entries = (get.result ?? {}) as Record<string, { book: { coverSha256?: string }; cover?: Blob }>;
        const entry = entries[bookId];
        found = entry?.cover instanceof Blob;
        if (clear && found) {
          delete entry.cover;
          delete entry.book.coverSha256;
          kv.put(entries, "installed");
        }
      };
      tx.oncomplete = () => { db.close(); resolve(found); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), { bookId, clear });
}

async function loadedCover(frame: Locator) {
  await frame.scrollIntoViewIfNeeded();
  const image = frame.locator("img");
  await expect(image).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(180);
}

test("artwork and cloth covers use the same grid and list frames on phone and desktop", async ({ page }) => {
  await page.goto("/");
  const story = page.getByRole("button", { name: /^The Lantern Keeper, / });
  const cloth = page.getByRole("button", { name: /^Alone, / });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const mode of ["grid", "list"] as const) {
      const coverClass = mode === "grid" ? ".fl-cover" : ".fl-list-cover";
      const target = story.locator(coverClass);
      const fallback = cloth.locator(coverClass);
      await loadedCover(target);
      await expect(fallback.locator("img")).toHaveCount(0);
      const [art, plain] = await Promise.all([target.boundingBox(), fallback.boundingBox()]);
      expect(art?.width).toBeCloseTo(plain?.width ?? 0, 0);
      expect(art?.height).toBe(plain?.height);
      await page.screenshot({ path: `${SHOTS}/covers-${mode}-${width}.png` });
      if (mode === "grid") await listView(page);
      else await page.getByRole("button", { name: /^List view\. Switch to icon view/ }).click();
    }
  }
});

test("book files appear in the library with author and size; broken and unsupported ones do not", async ({ page }) => {
  await page.goto("/");
  await listView(page);
  const keeper = page.getByRole("button", { name: /^The Lantern Keeper, / });
  await expect(keeper).toBeVisible({ timeout: 30_000 });
  await expect(keeper).toContainText("Ada Quill");
  await expect(keeper).toContainText(/\d+ KB/);
  await expect(page.getByRole("button", { name: /^Harbour Tales, 2 books/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Hostile Pages, / })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Alone, / })).toContainText("Ben Ink");
  await expect(page.getByRole("button", { name: /^(Bomb|Drm|Comic), / })).toHaveCount(0);
  // Kindle (AZW3) and PDF books read like any other.
  await expect(page.getByRole("button", { name: /^The Kindle Fixture, / })).toContainText("Ada Quill");
  await expect(page.getByRole("button", { name: /^The PDF Fixture, / })).toContainText("Ada Quill");
  // The sample library sample library is still there, beside the book files.
  await expect(page.getByRole("button", { name: /^Salt and Cinder, / })).toBeVisible();
  await expect(page.locator(".fl-uploads:not(.fl-books-notices)")).toHaveCount(0);
  // Files that are not in the library are explained.
  const notices = page.getByRole("region", { name: "Books folder" });
  await expect(notices).toContainText("2 books could not be read: Bomb - Bad.epub, Drm - Bad.epub.");
  await expect(notices).toContainText("1 file is in a format FireLight can’t read yet (CBR): Comic - Ada Quill.cbr.");
  await page.screenshot({ path: `${SHOTS}/books-library.png` });
  // A series from the books' own metadata opens as a collection.
  await page.getByRole("button", { name: /^Harbour Tales, 2 books/ }).click();
  await expect(page.locator(".fl-collection-title")).toHaveText("Harbour Tales");
  await expect(page.locator(".fl-list-title")).toHaveText(["First Tide", "Second Tide"]);

  // Searching finds books by author, and books inside a collection by title.
  await page.getByRole("button", { name: "Back to library" }).click();
  const search = page.getByRole("searchbox", { name: "Search library" });
  const tiles = page.locator(".fl-shelf .fl-list-book");
  await search.fill("ben ink");
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAccessibleName(/^Alone, /);
  await search.fill("tide");
  await expect(page.locator(".fl-shelf .fl-list-title")).toHaveText(["First Tide", "Second Tide"]);
  await page.getByRole("button", { name: "Clear search" }).first().click();
  // Sorted by author's surname: Ben Ink, then Ada Quill, then Mal Ware, then books with no author.
  await page.getByRole("button", { name: /^Sort: / }).click();
  await page.getByRole("menuitemradio", { name: "Author" }).click();
  await page.keyboard.press("Escape");
  const names = await tiles.evaluateAll((books) => books.map((tile) => tile.getAttribute("aria-label") ?? ""));
  const at = (title: string) => names.findIndex((name) => name.startsWith(`${title},`));
  expect(at("Alone")).toBe(0);
  expect(at("The Lantern Keeper")).toBeGreaterThan(at("Alone"));
  expect(at("Hostile Pages")).toBeGreaterThan(at("The Lantern Keeper"));
  expect(at("Salt and Cinder")).toBeGreaterThan(at("Hostile Pages"));
  await page.screenshot({ path: `${SHOTS}/books-sorted-author.png` });

  // Only on this device: a collection with one of its two books downloaded shows just that book.
  await search.fill("first tide");
  await page.getByRole("button", { name: /^First Tide, / }).click();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await page.getByRole("button", { name: "Clear search" }).first().click();
  await page.getByRole("button", { name: /^Sort: / }).click();
  await page.getByRole("menuitemcheckbox", { name: "Only books on this device" }).click();
  await page.getByRole("menuitem", { name: "Close" }).click();
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAccessibleName(/^First Tide, /);
  await expect(page.getByRole("button", { name: /^Harbour Tales, / })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/books-on-device.png` });
});

test("a book file downloads on its own, opens at its first chapter and reads in both views", async ({ page, context }) => {
  await page.goto("/");
  await openTile(page, "The Lantern Keeper");
  // The body matter, not the copyright page; the book's own heading, no FireLight chapter label.
  await expect(page.getByRole("heading", { name: "Chapter One" })).toBeInViewport();
  await expect(page.locator(".fl-chapter-head")).toHaveCount(0);
  await expect(page.locator("p.fl-quote").first()).toBeAttached();
  await expect(page.locator("p.fl-line").first()).toBeAttached();
  await expect(page.locator("section.fl-chapter em", { hasText: "softly" }).first()).toBeAttached();
  await page.screenshot({ path: `${SHOTS}/books-reader-scroll.png` });
  // Only this book is on the device.
  const id = bookIdOf(page);
  await expect.poll(() => installed(page)).toEqual({ [id]: 4 });
  // An open book settles: no sync after sync while reading.
  let refreshes = 0;
  const count = (request: { url(): string }) => {
    if (request.url().includes("/api/library")) refreshes += 1;
  };
  page.on("request", count);
  await page.waitForTimeout(4000);
  page.off("request", count);
  expect(refreshes).toBeLessThanOrEqual(1);

  await readTo(page, 3, 6);
  await page.reload();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => topParagraph(page)).toBe("3:6");
  // Page view opens at the same place.
  await showReadingControls(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^3:6:/);
  await page.screenshot({ path: `${SHOTS}/books-reader-pages.png` });
  await showReadingControls(page);
  await page.getByRole("button", { name: "Switch to scroll" }).click();

  // Offline: a cold start opens it at the saved place.
  await showReadingControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  // A device that downloaded the book before covers existed gets the thumbnail on its next sync.
  expect(await storedCover(page, id, true)).toBe(true);
  await page.reload();
  await expect.poll(() => storedCover(page, id), { timeout: 20_000 }).toBe(true);
  await expect(page.locator(".fl-status")).toContainText("Downloaded books available offline", { timeout: 60_000 });
  await control("offline");
  await context.setOffline(true);
  try {
    const cold = await context.newPage();
    await cold.goto("/");
    await expect(cold.locator(".fl-status")).toContainText(/Offline|Can.t reach/);
    await loadedCover(cold.getByRole("region", { name: "Continue reading" }).locator(".fl-mini-cover"));
    await loadedCover(cold.getByRole("button", { name: /^The Lantern Keeper, / }).locator(".fl-cover"));
    await openTile(cold, "The Lantern Keeper");
    await expect.poll(() => topParagraph(cold)).toBe("3:6");
    await cold.close();
  } finally {
    await context.setOffline(false);
    await control("online");
  }
});

test("a hostile book file shows only its words: no scripts, frames, images or outside requests", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    // A library cover may load from a blob owned by this app's origin.
    if (url.origin !== "http://127.0.0.1:3400") outside.push(request.url());
  });
  await page.goto("/");
  await openTile(page, "Hostile Pages");
  await expect(page.getByText("Safe words stay.")).toBeVisible();
  await expect(page.getByText("A link and another.")).toBeVisible();
  await page.getByText("Safe words stay.").click();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  await expect(page.locator("section.fl-chapter").locator("script, iframe, img, object, embed, svg, a, style")).toHaveCount(0);
  expect(outside).toEqual([]);
});

test("an upgraded edition keeps the place; an interrupted download keeps the old copy readable", async ({ page }) => {
  await page.goto("/");
  await openTile(page, "The Lantern Keeper");
  const id = bookIdOf(page);
  await readTo(page, 3, 8);
  const quote = ((await page.locator('[data-c="3"][data-p="8"]').textContent()) ?? "").slice(0, 24);
  expect(quote.length).toBe(24);
  await showReadingControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect.poll(() => installed(page)).toEqual({ [id]: 4 });

  // The downloader replaces the file with a new edition (a foreword is added),
  // and its download is cut off.
  await control("books/upgrade");
  await page.route("**/api/books/*/chapters*", (route) => route.abort());
  await syncNow(page);
  await page.waitForTimeout(1000);
  await openTile(page, "The Lantern Keeper");
  await expect.poll(() => topParagraph(page)).toBe("3:8");
  await expect(page.getByRole("heading", { name: "Foreword" })).toHaveCount(0);
  expect(await installed(page)).toEqual({ [id]: 4 });

  // Downloads work again, but the open book keeps its text until it is closed.
  await page.unroute("**/api/books/*/chapters*");
  const synced = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 30_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await synced;
  await page.waitForTimeout(2000);
  expect(await installed(page)).toEqual({ [id]: 4 });
  await expect.poll(() => topParagraph(page)).toBe("3:8");

  // Another tab on this device installs the new edition while the book is open
  // here: this tab moves to the same passage in it.
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await syncNow(other);
  await expect.poll(() => installed(other), { timeout: 30_000 }).toEqual({ [id]: 5 });
  await other.close();
  const again = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 30_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await again;
  await expect.poll(() => topParagraph(page), { timeout: 15_000 }).toBe("4:8");
  await expect(page.locator('[data-c="4"][data-p="8"]')).toContainText(quote);
  // The foreword moved every chapter on by one: Chapter Two is now the fourth.
  await expect(page.locator('[data-c="4"][data-p="0"]')).toHaveText("Chapter Two");

  // Reopened later, the place is still found in the new edition.
  await showReadingControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await openTile(page, "The Lantern Keeper");
  await expect.poll(() => topParagraph(page)).toBe("4:8");
});

test("a book removed from the folder stays readable on a device that has it, until removed", async ({ page }) => {
  await page.goto("/");
  await openTile(page, "Alone");
  const id = bookIdOf(page);
  await showReadingControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect.poll(() => installed(page)).toMatchObject({ [id]: 2 });
  await control("books/remove");
  await syncNow(page);
  await listView(page);
  const alone = page.getByRole("button", { name: /^Alone, / });
  await expect(alone).toContainText("Removed from the books folder", { timeout: 30_000 });
  await openTile(page, "Alone");
  await expect(page.locator('[data-c="1"]').first()).toBeAttached();
  // Remove it from the device in its contents sheet.
  await showReadingControls(page);
  await page.getByRole("button", { name: "Contents and bookmarks" }).click();
  await page.getByRole("button", { name: "Remove download from this device" }).click();
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Alone, / })).toHaveCount(0);
});
