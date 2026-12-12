import { expect, test, type Page } from "@playwright/test";

const BASE = "http://127.0.0.1:3200";
const CONTROL = "http://127.0.0.1:3201";
const SETTINGS = "/api/settings/book-search";

function more(page: Page) {
  return page.getByRole("button", { name: "More", exact: true });
}

test("app-saved book search works without Hardcover and can be disconnected", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  const owner = await (await page.request.get("/api/account")).json();
  const headers = { "X-FireLight-Account": owner.id, Origin: BASE };
  const fixture = async () => (await page.request.get(CONTROL + "/book-search/fixture")).json();
  const { hydraUrl, sabUrl, queued } = await fixture();
  const details = { hydraUrl, hydraKey: "fixture-hydra", sabUrl, sabKey: "fixture-sab" };

  expect(owner).toMatchObject({ discover: false, findBooks: false });
  expect((await page.request.put(SETTINGS, { headers: { Origin: BASE }, data: details })).status()).toBe(428);
  expect((await page.request.put(SETTINGS, { headers: { ...headers, Origin: "https://example.invalid" }, data: details })).status()).toBe(403);
  expect((await page.request.put(SETTINGS, { headers, data: { ...details, hydraUrl: "file:///tmp/" } })).status()).toBe(400);

  await more(page).click();
  await expect(page.getByRole("menuitem", { name: "Find books", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Close" }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(more(page)).toBeFocused();
  await more(page).click();
  await page.locator(".fl-browse-options-backdrop").click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole("menu")).toHaveCount(0);

  await more(page).click();
  await page.getByRole("menuitem", { name: "Hardcover connection" }).click();
  const referenceInput = page.getByLabel("Hardcover API token");
  const dimensions = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    return { height: element.offsetHeight, font: style.fontSize, border: style.borderRadius };
  };
  await expect(referenceInput).toBeVisible();
  const reference = await referenceInput.evaluate(dimensions);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await more(page).click();
  await page.getByRole("menuitem", { name: "Book search connections" }).click();
  await expect(page.getByRole("heading", { name: "Book search setup" })).toBeVisible();
  expect(new URL(page.url()).search).toBe("?settings=book-search");
  const hydra = page.getByLabel("NZBHydra2 address");
  const sabKey = page.getByLabel("SABnzbd NZB key");
  expect(await hydra.evaluate(dimensions)).toEqual(reference);
  expect(await sabKey.evaluate(dimensions)).toEqual(reference);
  expect((await page.getByLabel("NZBHydra2 API key").boundingBox())!.y).toBeGreaterThan((await hydra.boundingBox())!.y);
  await page.screenshot({ path: "test-results/screens/book-search-connections-phone.png" });

  await hydra.fill(details.hydraUrl);
  await page.getByLabel("NZBHydra2 API key").fill(details.hydraKey);
  await page.getByLabel("SABnzbd address").fill(details.sabUrl);
  await sabKey.fill("fixture-full-sab");
  await page.getByRole("button", { name: "Connect services" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Use the SABnzbd NZB key");
  expect((await fixture()).storage).toBeNull();

  try {
    await sabKey.fill(details.sabKey);
    await page.getByRole("button", { name: "Connect services" }).click();
    await expect(page.getByText("Book search connected.", { exact: true })).toBeVisible();
    await expect(sabKey).toHaveValue("");
    await expect(page.getByText("To send and import downloads", { exact: false })).toBeVisible();
    const saved = await fixture();
    expect(saved).toMatchObject({ storage: { encrypted: true }, queued });
    const response = await page.request.get(SETTINGS, { headers });
    const status = await response.text();
    expect(status).not.toContain(details.hydraKey);
    expect(status).not.toContain(details.sabKey);
    expect(JSON.parse(status)).toMatchObject({ connected: true, intakeReady: false });
    const rejected = await page.request.put(SETTINGS, { headers, data: { ...details, sabKey: "invalid-key" } });
    expect(rejected.status()).toBe(422);
    expect(await rejected.text()).not.toContain("invalid-key");
    expect((await fixture()).storage).toEqual(saved.storage);

    await page.reload();
    await expect(hydra).toHaveValue(details.hydraUrl);
    await expect(sabKey).toHaveValue("");
    await page.getByRole("button", { name: "Test connections" }).click();
    await expect(page.getByText("Both connections verified.", { exact: true })).toBeVisible();
    expect((await fixture()).queued).toBe(queued);

    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await hydra.evaluate(dimensions)).toEqual(reference);
    expect((await page.getByLabel("NZBHydra2 API key").boundingBox())!.y).toBe((await hydra.boundingBox())!.y);
    await page.screenshot({ path: "test-results/screens/book-search-connections-desktop.png" });
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await more(page).click();
    await page.getByRole("menuitem", { name: "Find books", exact: true }).click();
    const find = page.getByRole("dialog", { name: "Find books" });
    await find.getByRole("searchbox").fill("Lantern");
    await find.getByRole("searchbox").press("Enter");
    await expect(find.getByRole("checkbox", { name: "Lantern Tales (EPUB)" })).toBeVisible();
    await find.getByRole("button", { name: "Close" }).click();
    await expect(find).toHaveCount(0);

    await more(page).click();
    await page.getByRole("menuitem", { name: "Book search connections" }).click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect((await fixture()).storage).toEqual(saved.storage);
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("button", { name: "Disconnect book search" }).click();
    await expect(page.getByText("Book search disconnected.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await more(page).click();
    await expect(page.getByRole("menuitem", { name: "Find books", exact: true })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Add books", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    expect((await page.request.delete(SETTINGS, { headers })).ok()).toBe(true);
    expect((await fixture()).storage).toBeNull();
  }
});

test("readers cannot manage connections and deployment settings remain testable", async ({ page, browser }) => {
  await page.goto("http://127.0.0.1:3400/?settings=book-search");
  await expect(page.getByText("These connections are managed by the server.")).toBeVisible();
  await expect(page.getByLabel("NZBHydra2 API key")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Test connections" }).click();
  await expect(page.getByText("Both connections verified.")).toBeVisible();

  const reader = await browser.newPage({ baseURL: BASE });
  try {
    await page.request.post(CONTROL + "/user/reader-two");
    await reader.goto("/?settings=book-search");
    await expect(reader.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
    await more(reader).click();
    await expect(reader.getByRole("menuitem", { name: "Book search connections" })).toHaveCount(0);
    const account = await (await reader.request.get("/api/account")).json();
    const headers = { "X-FireLight-Account": account.id, Origin: BASE };
    expect((await reader.request.get(SETTINGS, { headers })).status()).toBe(403);
    expect((await reader.request.delete(SETTINGS, { headers })).status()).toBe(403);
  } finally {
    await page.request.post(CONTROL + "/user/test-owner");
    await reader.close();
  }
});
