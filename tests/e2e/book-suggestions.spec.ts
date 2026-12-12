import { expect, test, type Page } from "@playwright/test";
import { makeEpub } from "../fixtures/epub-builder.ts";

const BOOKS = "http://127.0.0.1:3400";
const CONTROL = "http://127.0.0.1:3401";
test.use({ baseURL: BOOKS });

function suggestionButton(page: Page) {
  return page.getByRole("button", { name: "More like The Lantern Keeper", exact: true });
}

function measures(element: HTMLElement) {
  const style = getComputedStyle(element);
  return { font: style.fontFamily, size: style.fontSize, lineHeight: style.lineHeight, color: style.color, height: element.offsetHeight };
}

test("book suggestions preserve ranking and take both kinds of pick to the existing release search", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  const opener = suggestionButton(page);
  await expect(opener).toBeVisible();
  const cover = page.getByRole("button", { name: /^The Lantern Keeper,/ }).locator(".fl-cover");
  await expect(cover.locator("img")).toBeAttached();
  const coverBox = await cover.boundingBox();
  const actionBox = await opener.boundingBox();
  expect(coverBox && actionBox && actionBox.y - coverBox.y - coverBox.height).toBeGreaterThanOrEqual(0);
  await page.screenshot({ path: "test-results/screens/book-suggestions-library.png" });

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Find books" }).click();
  const search = page.getByRole("dialog", { name: "Find books" });
  const reference = await search.getByRole("heading", { name: "Find books" }).evaluate(measures);
  await search.getByRole("button", { name: "Close", exact: true }).click();

  await opener.click();
  const suggestions = page.getByRole("dialog", { name: "More like this" });
  await expect(suggestions.getByRole("heading", { name: "More like this" })).toBeVisible();
  expect(await suggestions.getByRole("heading", { name: "More like this" }).evaluate(measures)).toEqual(reference);
  const next = suggestions.getByRole("region", { name: "Next in series" }).getByRole("button", { name: /The Lantern Sequel/ });
  await expect(next).toBeVisible();
  const similar = suggestions.getByRole("region", { name: "Similar books" }).getByRole("button");
  await expect(similar).toHaveCount(2);
  await expect(similar.nth(0)).toHaveAccessibleName(/A Quiet Harbour/);
  await expect(similar.nth(1)).toHaveAccessibleName(/Orchard Lights/);
  await expect(suggestions.getByRole("searchbox")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/book-suggestions-phone.png" });

  await suggestions.getByRole("button", { name: "Close", exact: true }).click();
  await expect(suggestions).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(next).toBeVisible();
  await page.locator(".fl-find-backdrop").click({ position: { x: 4, y: 4 } });
  await expect(suggestions).toHaveCount(0);
  await expect(opener).toBeFocused();

  const queuedBefore = await (await page.request.get(CONTROL + "/books/queued")).json();
  await opener.click();
  await next.click();
  await expect(search.getByRole("searchbox")).toHaveValue("The Lantern Sequel Ada Quill");
  await expect(search.getByRole("checkbox", { name: "The Lantern Sequel (EPUB)" })).not.toBeChecked();
  await expect(search.getByRole("button", { name: "Send to SABnzbd" })).toBeDisabled();
  await expect(search.getByRole("checkbox", { name: "The Lantern Sequel (EPUB)" })).toBeVisible();
  await search.getByRole("button", { name: "Back to suggestions" }).click();
  await similar.nth(0).click();
  await expect(search.getByRole("searchbox")).toHaveValue("A Quiet Harbour Ada Quill");
  const release = search.getByRole("checkbox", { name: "A Quiet Harbour (EPUB)" });
  await expect(release).toBeVisible();
  const searchButton = search.getByRole("button", { name: "Search", exact: true });
  const top = () => searchButton.evaluate((element) => element.getBoundingClientRect().top);
  const restingTop = await top();
  await search.getByRole("searchbox").tap();
  await expect(release).toBeHidden();
  await expect(search.getByRole("button", { name: "Back to suggestions" })).toBeHidden();
  expect(await top()).toBe(restingTop);
  await searchButton.tap();
  await expect(release).toBeVisible();
  await expect(search.getByRole("button", { name: "Send to SABnzbd" })).toBeDisabled();
  expect(await (await page.request.get(CONTROL + "/books/queued")).json()).toEqual(queuedBefore);
  await search.getByRole("button", { name: "Close", exact: true }).click();
  await expect(opener).toBeFocused();
  expect(errors).toEqual([]);
});

test.describe("desktop input", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1280, height: 900 } });

  test("the list keeps book actions separate and the same sheet geometry", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Switch to light" }).click();
    await page.getByRole("button", { name: "Icon view. Switch to list view" }).click();
    const opener = suggestionButton(page);
    const book = page.getByRole("button", { name: /^The Lantern Keeper,/ });
    const actionBox = await opener.boundingBox();
    const bookBox = await book.boundingBox();
    expect(actionBox && bookBox && actionBox.x - bookBox.x - bookBox.width).toBeGreaterThanOrEqual(0);
    await opener.click();
    const suggestions = page.getByRole("dialog", { name: "More like this" });
    await expect(suggestions.getByRole("region", { name: "Next in series" })).toBeVisible();
    const box = await suggestions.boundingBox();
    expect(box?.width).toBe(640);
    expect(box && box.y + box.height).toBe(900);
    await page.screenshot({ path: "test-results/screens/book-suggestions-desktop.png" });
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    await expect(book).toBeVisible();
  });
});

test("book suggestions require a bound admin and an imported book", async ({ page }) => {
  await page.goto("/");
  await expect(suggestionButton(page)).toBeVisible();
  const account = await (await page.request.get("/api/account")).json();
  expect(account.bookSuggestions).toBe(true);
  const headers = { "X-FireLight-Account": account.id as string };
  const response = await page.request.get("/api/library?formats=prose,blocks1", { headers });
  const { series } = await response.json() as { series: { source: string; books: { id: string; title: string }[] }[] };
  const privateBook = series.find((source) => source.source === "fixture")?.books[0];
  const books = series.flatMap((source) => source.books);
  const imported = books.find(({ title }) => title === "The Lantern Keeper");
  expect(privateBook).toBeDefined();
  expect(imported).toBeDefined();
  const endpoint = `/api/books/${imported!.id}/suggestions`;
  expect((await page.request.get(endpoint)).status()).toBe(428);
  expect((await page.request.get(`/api/books/${privateBook!.id}/suggestions`, { headers })).status()).toBe(404);
  const getSuggestions = (title: string) =>
    page.request.get(`/api/books/${books.find((book) => book.title === title)!.id}/suggestions`, { headers });
  expect(await (await getSuggestions("First Tide")).json()).toEqual({
    book: { id: 14, title: "First Tide", author: "Ada Quill" },
    next: null,
    similar: [],
  });
  expect(await (await getSuggestions("The PDF Fixture")).json()).toEqual({ book: null, next: null, similar: [] });
  const failed = await getSuggestions("Hostile Pages");
  expect(failed.status()).toBe(424);
  expect((await failed.json()).code).toBe("hardcover_unavailable");

  const writable = { ...headers, Origin: BOOKS };
  const uploaded = makeEpub({ title: "The Lantern Keeper", chapters: [{
    file: "chapter.xhtml", title: "Chapter one", body: "<p>A private edition of the catalog fixture.</p>",
  }] });
  const staged = await page.request.post("/api/books/add", {
    headers: writable, data: { name: "Lantern Keeper.epub", destination: "private", bytes: uploaded.length },
  });
  expect(staged.status()).toBe(201);
  const upload = await staged.json() as { id: string };
  expect((await page.request.put(`/api/books/add?id=${upload.id}&offset=0`, {
    headers: { ...writable, "Content-Type": "application/octet-stream" }, data: uploaded,
  })).status()).toBe(200);
  const added = await page.request.post("/api/books/add", { headers: writable, data: { id: upload.id } });
  expect(added.ok()).toBe(true);
  const { bookId } = await added.json() as { bookId: string };
  const fromUpload = await page.request.get(`/api/books/${bookId}/suggestions`, { headers });
  expect(fromUpload.ok()).toBe(true);
  expect(await fromUpload.json()).toMatchObject({ next: { title: "The Lantern Sequel" } });
  expect((await page.request.post(`/api/books/${bookId}/withdraw`, { headers: writable })).ok()).toBe(true);
  expect((await page.request.get(`/api/books/${bookId}/suggestions`, { headers })).status()).toBe(404);

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Edit library" }).click();
  await expect(suggestionButton(page)).toHaveCount(0);

  await page.request.post(CONTROL + "/user/reader-two");
  try {
    const reader = await (await page.request.get("/api/account")).json();
    expect(reader.bookSuggestions).toBe(false);
    expect((await page.request.get(endpoint, { headers: { "X-FireLight-Account": reader.id } })).status()).toBe(403);
  } finally {
    await page.request.post(CONTROL + "/user/test-owner");
  }
});
