import { expect, test } from "@playwright/test";
import { FIXTURE_COVER } from "../fixtures/cover.ts";

test.use({ baseURL: "http://127.0.0.1:3400", serviceWorkers: "block", actionTimeout: 12_000 });

test("Explore combines filters, retains Back and reload, and opens the existing release search", async ({ page }) => {
  await page.route("https://assets.hardcover.app/**", (route) =>
    route.fulfill({ body: FIXTURE_COVER, contentType: "image/png" }));
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^The PDF Fixture, / })).toBeVisible();
  await page.getByRole("button", { name: "Discover", exact: true }).click();
  await expect(page.getByRole("button", { name: "Explore filters" })).toBeInViewport();
  await page.getByRole("button", { name: "Explore filters" }).click();
  const filters = page.getByRole("button", { name: /^Filters/ });
  const dialog = page.getByRole("dialog", { name: "Explore filters" });
  const genre = dialog.getByRole("combobox", { name: "Genre", exact: true });
  await filters.click();
  await genre.selectOption("Fantasy");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(filters).toBeFocused();

  await filters.click();
  await expect(dialog.getByRole("button", { name: "Remove Fantasy from Genre" })).toHaveCount(0);
  await genre.selectOption("Fantasy");
  await page.mouse.click(2, 2);
  await expect(dialog).toBeHidden();
  await expect(filters).toBeFocused();

  await filters.click();
  await dialog.getByRole("combobox", { name: "Interest" }).focus();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, value: 390 });
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => {
    const bounds = await dialog.boundingBox();
    return bounds ? bounds.y + bounds.height : Infinity;
  }).toBeLessThanOrEqual(390);
  await expect(dialog.getByRole("button", { name: "Apply filters" })).toBeInViewport();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(filters).toBeFocused();

  await filters.click();
  await expect(dialog.getByRole("button", { name: "Remove Fantasy from Genre" })).toHaveCount(0);
  await expect(genre).toHaveCSS("height", "36px");
  await expect(genre).toHaveCSS("font-size", "16px");
  await expect(filters).toHaveCSS("min-height", "44px");
  await genre.selectOption("Fantasy");
  await genre.selectOption("Romance");
  await dialog.getByRole("combobox", { name: "Mood", exact: true }).selectOption("lighthearted");
  await dialog.getByRole("combobox", { name: "Interest" }).fill("Found Family");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.getByRole("combobox", { name: "Audience", exact: true }).selectOption("young");
  await dialog.getByLabel("Maximum pages").fill("350");
  await dialog.getByRole("combobox", { name: "Edition language", exact: true }).selectOption("en");
  await dialog.getByRole("checkbox", { name: "Hide books I own" }).check();
  await dialog.locator(".fl-explore-fields").evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ path: "test-results/screens/explore-filters-phone.png" });
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/discover=explore.*genres=Fantasy.*moods=lighthearted.*topics=found\+family.*maxPages=350/);
  const main = page.getByRole("main");
  await expect(main).toBeFocused();
  const detail = main.getByRole("button", { name: /The Midnight Orchard/ });
  await expect(detail).toContainText("220 pages");
  await expect(main.getByRole("button", { name: /The Great Gatsby|The PDF Fixture/ })).toHaveCount(0);
  const load = main.getByRole("button", { name: "Load more" });
  await load.click();
  await load.click();
  await expect(main.getByRole("button", { name: /Catalog Book 25/ })).toBeVisible();

  await detail.click();
  await main.getByRole("button", { name: "Find releases" }).click();
  const releases = page.getByRole("dialog", { name: "Find books" });
  await expect(releases.getByRole("checkbox", { name: "The Midnight Orchard (EPUB)" })).toBeVisible();
  await releases.getByRole("button", { name: "Close" }).click();
  const tag = main.getByRole("region", { name: "Explore by tag" }).getByRole("button", { name: "lighthearted" });
  await tag.click();
  await expect(page).toHaveURL(/discover=explore&moods=lighthearted$/);
  await page.goBack();
  await expect(tag).toBeVisible();
  await main.getByRole("button", { name: "Back", exact: true }).click();
  await expect(main.getByRole("button", { name: "Remove Fantasy" })).toBeVisible();
  await page.reload();
  await expect(main.getByRole("button", { name: "Remove Young Adult" })).toBeVisible();
  await expect(detail).toBeVisible();
  await main.getByRole("button", { name: "Remove found family" }).click();
  await expect(page).not.toHaveURL(/topics=/);
  await main.getByRole("button", { name: "Remove Romance" }).click();
  await expect(main.getByRole("button", { name: "Remove Fantasy" })).toBeVisible();
  await expect(page).not.toHaveURL(/genres=Romance/);

  const sidebar = page.getByRole("complementary", { name: "Explore filters" });
  await page.setViewportSize({ width: 820, height: 1024 });
  await expect(sidebar).toBeHidden();
  await page.setViewportSize({ width: 1024, height: 820 });
  await expect(sidebar).toHaveCount(1);
  await expect(sidebar).toBeVisible();
  await expect(filters).toBeHidden();
  await expect(detail).toBeVisible();
  const grid = main.locator(".fl-discover-grid");
  expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBeGreaterThanOrEqual(4);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(sidebar.getByLabel("Maximum pages")).toHaveValue("350");
  await sidebar.getByLabel("Minimum pages").fill("500");
  await sidebar.getByRole("button", { name: "Apply filters" }).click();
  await expect(sidebar.getByRole("alert")).toContainText("Minimums must be at or below maximums");
  await sidebar.getByLabel("Minimum pages").fill("150");
  await sidebar.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/minPages=150&maxPages=350/);
  await expect(detail).toBeVisible();
  await page.screenshot({ path: "test-results/screens/explore-desktop.png" });
});

test("Explore handles an empty result and validates direct requests", async ({ page }) => {
  await page.goto("/?discover=explore&topics=absent+topic");
  await expect(page.getByText("No books found.")).toBeVisible();
  const account = await (await page.request.get("/api/account")).json();
  const headers = { "X-FireLight-Account": account.id };
  const attack = new URLSearchParams({ explore: "yes", topics: "family` || pages:>0" });
  expect((await page.request.get("/api/discover?" + attack, { headers })).status()).toBe(400);
  expect((await page.request.get("/api/discover?explore=yes&page=41", { headers })).status()).toBe(400);
});

test("Explore combines literary type, book type and pace with existing filters and keeps their URL state", async ({ page }) => {
  await page.goto("/?discover=explore");
  const launch = page.getByRole("button", { name: /^Filters/ });
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "Explore filters" });
  const literaryType = dialog.getByRole("combobox", { name: "Fiction or nonfiction" });
  const bookType = dialog.getByRole("combobox", { name: "Book type" });
  const pace = dialog.getByRole("combobox", { name: "Pace" });
  await expect(literaryType).toHaveCSS("height", "36px");
  await expect(bookType).toHaveCSS("font-size", "16px");
  await expect(pace).toHaveCSS("height", "36px");
  await literaryType.selectOption("fiction");
  await bookType.selectOption("novella");
  await dialog.getByRole("combobox", { name: "Genre", exact: true }).selectOption("Fantasy");
  await dialog.getByRole("combobox", { name: "Mood", exact: true }).selectOption("lighthearted");
  await dialog.getByRole("combobox", { name: "Edition language", exact: true }).selectOption("en");
  await pace.selectOption("fast");
  await pace.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/screens/explore-pace-phone.png" });
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/literaryType=fiction&bookType=novella/);
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  await expect(main.getByRole("button", { name: /A Short History of Lanterns/ })).toHaveCount(0);
  await expect(main.getByRole("button", { name: /The Slow Orchard/ })).toHaveCount(0);
  await main.getByRole("button", { name: "Load more" }).click();
  await main.getByRole("button", { name: "Load more" }).click();
  await expect(main.getByRole("button", { name: /Catalog Book 25/ })).toBeVisible();

  await page.reload();
  await expect(main.getByRole("button", { name: "Remove Novella" })).toBeVisible();
  await expect(main.getByRole("button", { name: "Remove Fast pace" })).toBeVisible();
  await main.getByRole("button", { name: "Remove Fast pace" }).click();
  await expect(page).not.toHaveURL(/pace=/);
  await expect(main.getByRole("button", { name: /The Slow Orchard/ })).toBeVisible();
  await main.getByRole("button", { name: "Remove Fiction" }).click();
  await expect(page).not.toHaveURL(/literaryType=/);
  await page.setViewportSize({ width: 1280, height: 900 });
  const sidebar = page.getByRole("complementary", { name: "Explore filters" });
  await expect(sidebar.getByRole("combobox", { name: "Book type" })).toHaveValue("novella");
  await sidebar.getByRole("button", { name: "Reset filters" }).click();
  await sidebar.getByRole("combobox", { name: "Fiction or nonfiction" }).selectOption("nonfiction");
  await sidebar.getByRole("combobox", { name: "Book type" }).selectOption("book");
  await sidebar.getByRole("button", { name: "Apply filters" }).click();
  await expect(main.getByRole("button", { name: /A Short History of Lanterns/ })).toBeVisible();
  await expect(main.getByRole("button", { name: /The Midnight Orchard/ })).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/explore-book-types-desktop.png" });

  await page.goto("/?discover=explore&bookType=collection");
  await expect(main.getByRole("button", { name: /The Orchard Trilogy/ })).toBeVisible();
  await page.goto("/?discover=explore&pace=slow");
  await expect(sidebar.getByRole("combobox", { name: "Pace" })).toHaveValue("slow");
  await expect(main.getByRole("button", { name: /The Slow Orchard/ })).toBeVisible();
  await expect(main.getByRole("button", { name: /The Midnight Orchard/ })).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/explore-pace-desktop.png" });
});

test("Explore offers specific moods and finds them with or without pace", async ({ page }) => {
  await page.goto("/?discover=explore");
  const launcher = page.getByRole("button", { name: /^Filters/ });
  await launcher.click();
  const dialog = page.getByRole("dialog", { name: "Explore filters" });
  const moods = dialog.getByRole("combobox", { name: "Mood", exact: true });
  await expect(moods.locator('optgroup[label="More specific moods"] option')).toHaveText([
    "Cozy", "Romantic", "Suspenseful", "Thought-provoking",
  ]);
  await expect(moods).toHaveCSS("height", "36px");
  await moods.selectOption("Cozy");
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  const main = page.getByRole("main");
  await expect(page).toHaveURL(/moods=Cozy$/);
  await expect(main.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  await expect(main.getByRole("button", { name: /Catalog Book 01/ })).toHaveCount(0);
  await expect(main.getByRole("button", { name: /The Slow Orchard/ })).toHaveCount(0);

  await launcher.click();
  await dialog.getByRole("combobox", { name: "Pace" }).selectOption("fast");
  await expect(dialog.getByRole("button", { name: "Remove Cozy from Mood" })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/explore-specific-moods-phone.png" });
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/moods=Cozy.*pace=fast/);
  await expect(main.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  const sidebar = page.getByRole("complementary", { name: "Explore filters" });
  await expect(sidebar.getByRole("button", { name: "Remove Cozy from Mood" })).toBeVisible();
  await expect(sidebar.getByRole("combobox", { name: "Pace" })).toHaveValue("fast");
  await page.screenshot({ path: "test-results/screens/explore-specific-moods-desktop.png" });

  await page.goto("/?discover=explore&moods=Thought-Provoking");
  await expect(main.getByRole("button", { name: "Remove Thought-provoking" })).toBeVisible();
  await expect(main.getByRole("button", { name: /A Short History of Lanterns/ })).toBeVisible();
});
