import { expect, test } from "@playwright/test";

const CONTROL = "http://127.0.0.1:3201";
const SETTINGS = "/api/settings/hardcover";
const token = "fixture-catalog";

test("one admin connects Hardcover and a reader can browse without downloader settings", async ({ page, browser }) => {
  await page.goto("/");
  const request = page.request;
  const owner = await (await request.get("/api/account")).json();
  const headers = { "X-FireLight-Account": owner.id };
  const storage = async () => (await request.get(CONTROL + "/hardcover/storage")).json();
  expect(await storage()).toBeNull();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Hardcover connection" }).click();
  const input = page.getByLabel("Hardcover API token");
  await expect(input).toBeVisible();
  await page.screenshot({ path: "test-results/screens/hardcover-settings-phone.png" });
  expect((await request.put(SETTINGS, { data: { token } })).status()).toBe(428);
  expect((await request.put(SETTINGS, { headers: { ...headers, Origin: "https://other.example" }, data: { token } })).status()).toBe(403);
  try {
    await input.fill(token);
    await page.getByRole("button", { name: "Connect Hardcover" }).click();
    await expect(page.getByText("Hardcover connected.", { exact: true })).toBeVisible();
    expect(await storage()).toMatchObject({ encrypted: true });
    const savedEnvelope = await storage();
    const status = await (await request.get(SETTINGS, { headers })).text();
    expect(status).not.toContain(token);
    await expect.poll(async () => {
      const rejected = await request.put(SETTINGS, { headers, data: { token: "invalid-fixture-token" } });
      expect(await rejected.text()).not.toContain("invalid-fixture-token");
      return rejected.status();
    }).toBe(422);
    expect(await storage()).toEqual(savedEnvelope);

    await page.goBack();
    await expect(page.getByRole("button", { name: "Discover", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Hardcover connection" }).click();
    await page.getByRole("button", { name: "Open Discover" }).click();
    await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();

    const reader = await browser.newPage({ baseURL: "http://127.0.0.1:3200" });
    try {
      await request.post(CONTROL + "/user/reader-two");
      await reader.goto("/?discover=home");
      const account = await (await reader.request.get("/api/account")).json();
      expect(account).toMatchObject({ role: "reader", discover: true, findBooks: false });
      const readerHeaders = { "X-FireLight-Account": account.id };
      expect((await reader.request.get(SETTINGS, { headers: readerHeaders })).status()).toBe(403);
      expect((await reader.request.get("/api/find-books/discovery", { headers: readerHeaders })).status()).toBe(403);
      await reader.getByRole("button", { name: "Romance", exact: true }).click();
      await reader.getByRole("button", { name: /The Midnight Orchard/ }).click();
      await expect(reader.getByRole("heading", { name: "The Midnight Orchard" })).toBeVisible();
      await expect(reader.getByRole("button", { name: "Find releases" })).toHaveCount(0);
      await reader.getByRole("button", { name: "Save for later" }).click();
      await expect(reader.getByRole("button", { name: "Remove from Saved" })).toBeVisible();
      await reader.getByRole("button", { name: "Remove from Saved" }).click();
      await expect(reader.getByRole("button", { name: "Save for later" })).toBeVisible();
    } finally {
      await request.post(CONTROL + "/user/test-owner");
      await reader.close();
    }
  } finally {
    const removed = await request.delete(SETTINGS, { headers });
    expect(removed.ok()).toBe(true);
    expect(await storage()).toBeNull();
  }
});

test.describe("deployment-managed Hardcover", () => {
  test.use({ baseURL: "http://127.0.0.1:3400" });

  test("an admin can test a mounted token and Settings cannot replace it", async ({ page }) => {
    await page.goto("/?settings=hardcover");
    await expect(page.getByText("The server’s token file is configured.")).toBeVisible();
    await expect(page.getByLabel("Hardcover API token")).toHaveCount(0);
    const account = await (await page.request.get("/api/account")).json();
    const headers = { "X-FireLight-Account": account.id };
    expect((await page.request.put(SETTINGS, { headers, data: { token } })).status()).toBe(409);
    expect((await page.request.delete(SETTINGS, { headers })).status()).toBe(409);
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText("Hardcover connection verified.")).toBeVisible();
  });
});
