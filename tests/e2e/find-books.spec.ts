import { expect, test, type Page } from "@playwright/test";

const BOOKS = "http://127.0.0.1:3400";
const CONTROL = "http://127.0.0.1:3401";
test.use({ baseURL: BOOKS });

function more(page: Page) {
  return page.getByRole("button", { name: "More", exact: true });
}

async function findBooks(page: Page) {
  await more(page).click();
  await page.getByRole("menuitem", { name: "Find books" }).click();
  return page.getByRole("dialog", { name: "Find books" });
}

async function accountHeaders(page: Page, base = BOOKS) {
  const account = await page.request.get(base + "/api/account");
  const body = await account.json();
  return { "X-FireLight-Account": body.id, Origin: base };
}

test("empty Find books offers both catalog lists and searches a pick without sending it", async ({ page }) => {
  await page.goto("/");
  const dialog = await findBooks(page);
  const field = dialog.getByRole("searchbox");
  const trending = dialog.getByRole("region", { name: "Trending", exact: true });
  const recent = dialog.getByRole("region", { name: "New books", exact: true });
  await expect(field).toHaveValue("");
  await expect(trending.getByRole("button")).toHaveText([/A Quiet Harbour/, /Orchard Lights/, /The North Road/, /Moon Over the River/]);
  await expect(recent.getByRole("button")).toHaveText([/The Midnight Orchard/, /Before the Rain/, /The Brightest Hour/, /The Library at the Edge of the World/]);
  const queuedBefore = await (await page.request.get(CONTROL + "/books/queued")).json();
  await page.screenshot({ path: "test-results/screens/find-books-discovery-phone.png" });

  const top = await field.evaluate((element) => element.getBoundingClientRect().top);
  await recent.getByRole("button").last().scrollIntoViewIfNeeded();
  await expect(recent.getByRole("button").last()).toBeInViewport();
  expect(await field.evaluate((element) => element.getBoundingClientRect().top)).toBe(top);

  await trending.getByRole("button", { name: /A Quiet Harbour/ }).tap();
  await expect(field).toHaveValue("A Quiet Harbour Ada Quill");
  await expect(dialog.getByRole("checkbox", { name: "A Quiet Harbour (EPUB)" })).toBeVisible();
  await expect(trending).toBeHidden();
  await field.fill("");
  await field.press("Tab");
  await expect(recent).toBeVisible();
  await recent.getByRole("button", { name: /The Midnight Orchard/ }).tap();
  await expect(field).toHaveValue("The Midnight Orchard Ada Quill");
  await expect(dialog.getByRole("checkbox", { name: "The Midnight Orchard (EPUB)" })).toBeVisible();
  await expect(recent).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Send to SABnzbd" })).toBeDisabled();
  expect(await (await page.request.get(CONTROL + "/books/queued")).json()).toEqual(queuedBefore);
  await page.locator(".fl-find-backdrop").tap({ position: { x: 4, y: 4 } });
  await expect(dialog).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

test.describe("catalog outage", () => {
  test.use({ serviceWorkers: "block" });

  test("an unavailable catalog does not interrupt manual search", async ({ page }) => {
    await page.route("**/api/find-books/discovery", (route) => route.fulfill({ status: 503 }));
    await page.goto("/");
    const dialog = await findBooks(page);
    await expect(dialog.getByRole("status")).toHaveText("Book discovery is unavailable. You can still search.");
    const field = dialog.getByRole("searchbox");
    await field.fill("Lantern");
    await field.press("Enter");
    await expect(dialog.getByRole("checkbox", { name: "Lantern Tales (EPUB)" })).toBeVisible();
  });
});

test("Find books searches and sends selected releases once with per-release results", async ({ page }) => {
  await page.goto("/");
  const librarySearch = page.getByRole("searchbox", { name: "Search library" });
  const dimensions = (input: HTMLInputElement) => ({ fontSize: getComputedStyle(input).fontSize, height: input.offsetHeight });
  const reference = await librarySearch.evaluate(dimensions);
  const dialog = await findBooks(page);
  const field = dialog.getByRole("searchbox", { name: "Title or author" });
  await expect(dialog).toBeFocused();
  await expect(field).not.toBeFocused();
  expect(await field.evaluate(dimensions)).toEqual(reference);
  await field.fill("Unavailable");
  await field.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText("Couldn’t search NZBHydra2. Try again shortly.");
  await field.fill("No matches");
  await field.press("Enter");
  await expect(dialog.getByText("No ebook releases found.")).toBeVisible();
  await field.fill("Lantern");
  await field.press("Enter");
  const releases = dialog.getByRole("checkbox");
  await expect(releases).toHaveCount(2);
  await expect(field).not.toBeFocused();
  await expect(releases.first()).toHaveAccessibleName("Lantern Tales (EPUB)");
  await expect(dialog.getByText("EPUB · 1.4 MB")).toBeVisible();
  await releases.first().check();
  await releases.nth(1).check();
  await expect(dialog.getByRole("button", { name: "Private", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "Private", exact: true })).toHaveCSS("min-height", "44px");
  const sent = page.waitForRequest((req) => req.url().endsWith("/api/find-books") && Array.isArray(req.postDataJSON()?.ids));
  await dialog.getByRole("button", { name: "Send 2 to SABnzbd" }).click();
  const data = (await sent).postDataJSON();
  const headers = await accountHeaders(page);
  const replays = await Promise.all([1, 2].map(() => page.request.post("/api/find-books", { data, headers })));
  for (const reply of replays) expect((await reply.json()).outcomes.map(({ status }: { status: string }) => status)).toEqual(["sent", "rejected"]);
  await expect(dialog.getByText("Sent to SABnzbd", { exact: true })).toBeVisible();
  await expect(dialog.getByText("SABnzbd did not accept this release")).toBeVisible();
  const queued = await (await page.request.get(CONTROL + "/books/queued")).json() as string[];
  expect(queued.filter((id) => id === "success" || id === "no-space").sort()).toEqual(["no-space", "success"]);
  await page.screenshot({ path: "test-results/screens/find-books-phone.png" });
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  await expect(releases.first()).toBeDisabled();
  await expect(releases.nth(1)).toBeEnabled();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

test("completed Find books jobs and direct downloads use the selected library", async ({ page }) => {
  await page.goto("/");
  const admin = await accountHeaders(page);
  const titles = async (headers: Record<string, string>) => {
    const response = await page.request.get("/api/library?refresh=1&formats=prose,blocks1", { headers });
    expect(response.ok()).toBe(true);
    const result = await response.json() as { series: Array<{ sourceId?: string; books: Array<{ id: string; title: string }> }> };
    return result.series.flatMap(series => series.books.map(book => ({ ...book, sourceId: series.sourceId })));
  };
  for (const [query, scope] of [["Destination Private", "private"], ["Destination Shared", "shared"]] as const) {
    const dialog = await findBooks(page);
    const search = dialog.getByRole("searchbox");
    await search.fill(query);
    await search.press("Enter");
    await dialog.getByRole("checkbox", { name: query + " (EPUB)" }).check();
    if (scope === "shared") await dialog.getByRole("button", { name: "Shared library", exact: true }).click();
    const sent = page.waitForRequest(request => request.url().endsWith("/api/find-books") && Array.isArray(request.postDataJSON()?.ids));
    await dialog.getByRole("button", { name: "Send to SABnzbd" }).click();
    expect((await sent).postDataJSON().destination).toBe(scope);
    await expect(dialog.getByText("Sent to SABnzbd", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
  }
  const sharedSource = "uploads_shared";
  const privateSource = "uploads_" + admin["X-FireLight-Account"];
  await expect.poll(async () => (await titles(admin)).filter(book => book.title === "A Routed Book").map(book => book.sourceId).sort())
    .toEqual([sharedSource, privateSource].sort());
  const uploaded = (await titles(admin)).filter(book => book.title === "A Routed Book");
  expect(new Set(uploaded.map(book => book.id)).size).toBe(2);

  await more(page).click();
  await page.getByRole("menuitem", { name: "Import downloads", exact: true }).click();
  const inbox = page.getByRole("dialog", { name: "Import downloads" });
  await expect(inbox.getByRole("button", { name: "Private", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(inbox.getByRole("radio", { name: "A Download from Hydra.epub" })).toBeVisible();
  await expect(inbox.getByRole("radio")).toHaveCount(1);
  await page.locator(".fl-find-backdrop").tap({ position: { x: 4, y: 4 } });
  await expect(inbox).toBeHidden();
  await expect(more(page)).toBeFocused();
  await more(page).click();
  await page.getByRole("menuitem", { name: "Import downloads", exact: true }).click();
  await inbox.getByRole("radio", { name: "A Download from Hydra.epub" }).check();
  await inbox.getByRole("button", { name: "Shared library", exact: true }).click();
  await inbox.getByRole("button", { name: "Add to library", exact: true }).click();
  await expect(inbox.getByText("Added to Shared library.")).toBeVisible();
  await inbox.getByRole("button", { name: "Close", exact: true }).click();
  await expect(more(page)).toBeFocused();
  expect((await titles(admin)).find(book => book.title === "A Download from Hydra")?.sourceId).toBe(sharedSource);

  try {
    await page.request.post(CONTROL + "/grant/reader-two/uploads_shared");
    await page.request.post(CONTROL + "/user/reader-two");
    const reader = await accountHeaders(page);
    const privateId = uploaded.find(book => book.sourceId === privateSource)!.id;
    expect((await titles(reader)).filter(book => book.title === "A Routed Book").map(book => book.sourceId)).toEqual([sharedSource]);
    expect((await page.request.get("/api/books/" + privateId + "/chapters?numbers=1", { headers: reader })).status()).toBe(404);
    expect((await page.request.get("/api/books/downloads", { headers: reader })).status()).toBe(403);
  } finally {
    await page.request.post(CONTROL + "/user/test-owner");
    await page.request.post(CONTROL + "/revoke/reader-two/uploads_shared");
  }
});

for (const { width, height, unobscured } of [
  { width: 390, height: 844, unobscured: 444 },
  { width: 844, height: 390, unobscured: 150 },
]) {
  test(`Find books fits above an unreported keyboard at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const dialog = await findBooks(page);
    const field = dialog.getByRole("searchbox", { name: "Title or author" });
    const search = dialog.getByRole("button", { name: "Search", exact: true });
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    await field.tap();
    await expect(field).toBeFocused();
    await field.fill("Lantern");

    // Cover the keyboard area without updating the browser's viewport metrics.
    await page.evaluate((top) => {
      const keyboard = document.createElement("div");
      keyboard.dataset.testid = "keyboard-cover";
      keyboard.setAttribute("aria-hidden", "true");
      keyboard.textContent = "Keyboard area (simulated)";
      Object.assign(keyboard.style, {
        position: "fixed", inset: `${top}px 0 0`, zIndex: "1000",
        background: "#3e4148", color: "white", padding: "12px", textAlign: "center",
      });
      document.body.append(keyboard);
    }, unobscured);
    for (const target of [field, search, close, dialog]) {
      expect(await target.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(unobscured);
    }
    await page.screenshot({ path: `test-results/screens/find-books-keyboard-${width}.png` });
    await search.tap();
    await page.getByTestId("keyboard-cover").evaluate((element) => element.remove());
    const releases = dialog.getByRole("list", { name: "Ebook releases" });
    await expect(releases).toBeVisible();

    await field.tap();
    await expect(releases).toBeHidden();
    await field.press("Enter");
    await expect(releases).toBeVisible();
    await expect(field).not.toBeFocused();
    await close.tap();
    await expect(more(page)).toBeFocused();
  });
}

test("Find books follows a reported viewport pan and keeps its results inside the visible area", async ({ page }) => {
  await page.goto("/");
  const height = await page.evaluate(() => document.documentElement.clientHeight);
  const dialog = await findBooks(page);
  const field = dialog.getByRole("searchbox", { name: "Title or author" });
  const search = dialog.getByRole("button", { name: "Search", exact: true });
  const setViewport = (visibleHeight: number, offsetTop: number, event: "resize" | "scroll") =>
    page.evaluate(({ visibleHeight, offsetTop, event }) => {
      // Emulate the visual-only resize used by a mobile software keyboard.
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { value: visibleHeight, configurable: true },
        offsetTop: { value: offsetTop, configurable: true },
      });
      viewport.dispatchEvent(new Event(event));
    }, { visibleHeight, offsetTop, event });
  const bounds = () => dialog.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top, bottom };
  });

  await expect(dialog).toBeFocused();
  // Model a cutout that stays fixed on the screen when the viewport pans.
  const safeTop = 52;
  await dialog.evaluate((element, top) => element.style.setProperty("--fl-find-safe-area-top", `${top}px`), safeTop);
  const resting = await bounds();
  expect(resting.top).toBe(safeTop + 8);
  await field.tap();
  await expect(field).toBeFocused();
  const visible = 194 + safeTop;
  await setViewport(visible, 0, "resize");
  await expect.poll(async () => (await bounds()).bottom).toBeLessThanOrEqual(visible);
  await setViewport(visible, 36, "scroll");
  await expect.poll(async () => (await bounds()).top).toBe(resting.top + 36);

  await field.fill("Lantern");
  const searchBox = await search.boundingBox();
  expect(searchBox && searchBox.y + searchBox.height).toBeLessThanOrEqual(visible + 36);
  await page.screenshot({ path: "test-results/screens/find-books-keyboard-viewport.png" });
  await search.tap();
  await expect(dialog.getByRole("checkbox", { name: "Lantern Tales (EPUB)" })).toBeVisible();
  await expect(field).not.toBeFocused();
  expect((await bounds()).bottom).toBeLessThanOrEqual(visible + 36);
  const list = dialog.getByRole("list", { name: "Ebook releases" });
  const fieldTop = await field.evaluate((element) => element.getBoundingClientRect().top);
  expect(await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  })).toBeGreaterThan(0);
  expect(await field.evaluate((element) => element.getBoundingClientRect().top)).toBe(fieldTop);
  await setViewport(height, 0, "resize");
  await expect.poll(async () => (await bounds()).top).toBe(resting.top);
  await dialog.getByRole("button", { name: "Close", exact: true }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

test.describe("desktop input", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1280, height: 900 } });

  test("the sheet closes by backdrop and Escape and follows the library’s theme", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Switch to light" }).click();
    await more(page).click();
    await page.getByRole("menuitem", { name: "Close" }).click();
    await expect(more(page)).toBeFocused();
    const dialog = await findBooks(page);
    const box = await dialog.boundingBox();
    expect(box?.width).toBe(640);
    expect(box && box.y + box.height).toBe(900);
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await expect(dialog.getByRole("region", { name: "New books" })).toBeVisible();
    await page.screenshot({ path: "test-results/screens/find-books-discovery-desktop.png" });
    await dialog.getByRole("searchbox").fill("Lantern");
    await dialog.getByRole("button", { name: "Search", exact: true }).click();
    await expect(dialog.getByRole("checkbox")).toHaveCount(2);
    await page.screenshot({ path: "test-results/screens/find-books-desktop.png" });
    await page.locator(".fl-find-backdrop").click({ position: { x: 10, y: 10 } });
    await expect(dialog).toHaveCount(0);
    await expect(more(page)).toBeFocused();
    await findBooks(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(more(page)).toBeFocused();
  });
});

test("Find books requires admin access, configuration and matching result IDs", async ({ page }) => {
  const headers = await accountHeaders(page);
  const disabled = "http://127.0.0.1:3200";
  const disabledHeaders = await accountHeaders(page, disabled);
  const discovery = "/api/find-books/discovery";
  expect((await page.request.get(discovery)).status()).toBe(428);
  expect((await page.request.get(disabled + discovery, { headers: disabledHeaders })).status()).toBe(404);
  expect((await page.request.post(disabled + "/api/find-books", { data: { query: "Lantern" }, headers: disabledHeaders })).status()).toBe(404);
  expect((await page.request.post("/api/find-books", { data: { query: "x".repeat(5_000) }, headers })).status()).toBe(413);
  expect((await page.request.post("/api/find-books", { data: "query=Lantern", headers: { ...headers, "Content-Type": "text/plain" } })).status()).toBe(415);
  const id = "08ba1a52-b4e4-4a29-98df-2febf317f31a";
  const book = { title: "I,Robot", author: "Isaac Asimov" };
  for (const data of [
    { book, query: "Lantern" },
    { book, ids: [id], destination: "private" },
    { book: null },
    { book: { title: "I,Robot" } },
    { book: { ...book, author: 1 } },
    { book: { ...book, title: "x".repeat(513) } },
  ]) {
    expect((await page.request.post("/api/find-books", { data, headers })).status()).toBe(400);
  }
  expect((await page.request.post("/api/find-books", { data: { ids: [id] }, headers })).status()).toBe(400);
  const missing = await page.request.post("/api/find-books", { data: { ids: [id], destination: "private" }, headers });
  expect(await missing.json()).toEqual({ outcomes: [{ id, status: "expired" }] });
  await page.request.post(CONTROL + "/user/reader-two");
  try {
    const reader = await accountHeaders(page);
    expect((await page.request.get(discovery, { headers: reader })).status()).toBe(403);
    const response = await page.request.post("/api/find-books", { data: { query: "Lantern" }, headers: reader });
    expect(response.status()).toBe(403);
    expect((await response.json()).code).toBe("admin_only");
    await page.goto("/");
    await more(page).click();
    await expect(page.getByRole("menuitem", { name: "Find books" })).toHaveCount(0);
  } finally {
    await page.request.post(CONTROL + "/user/test-owner");
  }
});
