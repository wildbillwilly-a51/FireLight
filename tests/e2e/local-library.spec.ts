import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { showReadingControls } from "./reader-controls.ts";
import { makeEpub } from "../fixtures/epub-builder.ts";

const BASE = "http://127.0.0.1:3500";
const WRITE = { Origin: BASE };
const ADMIN_PASS = "isolated library administrator";
const READER_PASS = "isolated library reader password";
const TITLE = "An Isolated Library";
const PROSE = "The library lamps were bright enough to read by.";

test.use({ baseURL: BASE });

async function account(context: BrowserContext) {
  const response = await context.request.get("/api/account");
  expect(response.ok()).toBe(true);
  return await response.json() as { id: string };
}

async function titles(context: BrowserContext) {
  const { id } = await account(context);
  const response = await context.request.get("/api/library?formats=prose,blocks1", { headers: { "X-FireLight-Account": id } });
  expect(response.ok()).toBe(true);
  const result = await response.json() as { series: Array<{ books: Array<{ id: string; title: string }> }> };
  return result.series.flatMap((series) => series.books);
}

async function openAdd(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add books" }).click();
  const dialog = page.getByRole("dialog", { name: "Add books" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("local accounts and private or shared books work in an isolated installation", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set up FireLight" })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/local-account-setup-phone.png" });
  const setup = { username: "local-admin", password: ADMIN_PASS, setupCode: "isolated test only".repeat(4) };
  expect((await page.request.post("/api/auth/local", { data: setup, headers: { Origin: "https://example.invalid" } })).status()).toBe(403);
  await page.getByLabel("Setup code").fill(setup.setupCode);
  await page.getByLabel("Username", { exact: true }).fill(setup.username);
  await page.getByLabel("Password", { exact: true }).fill(setup.password);
  await page.getByRole("button", { name: "Create administrator" }).click();
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  expect((await page.request.post("/api/auth/local", { data: setup, headers: WRITE })).status()).toBe(409);
  const features = await (await page.request.get("/api/account")).json();
  expect(features).toMatchObject({ discover: false, findBooks: false, canImportDownloads: false });
  await expect(page.getByRole("button", { name: "Discover", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Find books", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Reader settings" }).click();
  await expect(page.getByRole("heading", { name: "Reader settings" })).toBeVisible();
  await page.getByLabel("Username", { exact: true }).fill("local-reader");
  await page.getByLabel("Initial password").fill(READER_PASS);
  await page.getByRole("button", { name: "Add reader" }).click();
  await expect(page.getByText("Reader added.")).toBeVisible();
  await page.getByRole("button", { name: "Library", exact: true }).click();

  const reader = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
  try {
    const readerPage = await reader.newPage();
    await readerPage.goto("/");
    await readerPage.getByLabel("Username", { exact: true }).fill("local-reader");
    await readerPage.getByLabel("Password", { exact: true }).fill(READER_PASS);
    await readerPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(readerPage.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();

    const book = { name: "isolated.epub", mimeType: "application/epub+zip", buffer: makeEpub({
      title: TITLE, identifiers: [{ value: "urn:isbn:9780143127741" }],
      chapters: [{ file: "first.xhtml", title: "First chapter", body: `<p>${PROSE}</p>` }],
      extraFiles: [{ name: "OEBPS/pad", data: Buffer.alloc(11 * 1024 * 1024, 42), method: 0 }],
    }) };
    expect(book.buffer.length).toBeGreaterThan(10 * 1024 * 1024);

    async function addBook(tab: Page, destination: "Private" | "Shared library", outcome: string) {
      const dialog = await openAdd(tab);
      await expect(dialog.getByRole("button", { name: "Private", exact: true })).toHaveAttribute("aria-pressed", "true");
      if (destination === "Shared library") await dialog.getByRole("button", { name: destination, exact: true }).click();
      await dialog.getByLabel("Book files").setInputFiles(book);
      await dialog.getByRole("button", { name: "Add to library" }).click();
      await expect(dialog.getByRole("list")).toContainText(outcome);
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toBeHidden();
    }

    const phoneDialog = await openAdd(page);
    await expect(phoneDialog.getByRole("button", { name: "Private", exact: true })).toHaveCSS("min-height", "44px");
    await expect(phoneDialog.getByRole("button", { name: "Add to library" })).toHaveCSS("min-height", "40px");
    await page.screenshot({ path: "test-results/screens/add-books-phone.png" });
    await phoneDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(phoneDialog).toBeHidden();
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeFocused();

    const desktopDialog = await openAdd(readerPage);
    await readerPage.screenshot({ path: "test-results/screens/add-books-desktop.png" });
    await readerPage.locator(".fl-find-backdrop").click({ position: { x: 3, y: 3 } });
    await expect(desktopDialog).toBeHidden();
    await expect(readerPage.getByRole("button", { name: "More", exact: true })).toBeFocused();

    await addBook(page, "Private", "Added to Private.");
    const adminCopy = (await titles(page.context())).find((entry) => entry.title === TITLE);
    expect(adminCopy).toBeDefined();
    expect(await titles(reader)).toEqual([]);
    await addBook(readerPage, "Private", "Added to Private.");
    const readerCopy = (await titles(reader)).find((entry) => entry.title === TITLE);
    expect(readerCopy?.id).not.toBe(adminCopy?.id);
    expect((await titles(page.context())).map((entry) => entry.id)).toEqual([adminCopy?.id]);
    await addBook(readerPage, "Shared library", "Added to Shared library.");
    const shared = (await titles(page.context())).find((entry) => entry.id !== adminCopy?.id);
    expect(shared?.title).toBe(TITLE);
    expect((await titles(reader)).map((entry) => entry.id).sort()).toEqual([readerCopy!.id, shared!.id].sort());
    await addBook(readerPage, "Shared library", "Already in this library.");
    await expect(readerPage.getByRole("button", { name: /^An Isolated Library, .*Private$/ })).toBeVisible();
    await expect(readerPage.getByRole("button", { name: /^An Isolated Library, .*Shared library$/ })).toBeVisible();

    const admin = await account(page.context());
    const denied = await page.request.get(`/api/books/${readerCopy!.id}/chapters?numbers=1`, {
      headers: { "X-FireLight-Account": admin.id },
    });
    expect(denied.status()).toBe(404);

    const removable = "A Book to Withdraw";
    const extra = await openAdd(page);
    await extra.getByRole("button", { name: "Shared library", exact: true }).click();
    await extra.getByLabel("Book files").setInputFiles({
      name: `${removable}.txt`, mimeType: "text/plain", buffer: Buffer.from(PROSE),
    });
    await extra.getByRole("button", { name: "Add to library" }).click();
    await expect(extra.getByText("Added to Shared library.")).toBeVisible();
    await extra.getByRole("button", { name: "Close", exact: true }).click();
    const libraryBook = (await titles(reader)).find((item) => item.title === removable)!;
    const readerAccount = await account(reader);
    const readerHeaders = { ...WRITE, "X-FireLight-Account": readerAccount.id };
    const adminHeaders = { ...WRITE, "X-FireLight-Account": admin.id };
    const endpoint = (id: string) => `/api/books/${id}/withdraw`;
    expect((await reader.request.post(endpoint(libraryBook.id), { headers: readerHeaders })).status()).toBe(404);
    expect((await page.request.post(endpoint(readerCopy!.id), { headers: adminHeaders })).status()).toBe(404);
    await readerPage.goto(`/?book=${libraryBook.id}`);
    await expect(readerPage.getByText(PROSE, { exact: true })).toBeVisible();
    const installed = () => readerPage.evaluate(({ dbName, bookId }) => new Promise<boolean>((resolve, reject) => {
      const open = indexedDB.open(dbName);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result.transaction("kv").objectStore("kv").get("installed");
        get.onerror = () => reject(get.error);
        get.onsuccess = () => { resolve(Object.hasOwn(get.result ?? {}, bookId)); open.result.close(); };
      };
    }), { dbName: `firelight-${readerAccount.id}`, bookId: libraryBook.id });
    await expect.poll(installed).toBe(true);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Edit library" }).click();
    const remove = page.getByRole("button", { name: `Remove ${removable} from library` });
    const prompt = page.getByRole("alertdialog");
    await remove.click();
    await prompt.getByRole("checkbox", { name: "Withdraw from FireLight" }).check();
    await prompt.getByRole("button", { name: "Cancel" }).click();
    await expect(prompt).toBeHidden();
    await remove.click();
    await page.locator(".fl-prompt-backdrop").click({ position: { x: 4, y: 4 } });
    await expect(prompt).toBeHidden();
    await remove.click();
    await prompt.getByRole("checkbox", { name: "Withdraw from FireLight" }).check();
    const withdraw = prompt.getByRole("button", { name: "Withdraw book" });
    await expect(withdraw).toHaveCSS("min-height", "44px");
    await page.screenshot({ path: "test-results/screens/withdraw-managed-book.png" });
    await withdraw.click();
    await expect(prompt).toBeHidden();
    await expect(remove).toHaveCount(0);
    expect((await reader.request.get(`/api/books/${libraryBook.id}/chapters?numbers=1`, { headers: readerHeaders })).status()).toBe(404);
    await reader.setOffline(true);
    await reader.setOffline(false);
    await expect(readerPage.getByText("This book is not in your library.")).toBeVisible({ timeout: 30_000 });
    await expect.poll(installed).toBe(false);
    const withdrawn = page.getByRole("region", { name: "Withdrawn books" });
    await expect(withdrawn).toContainText(removable);
    await withdrawn.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(withdrawn).toHaveCount(0);
    expect((await titles(reader)).find((item) => item.title === removable)?.id).toBe(libraryBook.id);
    await page.getByRole("button", { name: "Done", exact: true }).click();

    await readerPage.goto(`/?book=${readerCopy!.id}`);
    await expect(readerPage.getByText(PROSE, { exact: true })).toBeVisible();
    await reader.setOffline(true);
    await readerPage.reload();
    await expect(readerPage.getByText(PROSE, { exact: true })).toBeVisible();
    await reader.setOffline(false);
    await readerPage.goto(`/?book=${readerCopy!.id}&sign-in=1`);
    await readerPage.getByLabel("Username", { exact: true }).fill("local-reader");
    await readerPage.getByLabel("Password", { exact: true }).fill(READER_PASS);
    await readerPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(readerPage).toHaveURL(`/?book=${readerCopy!.id}`);
    await expect(readerPage.getByText(PROSE, { exact: true })).toBeVisible();
    await showReadingControls(readerPage);
    await readerPage.getByRole("button", { name: "Library", exact: true }).click();
    const document = await openAdd(readerPage);
    const contents = "The meeting notes are available without a catalog connection.";
    await document.getByLabel("Book files").setInputFiles({
      name: "Meeting Notes.txt", mimeType: "text/plain", buffer: Buffer.from(contents),
    });
    await document.getByRole("button", { name: "Add to library" }).click();
    await expect(document.getByRole("list")).toContainText("Added to Private.");
    await document.getByRole("button", { name: "Close", exact: true }).click();
    await readerPage.getByRole("button", { name: /^Meeting Notes, .*Private$/ }).click();
    await expect(readerPage.getByText(contents, { exact: true })).toBeVisible();
    await readerPage.goto("/");
    // Keep this endpoint unreachable across the sign-out navigation while the
    // offline shell's service worker is still active.
    const network = await reader.newCDPSession(readerPage);
    await network.send("Network.enable");
    await network.send("Network.setBlockedURLs", { urls: [BASE + "/api/auth/local"] });
    await readerPage.getByRole("button", { name: "More", exact: true }).click();
    await readerPage.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await expect(readerPage.getByRole("heading", { name: "Signed out" })).toBeVisible();
    expect((await reader.request.get("/api/account")).status()).toBe(200);
    await network.send("Network.setBlockedURLs", { urls: [] });
    await network.detach();
    await readerPage.getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(readerPage.getByLabel("Username", { exact: true })).toBeVisible();
    await expect(readerPage.getByRole("heading", { name: "Library", exact: true })).toHaveCount(0);
    expect((await reader.request.get("/api/account")).status()).toBe(401);
  } finally {
    await reader.close();
  }
});
