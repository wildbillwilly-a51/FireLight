import { expect, test, type BrowserContext } from "@playwright/test";
import { FIXTURE_COVER } from "../fixtures/cover.ts";

const BOOKS = "http://127.0.0.1:3400";
const CONTROL = "http://127.0.0.1:3401";
test.use({ baseURL: BOOKS });

function mockCoverArt(context: BrowserContext) {
  return context.route("https://assets.hardcover.app/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".png")) return route.fulfill({ body: FIXTURE_COVER, contentType: "image/png" });
    return route.fulfill({ status: 404 });
  });
}

test.beforeEach(({ context }) => mockCoverArt(context));

test("genre and featured list browsing open book details and the existing release search", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^The PDF Fixture, / })).toBeVisible();
  await page.getByRole("button", { name: "Discover", exact: true }).click();
  const browse = page.getByRole("region", { name: "Browse by genre" });
  const nav = page.getByRole("navigation", { name: "Discover navigation" });
  await expect(nav).toBeHidden();
  await expect(browse.getByRole("button", { name: "Romance", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "NPR’s Top 100 Science Fiction & Fantasy Books" })).toBeInViewport();
  await page.screenshot({ path: "test-results/screens/discover-genres-phone.png" });
  await browse.getByRole("button", { name: "Romance", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Romance", exact: true })).toBeVisible();
  const owned = page.getByRole("button", { name: /The PDF Fixture.*In library/ });
  await expect(owned).toBeVisible();
  const badge = owned.locator(".fl-cover-art .fl-discover-owned-badge");
  await expect(badge).toBeVisible();
  await expect(badge).toHaveCSS("border-radius", "50%");
  expect(await badge.evaluate((mark) => {
    const image = mark.parentElement!.querySelector("img")!;
    const box = image.getBoundingClientRect();
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    const artRight = box.left + (box.width + image.naturalWidth * scale) / 2;
    const artBottom = box.top + (box.height + image.naturalHeight * scale) / 2;
    const bounds = mark.getBoundingClientRect();
    return [Math.round(artRight - bounds.right), Math.round(artBottom - bounds.bottom)];
  })).toEqual([5, 5]);
  await expect(page.getByRole("button", { name: /The Midnight Orchard/ }).locator(".fl-discover-owned-badge")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/discover-owned-book-phone.png" });
  await expect(page.getByRole("button", { name: /The Great Gatsby/ })).toHaveCount(0);
  const hide = page.getByRole("button", { name: "Hide books I own" });
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  await expect(owned).toHaveCount(0);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("button", { name: /Catalog Book 25/ })).toBeVisible();
  await page.getByRole("button", { name: /The Midnight Orchard/ }).click();
  await page.getByRole("button", { name: "Find releases" }).click();
  const releases = page.getByRole("dialog", { name: "Find books" });
  await expect(releases.getByRole("checkbox", { name: "The Midnight Orchard (EPUB)" })).toBeVisible();
  await releases.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Find releases" })).toBeFocused();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");

  await page.setViewportSize({ width: 820, height: 1024 });
  await expect(nav).toBeHidden();
  await page.setViewportSize({ width: 1024, height: 820 });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("button", { name: "Browse", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("button", { name: "Genres", exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await nav.getByRole("button", { name: "Lists & prompts" }).click();
  await page.getByRole("button", { name: /NPR’s Top 100 Science Fiction & Fantasy Books/ }).click();
  await expect(page.getByRole("heading", { name: "NPR’s Top 100 Science Fiction & Fantasy Books" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Lists & prompts" })).toHaveAttribute("aria-current", "page");
  const rows = page.getByRole("main").getByRole("listitem");
  await expect(rows.first()).toContainText("The Midnight Orchard");
  await expect(rows.nth(1)).toContainText("A Quiet Harbour");
  await expect(page.getByRole("link", { name: "Original NPR list" })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/discover-featured-desktop.png" });

  await page.goto("/?discover=genres");
  await expect(browse.getByRole("button", { name: "Romance", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Browse", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("region", { name: "Trending", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/discover-browse-desktop.png" });
});

test("featured lists and popular collections use the existing phone and desktop Discover layouts", async ({ page }) => {
  await page.goto("/?discover=home");
  const preview = page.getByRole("region", { name: "Featured lists" });
  const rows = preview.locator(".fl-suggestion-row:visible");
  const seeAll = preview.getByRole("button", { name: "See all lists and reader prompts" });
  const picker = page.getByRole("combobox", { name: "Search by" });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveCSS("min-height", "44px");
  await page.setViewportSize({ width: 360, height: 800 });
  const smallFont = await page.addStyleTag({ content: "html { font-size: 14px }" });
  for (const option of ["book", "author", "series", "list", "prompt"]) {
    await picker.selectOption(option);
    const labelFits = await picker.evaluate(async (element: HTMLSelectElement) => {
      await document.fonts.ready;
      const style = getComputedStyle(element);
      const context = document.createElement("canvas").getContext("2d")!;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const contentWidth = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return context.measureText(element.selectedOptions[0].text).width + 2 <= contentWidth;
    });
    expect(labelFits).toBe(true);
  }
  const search = page.getByRole("searchbox", { name: "Search catalog" });
  expect(await search.evaluate((field) => {
    const form = field.closest("form")!;
    return field.getBoundingClientRect().width === form.clientWidth && form.scrollWidth === form.clientWidth;
  })).toBe(true);
  await smallFont.evaluate((style) => style.parentNode?.removeChild(style));
  await picker.selectOption("book");
  await page.setViewportSize({ width: 820, height: 1024 });
  await expect(rows).toHaveCount(4);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(rows).toHaveCount(4);
  await seeAll.click();
  await expect(page.getByRole("heading", { name: "Lists & prompts" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Popular lists" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Public list 21\b/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Load more" }).click();
  const lastList = page.getByRole("button", { name: /Public list 21\b/ });
  await lastList.click();
  await expect(page.getByRole("heading", { name: "Public list 21" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(lastList).toBeFocused();
  await expect(lastList).toBeInViewport();
  await page.getByRole("button", { name: "Reader prompts", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Most answered prompts" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Search by" })).toHaveValue("prompt");
  await page.getByRole("button", { name: /Favorite stand-alone fantasy/ }).click();
  await expect(page.getByRole("heading", { name: "Favorite stand-alone fantasy?" })).toBeVisible();
  await expect(page.getByRole("button", { name: /A Quiet Harbour.*8 recommendations/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Catalog Book 25/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("button", { name: /Catalog Book 25.*1 recommendation/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /A Quiet Harbour/ })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "View on Hardcover" })).toHaveAttribute("href", "https://hardcover.app/prompts/favorite-stand-alone-fantasy");
});

test("public list and prompt search preserves rank and hides unavailable collections", async ({ page }) => {
  await page.goto("/?discover=home");
  const query = page.getByRole("searchbox", { name: "Search catalog" });
  const kind = page.getByRole("combobox", { name: "Search by" });
  await kind.selectOption("list");
  await query.fill("cozy mystery");
  await query.press("Enter");
  const matches = page.getByRole("button", { name: /^Cozy Mystery/ });
  await expect(matches).toHaveCount(2);
  await expect(matches.first()).toContainText("@quill");
  await expect(matches.last()).toContainText("@arden");
  await expect(page.getByText(/Private collection|Hidden collection/)).toHaveCount(0);
  await matches.first().click();
  await expect(page.getByRole("heading", { name: "Cozy Mystery" })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByText(/no longer publicly available/)).toBeVisible();
  await expect(page.getByRole("button", { name: /The Orchard Trilogy/ })).toHaveCount(0);

  await kind.selectOption("prompt");
  await query.fill("standalone fantasy");
  await query.press("Enter");
  await expect(page.getByText("Private question")).toHaveCount(0);
  await page.getByRole("button", { name: /Favorite stand-alone fantasy/ }).click();
  await page.getByRole("button", { name: /A Quiet Harbour/ }).click();
  const find = page.getByRole("button", { name: "Find releases" });
  await find.click();
  const releases = page.getByRole("dialog", { name: "Find books" });
  await expect(releases.getByRole("searchbox")).toHaveValue("A Quiet Harbour Ada Quill");
  await releases.getByRole("button", { name: "Close", exact: true }).click();
  await expect(find).toBeFocused();
  await page.goBack();
  await expect(page.getByRole("button", { name: /A Quiet Harbour.*8 recommendations/ })).toBeFocused();

  await page.goto("/?discover=collection&kind=prompt&id=999");
  await expect(page.getByText(/no longer publicly available/)).toBeVisible();
  await expect(page.getByText("Private question")).toHaveCount(0);
});

test("the old featured bookmark preserves the original entries and source positions across pages", async ({ page }) => {
  await page.goto("/?discover=featured");
  const trilogy = page.getByRole("button", { name: /The Orchard Trilogy.*#3 in list/ });
  await expect(trilogy).toBeVisible();
  await expect(page.getByText("#4 in list", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Catalog Book 01.*#5 in list/ })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("button", { name: /Catalog Book 25.*#29 in list/ })).toBeVisible();
  await trilogy.click();
  await expect(page.getByRole("heading", { name: "The Orchard Trilogy" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save for later" })).toBeEnabled();
  for (const [id, title] of [[99387, "Hugo Award for Best Novel"], [96, "Pulitzer Prize Winning Fiction"]] as const) {
    await page.goto(`/?discover=collection&kind=list&id=${id}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByRole("button", { name: /The Orchard Trilogy/ })).toBeVisible();
    await expect(page.getByText(/#\d+ in list/)).toHaveCount(0);
  }
});

test("Discover remembers its layout and displays covers with cloth fallbacks", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Icon view. Switch to list view" }).click();
  const libraryThumb = page.locator(".fl-list-cover:not(.fl-stacked)").first();
  const geometry = (el: HTMLElement) => [el.offsetWidth, el.offsetHeight];
  await expect(libraryThumb).toBeVisible();
  const thumbSize = await libraryThumb.evaluate(geometry);
  await page.getByRole("button", { name: "Discover", exact: true }).click();

  const trend = page.getByRole("region", { name: "Trending", exact: true });
  const book = trend.getByRole("button", { name: /A Quiet Harbour/ });
  const image = book.locator("img");
  await expect(image).toHaveCSS("opacity", "1");
  await expect(image).toHaveCSS("object-fit", "contain");
  await expect(image).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(book.locator(".fl-cover")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(book.locator(".fl-cover")).toHaveCSS("box-shadow", "none");
  await expect(book.locator(".fl-cover-title")).toHaveCSS("visibility", "hidden");
  const missing = trend.getByRole("button", { name: /Orchard Lights/ });
  await expect(missing.locator("img")).toHaveCount(0);
  await expect(missing.locator(".fl-cover")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const failed = trend.getByRole("button", { name: /Moon Over the River/ }).locator("img");
  await expect(failed).toHaveJSProperty("complete", true);
  await expect(failed).toHaveCSS("opacity", "0");
  await expect(trend.getByRole("button", { name: /Moon Over the River/ }).locator(".fl-cover-title")).toHaveCSS("visibility", "visible");
  await page.screenshot({ path: "test-results/screens/discover-art-phone.png" });

  await trend.getByRole("button", { name: "Cover view. Switch to list view" }).click();
  await expect(book).toHaveClass(/fl-list-book/);
  expect(await book.locator(".fl-list-cover").evaluate(geometry)).toEqual(thumbSize);
  await expect(image).toHaveCSS("opacity", "1");
  await page.screenshot({ path: "test-results/screens/discover-list-phone.png" });
  await page.getByRole("button", { name: "See all New books" }).click();
  await expect(page.getByRole("button", { name: /The Midnight Orchard/ })).toHaveClass(/fl-list-book/);
  await page.reload();
  const restored = page.getByRole("button", { name: "List view. Switch to cover view" });
  await expect(restored).toBeVisible();
  await restored.click();
  const orchard = page.getByRole("button", { name: /The Midnight Orchard/ });
  await expect(orchard).toHaveClass("fl-discover-tile");
  await page.setViewportSize({ width: 1280, height: 900 });
  await orchard.click();
  const detail = page.locator(".fl-discover-book-head .fl-cover");
  await expect(detail.locator("img")).toHaveCSS("opacity", "1");
  await expect(detail).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.screenshot({ path: "test-results/screens/discover-detail-art-desktop.png" });
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("button", { name: "List view. Switch to icon view" })).toBeVisible();
});

test("Discover fills two cover rows on wider layouts and keeps compact phone previews", async ({ page }) => {
  await page.goto("/?discover=home");
  const trending = page.getByRole("region", { name: "Trending", exact: true });
  const recent = page.getByRole("region", { name: "New books", exact: true });
  const cards = "[data-catalog-book]";
  await expect(trending.locator(cards)).toHaveCount(4);
  await expect(recent.locator(cards)).toHaveCount(4);

  await page.setViewportSize({ width: 820, height: 1024 });
  await expect(trending.locator(cards)).toHaveCount(10);
  await expect(recent.locator(cards)).toHaveCount(10);
  await page.screenshot({ path: "test-results/screens/discover-previews-tablet.png" });

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(trending.locator(cards)).toHaveCount(14);
  await expect(recent.locator(cards)).toHaveCount(14);
  await page.screenshot({ path: "test-results/screens/discover-previews-desktop.png" });
  await recent.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/screens/discover-new-books-desktop.png" });

  const book = trending.getByRole("button", { name: /^Trending Preview 5\b/ });
  await book.click();
  await expect(page.getByRole("heading", { name: "Trending Preview 5", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(book).toBeFocused();

  const layout = trending.getByRole("button", { name: "Cover view. Switch to list view" });
  await layout.click();
  await expect(trending.locator(".fl-discover-row")).toHaveCount(8);
  await expect(recent.locator(".fl-discover-row")).toHaveCount(8);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(trending.locator(".fl-discover-row")).toHaveCount(4);
  await expect(recent.locator(".fl-discover-row")).toHaveCount(4);
});

test("Discover opens from both entry points and restores a browsed list", async ({ page }) => {
  await page.goto("/");
  const size = (el: HTMLInputElement) => ({ fontSize: getComputedStyle(el).fontSize, height: el.offsetHeight });
  const reference = await page.getByRole("searchbox", { name: "Search library" }).evaluate(size);
  await page.getByRole("button", { name: "Discover", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Discover", exact: true })).toBeVisible();
  expect(await page.getByRole("searchbox", { name: "Search catalog" }).evaluate(size)).toEqual(reference);
  await expect(page.getByRole("region", { name: "New books", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/discover-home-phone.png" });
  await page.getByRole("button", { name: "See all Trending" }).click();
  await page.getByRole("button", { name: "This week" }).click();
  await expect(page.getByRole("button", { name: "This week" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /Catalog Book 20/ })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  const last = page.getByRole("button", { name: /Catalog Book 25/ });
  await last.scrollIntoViewIfNeeded();
  const scroll = () => page.getByRole("main").evaluate((el) => el.scrollTop);
  const position = await scroll();
  expect(position).toBeGreaterThan(0);
  await last.click();
  await expect(page.getByRole("heading", { name: "Catalog Book 25" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("button", { name: "This week" })).toHaveAttribute("aria-pressed", "true");
  await expect(last).toBeInViewport();
  await expect(last).toBeFocused();
  expect(Math.abs(await scroll() - position)).toBeLessThan(8);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Find books" }).click();
  await page.getByRole("link", { name: "See all New books" }).click();
  await expect(page.getByRole("heading", { name: "New books", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Last 90 days" }).click();
  await expect(page.getByRole("button", { name: "Last 90 days" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /Earlier Than Autumn/ })).toBeVisible();
});

test("catalog details, release search and Saved work across browsers and offline", async ({ page, browser }) => {
  await page.goto("/?discover=home");
  const query = page.getByRole("searchbox", { name: "Search catalog" });
  await query.fill("Midnight");
  await query.press("Enter");
  await page.getByRole("button", { name: /The Midnight Orchard/ }).click();
  await expect(page.getByRole("heading", { name: "The Midnight Orchard", exact: true })).toBeVisible();
  await expect(page.getByRole("main").locator("img")).toHaveCSS("opacity", "1");
  await expect(page.getByText("A gardener finds a lost map beneath the oldest tree.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Orchard Stories · Book 2/ })).toBeVisible();
  await page.getByRole("button", { name: "Save for later" }).click();
  await expect(page.getByRole("button", { name: "Remove from Saved" })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/discover-detail-phone.png" });

  const queuedUrl = CONTROL + "/books/queued";
  const before = await (await page.request.get(queuedUrl)).json();
  const find = page.getByRole("button", { name: "Find releases", exact: true });
  await find.click();
  const releases = page.getByRole("dialog", { name: "Find books" });
  await expect(releases.getByRole("searchbox")).toHaveValue("The Midnight Orchard Ada Quill");
  await expect(releases.getByRole("checkbox", { name: "The Midnight Orchard (EPUB)" })).toBeVisible();
  await expect(releases.getByRole("button", { name: "Send to SABnzbd" })).toBeDisabled();
  await releases.getByRole("button", { name: "Close" }).click();
  await expect(find).toBeFocused();
  await find.click();
  await expect(releases).toBeVisible();
  await page.locator(".fl-find-backdrop").tap({ position: { x: 4, y: 4 } });
  await expect(releases).toHaveCount(0);
  await expect(find).toBeFocused();
  expect(await (await page.request.get(queuedUrl)).json()).toEqual(before);

  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "light" });
  try {
    await mockCoverArt(desktop.context());
    await desktop.goto(BOOKS + "/?discover=saved");
    const saved = desktop.getByRole("button", { name: /The Midnight Orchard/ });
    await expect(saved.locator("img")).toHaveCSS("opacity", "1");
    await desktop.screenshot({ path: "test-results/screens/discover-saved-desktop.png" });
    await desktop.getByRole("button", { name: "Cover view. Switch to list view" }).click();
    await expect(saved).toHaveClass(/fl-list-book/);
    await desktop.screenshot({ path: "test-results/screens/discover-list-desktop.png" });
    await desktop.waitForFunction(async () => Boolean(await (await caches.open("firelight-meta")).match("/__firelight/current-shell")));
    await desktop.context().setOffline(true);
    await desktop.reload();
    await expect(saved).toHaveClass(/fl-list-book/);
    await saved.click();
    await expect(desktop.getByText("A gardener finds a lost map beneath the oldest tree.")).toBeVisible();
    await expect(desktop.getByRole("main").locator("img")).toHaveCount(0);
    await expect(desktop.getByRole("button", { name: "Find releases" })).toBeDisabled();
  } finally {
    await desktop.close();
    await page.getByRole("button", { name: "Remove from Saved" }).click();
    await expect(page.getByRole("button", { name: "Save for later" })).toBeVisible();
  }
});

test("author and series catalog matches open their book lists", async ({ page }) => {
  await page.goto("/?discover=home");
  const query = page.getByRole("searchbox", { name: "Search catalog" });
  const kind = page.getByRole("combobox", { name: "Search by" });
  await kind.selectOption("author");
  await query.fill("Ada");
  await query.press("Enter");
  await page.getByRole("button", { name: "Ada Quill", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ada Quill" })).toBeVisible();
  await expect(page.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  await kind.selectOption("series");
  await query.fill("Orchard");
  await query.press("Enter");
  await page.getByRole("button", { name: "Orchard Stories", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Orchard Stories" })).toBeVisible();
  await expect(page.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
});

test("catalog search loads a second page and keeps the first page", async ({ page }) => {
  await page.goto("/?discover=home");
  const query = page.getByRole("searchbox", { name: "Search catalog" });
  await query.fill("Catalog");
  await query.press("Enter");
  const loadMore = page.getByRole("button", { name: "Load more" });
  await expect(page.getByRole("button", { name: /Catalog Book 20/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Catalog Book 21/ })).toHaveCount(0);
  const secondPage = page.waitForRequest((request) => request.url().includes("/api/discover?") &&
    new URL(request.url()).searchParams.get("page") === "2");
  await loadMore.click();
  await secondPage;
  await expect(page.getByRole("button", { name: /Catalog Book 25/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Catalog Book 01/ })).toHaveCount(1);
  await expect(loadMore).toHaveCount(0);
});

test.describe("catalog and release responses", () => {
  test.use({ serviceWorkers: "block" });

  test("full browse is available when the home previews are empty", async ({ page }) => {
    await page.route("**/api/discover?home=yes", (route) => route.fulfill({ json: { trending: [], recent: [] } }));
    await page.goto("/?discover=home");
    await expect(page.getByRole("button", { name: "See all Trending" })).toBeVisible();
    await page.getByRole("button", { name: "See all New books" }).click();
    await page.getByRole("button", { name: "Last 90 days" }).click();
    await expect(page.getByRole("button", { name: /Before the Rain/ })).toBeVisible();
  });

  test("a stalled Hardcover read retries within the catalog request", async ({ page }) => {
    await page.goto("/?discover=home");
    const query = page.getByRole("searchbox", { name: "Search catalog" });
    await query.fill("Stalled catalog");
    await query.press("Enter");
    await expect(page.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible({ timeout: 12_000 });
  });

  test("a rate-limited Hardcover read respects Retry-After", async ({ page }) => {
    await page.goto("/?discover=home");
    const query = page.getByRole("searchbox", { name: "Search catalog" });
    await query.fill("Busy catalog");
    await query.press("Enter");
    await expect(page.getByRole("button", { name: /The Midnight Orchard/ })).toBeVisible();
  });

  test("browser Back preserves a pending send and its receipt", async ({ page }) => {
    let begin!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => { begin = resolve; });
    const responseReady = new Promise<void>((resolve) => { finish = resolve; });
    await page.route("**/api/find-books", async (route) => {
      const request = route.request();
      if (request.method() === "POST" && Array.isArray(request.postDataJSON()?.ids)) {
        begin();
        await responseReady;
      }
      await route.continue();
    });
    await page.goto("/?discover=home");
    const query = page.getByRole("searchbox", { name: "Search catalog" });
    await query.fill("Midnight");
    await query.press("Enter");
    await page.getByRole("button", { name: /The Midnight Orchard/ }).click();
    await page.getByRole("button", { name: "Find releases", exact: true }).click();
    const releases = page.getByRole("dialog", { name: "Find books" });
    await releases.getByRole("checkbox", { name: "The Midnight Orchard (EPUB)" }).check();
    try {
      await releases.getByRole("button", { name: "Send to SABnzbd" }).click();
      await started;
      await page.goBack();
      await expect(page.getByRole("heading", { name: "Catalog results" })).toBeVisible();
      await expect(releases.getByRole("button", { name: "Sending…" })).toBeDisabled();
    } finally {
      finish();
    }
    await expect(releases.getByText("Sent to SABnzbd", { exact: true })).toBeVisible();
    await releases.getByRole("button", { name: "Close" }).click();
    await expect(releases).toHaveCount(0);
  });
});
