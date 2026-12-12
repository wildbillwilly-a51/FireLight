import { expect, test } from "@playwright/test";
import { showReadingControls } from "./reader-controls.ts";

test.use({ baseURL: "http://127.0.0.1:3400", serviceWorkers: "block" });

const audio = {
  id: "ab_library_resume",
  revision: "a".repeat(20),
  title: "The Listening Trial",
  narrator: "Fixture Narrator",
  hardcoverId: 21,
  bookId: null,
  duration: 300,
  bytes: 1024,
  chapters: [{ title: "First", start: 0 }, { title: "Second", start: 100 }],
};

test("Library shares Continue Reading across formats and Discover browses without a resume shelf", async ({ page }) => {
  await page.route((url) => url.pathname === "/api/library", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), audiobooks: [audio] } });
  });
  const place = { seconds: 150, device: "test-listener", updatedAt: Date.now() - 60_000 };
  await page.route((url) => url.pathname === "/api/audiobook/position", (route) =>
    route.fulfill({ json: { place, places: { [audio.id]: place } } }));
  await page.route((url) => url.pathname === "/api/sync", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({ json: { results: route.request().postDataJSON().operations } });
      return;
    }
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), positions: [] } });
  });
  await page.route("**/api/my-reads", (route) => route.request().method() === "POST"
    ? route.fulfill({ json: { entries: [], results: route.request().postDataJSON().operations } })
    : route.continue());

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  const resume = page.getByRole("region", { name: "Continue reading" });
  const books = page.getByRole("region", { name: "Your books" });
  await expect(resume).toContainText("The Listening Trial");
  await expect(resume).toContainText("Audiobook · Chapter 2 · 50%");
  await expect(page.getByRole("region", { name: "Audiobooks", exact: true })).toHaveCount(0);
  const tile = books.getByRole("button", { name: /The Listening Trial, Audiobook, 50% listened/ });
  await expect(tile).toHaveClass("fl-grid-book");
  await page.getByRole("button", { name: /Switch to list view/ }).click();
  await expect(tile).toHaveClass("fl-list-book");
  const search = page.getByRole("searchbox", { name: "Search library" });
  await search.fill("Fixture Narrator");
  await expect(tile).toBeVisible();
  await expect(books.getByRole("button")).toHaveCount(1);
  await expect(resume).toHaveCount(0);
  await search.clear();
  const control = (label: string) => page.getByRole("button", { name: label, exact: true });
  const arrow = control("Choose format");
  const formats = page.getByRole("menu", { name: "Format", exact: true });
  await control("All. Switch to Ebooks").click();
  await expect(tile).toHaveCount(0);
  await expect(books.getByRole("button", { name: /^Salt and Cinder,/ })).toBeVisible();
  await control("Ebooks. Switch to Audiobooks").click();
  await expect(tile).toBeVisible();
  await expect(books.getByRole("button", { name: /^Salt and Cinder,/ })).toHaveCount(0);
  await arrow.click();
  await expect(formats.getByRole("menuitemradio", { name: "Audiobooks" })).toBeFocused();
  await formats.getByRole("menuitem", { name: "Close" }).click();
  await expect(arrow).toBeFocused();
  await arrow.click();
  await page.getByRole("searchbox", { name: "Search library" }).click();
  await expect(formats).toHaveCount(0);
  await arrow.click();
  await formats.getByRole("menuitemradio", { name: "All", exact: true }).click();
  await expect(control("All. Switch to Ebooks")).toBeVisible();

  await resume.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("heading", { name: audio.title })).toBeVisible();
  await expect(page).toHaveURL(/audiobook=ab_library_resume/);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await books.getByRole("button", { name: /^Salt and Cinder,/ }).click();
  await expect(page.locator(".fl-reader")).toBeVisible();
  const contents = page.getByRole("button", { name: "Contents and bookmarks" });
  if (!await contents.isVisible()) await showReadingControls(page);
  await contents.click();
  await page.getByRole("dialog", { name: "Contents and bookmarks" }).locator(".fl-contents-row").nth(1).click();
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^2:/);
  await showReadingControls(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(resume).toContainText("Salt and Cinder");

  await page.getByRole("button", { name: "Discover", exact: true }).click();
  const overview = page.getByRole("navigation", { name: "Discover sections" }).getByRole("button", { name: "Overview" });
  const genres = page.getByRole("region", { name: "Browse by genre" });
  const trending = page.getByRole("region", { name: "Trending", exact: true });
  const recent = page.getByRole("region", { name: "New books", exact: true });
  const audioOnly = page.getByRole("button", { name: /The Audio Orchard/ });
  await expect(overview).toHaveAttribute("aria-current", "page");
  await expect(trending.getByRole("button", { name: /A Quiet Harbour/ })).toBeVisible();

  await control("All. Switch to Ebooks").click();
  await expect(trending.getByRole("button", { name: /A Quiet Harbour/ })).toBeVisible();
  await expect(recent.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  await expect(audioOnly).toHaveCount(0);

  await control("Ebooks. Switch to Audiobooks").click();
  await expect(overview).toHaveAttribute("aria-current", "page");
  await expect(trending.getByRole("button", { name: /The Audio Orchard/ })).toBeVisible();
  await expect(trending.getByRole("button", { name: /A Quiet Harbour/ })).toHaveCount(0);
  await expect(recent.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Featured lists" })).toBeVisible();
  await expect(resume).toHaveCount(0);

  await genres.getByRole("button", { name: "Fantasy", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Fantasy", exact: true })).toBeVisible();
  await expect(control("Audiobooks. Switch to All")).toBeVisible();
  await expect(page.getByRole("button", { name: /The Midnight Orchard.*In audio library/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Catalog Book 01/ })).toHaveCount(0);
  await overview.click();
  await trending.getByRole("button", { name: "See all Trending" }).click();
  await expect(audioOnly).toBeVisible();
  await control("Audiobooks. Switch to All").click();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(audioOnly).toBeVisible();
  await control("All. Switch to Ebooks").click();
  await expect(audioOnly).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Catalog Book 01/ })).toBeVisible();
  await control("Sort: Recommended").click();
  const sort = page.getByRole("menu", { name: "Sort and show" });
  await sort.getByRole("menuitemradio", { name: "Title" }).click();
  await sort.getByRole("menuitem", { name: "Close" }).click();
  await expect(control("Sort: Title")).toBeFocused();
  await expect(page.getByRole("region", { name: "Audiobooks", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Resume.*The Listening Trial/ })).toHaveCount(0);
  await page.goto("/?discover=search&kind=audiobook&q=Midnight");
  await page.getByRole("button", { name: /The Midnight Orchard.*In audio library/ }).click();
  await expect(page.getByRole("button", { name: "Listen in FireLight" })).toBeVisible();
});
