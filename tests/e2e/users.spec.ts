// Phase A of docs/multi-user-plan.md: readers, source grants, one reader per
// page, and sign-out. The e2e proxy (scripts/e2e-server.ts) plays the sign-in
// portal: POST /user/<name> on its control port changes who is signed in,
// and /grant, /revoke, /disable, /enable run the admin command.
//
// This file runs last (alphabetical order), after the sample library's other
// tests, and leaves the proxy signed in as test-owner.

import { expect, test, type Browser, type Page } from "@playwright/test";

const BASE = "http://127.0.0.1:3200";
const CONTROL = "http://127.0.0.1:3201";

async function control(path: string) {
  const response = await fetch(`${CONTROL}${path}`, { method: "POST" });
  expect(response.status, `control ${path}: ${await response.text()}`).toBe(204);
}

const signInAs = (name: string) => control(`/user/${encodeURIComponent(name)}`);

test.beforeEach(({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[browser ${message.type()}] ${message.text()}`);
  });
});

test.afterEach(async () => {
  await control("/online");
  await control("/enable/reader-two").catch(() => undefined);
  await signInAs("test-owner");
});

async function freshBrowser(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", baseURL: BASE, serviceWorkers: "allow" });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[fresh ${message.type()}] ${message.text()}`);
  });
  return page;
}

/** The reader this page is for, as the app recorded it. */
function pageReader(page: Page) {
  return page.evaluate(() => (JSON.parse(localStorage.getItem("firelight.account") ?? "null") as { username: string } | null)?.username ?? null);
}

function databases(page: Page) {
  return page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name ?? "").sort());
}

async function accountOf(page: Page) {
  const response = await page.request.get("/api/account");
  expect(response.status()).toBe(200);
  return (await response.json()) as { id: string; username: string; role: string; legacyDeviceData: boolean };
}

const tiles = (page: Page) => page.locator(".fl-shelf > button");

/** Opens the library and waits for its first sync, so no request is still in flight when the test changes who is signed in. */
async function openLibrary(page: Page) {
  const synced = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 30_000 });
  await page.goto("/");
  await synced;
  await expect(tiles(page).first()).toBeVisible({ timeout: 20_000 });
}

/** The owner's bookmarks on the server that are not deleted. */
async function liveBookmarks(page: Page, readerId: string) {
  const body = await (await page.request.get("/api/sync", { headers: { "X-FireLight-Account": readerId } })).json();
  return (body.bookmarks as Array<{ deletedAt: string | null }>).filter((mark) => !mark.deletedAt).length;
}

async function openGlassOrchard(page: Page) {
  await page.getByRole("button", { name: /^The Glass Orchard, / }).first().click();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".fl-reader")).toHaveAttribute("data-place", /^\d+:\d+:\d+$/);
}

async function showControls(page: Page) {
  if (await page.locator(".fl-reader-top").isVisible()) return;
  const zone = page.getByRole("button", { name: "Show or hide reading controls" });
  if (await zone.count()) await zone.click();
  else await page.getByRole("button", { name: "Reading position" }).click();
  await expect(page.locator(".fl-reader-top")).toBeVisible();
}

/** Bookmarks the first page from here that has no bookmark yet (earlier runs may have left some). */
async function bookmarkHere(page: Page) {
  const ribbon = page.getByRole("img", { name: "This page is bookmarked" });
  for (let turn = 0; turn < 10 && (await ribbon.count()); turn += 1) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(150);
  }
  await showControls(page);
  await page.getByRole("button", { name: "Bookmark this page" }).click();
  await expect(ribbon).toBeVisible();
}

test("a reader sees only what is shared with them; identity headers from the browser are ignored", async ({ browser }) => {
  // The owner's view, for a book id.
  const ownerPage = await freshBrowser(browser);
  const owner = await accountOf(ownerPage);
  expect(owner.role).toBe("admin");
  expect(owner.legacyDeviceData).toBe(true);
  const manifest = await (await ownerPage.request.get("/api/library", { headers: { "X-FireLight-Account": owner.id } })).json();
  const bookId = manifest.series[0].books[0].id as string;
  await ownerPage.context().close();

  await signInAs("reader-two");
  const page = await freshBrowser(browser);
  await page.goto("/");
  await expect(page.getByText("No books are shared with you yet.")).toBeVisible({ timeout: 20_000 });
  const reader = await accountOf(page);
  expect(reader).toMatchObject({ username: "reader-two", role: "reader", legacyDeviceData: false });
  // Their own database; the original one belongs to the owner.
  expect(await databases(page)).toEqual([`firelight-${reader.id}`]);

  const bound = { "X-FireLight-Account": reader.id };
  expect((await page.request.get(`/api/books/${bookId}/chapters?numbers=1`, { headers: bound })).status()).toBe(404);
  // An app version from before readers (no reader named) gets nothing.
  expect((await page.request.get("/api/library")).status()).toBe(428);
  // A request made for another reader is refused.
  expect((await page.request.get("/api/sync", { headers: { "X-FireLight-Account": owner.id } })).status()).toBe(409);

  // A browser cannot claim to be someone else, with FireLight's header or a framework one.
  const spoof = {
    "x-firelight-identity": encodeURIComponent(JSON.stringify({ provider: "proxy", subject: "test-owner", username: "test-owner" })),
    "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy",
  };
  expect((await (await page.request.get("/api/account", { headers: spoof })).json()).username).toBe("reader-two");
  await signInAs("");
  expect((await page.request.get("/api/account", { headers: spoof })).status()).toBe(401);
  expect((await page.request.get("/api/library", { headers: { ...spoof, "X-FireLight-Account": owner.id } })).status()).toBe(401);
  await signInAs("reader-two");

  // An upload larger than the limit is refused while it is read.
  const huge = JSON.stringify({ operations: [], padding: "x".repeat(300 * 1024) });
  const tooBig = await page.request.post("/api/sync", { headers: { ...bound, "Content-Type": "application/json" }, data: huge });
  expect(tooBig.status()).toBe(413);

  // Granted the sample library, the reader sees it and can download a book.
  await control("/grant/reader-two/fixture");
  await page.reload();
  await expect(tiles(page).first()).toBeVisible({ timeout: 20_000 });
  await openGlassOrchard(page);
  await page.goto("/");
  await expect(tiles(page).first()).toBeVisible();
  const held = () =>
    page.evaluate(
      (name) =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => {
            const count = request.result.transaction("chapters").objectStore("chapters").count();
            count.onsuccess = () => {
              resolve(count.result);
              request.result.close();
            };
          };
          request.onerror = () => reject(request.error);
        }),
      `firelight-${reader.id}`,
    );
  expect(await held()).toBeGreaterThan(0);

  // When the grant is removed, the books leave the library and the device on the next sync.
  await control("/revoke/reader-two/fixture");
  const synced = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 20_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await synced;
  await expect(page.getByText("No books are shared with you yet.")).toBeVisible();
  await expect.poll(held).toBe(0);

  // A turned-off account gets nothing.
  await control("/disable/reader-two");
  await page.reload();
  await expect(page.getByText("This FireLight account is turned off.")).toBeVisible({ timeout: 20_000 });
  await page.context().close();
});

test("a page made for one reader never hands its changes to another; they wait for their reader", async ({ browser }) => {
  const page = await freshBrowser(browser);
  await openLibrary(page);
  const owner = await accountOf(page);
  const before = await liveBookmarks(page, owner.id);
  await openGlassOrchard(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();

  // Offline, the owner bookmarks a page: the change waits on the device.
  await control("/offline");
  await bookmarkHere(page);

  // Someone else signs in in this browser while the page is still open.
  await signInAs("reader-two");
  await control("/online");
  const reader = await accountOf(page);
  const reloaded = page.waitForEvent("framenavigated");
  const refused = page.waitForResponse((response) => response.url().endsWith("/api/sync") && response.status() === 409, { timeout: 20_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await refused;
  await reloaded;
  await expect.poll(() => pageReader(page)).toBe("reader-two");
  // Let the page's first sync as reader-two finish before the sign-in changes again.
  await page.waitForLoadState("networkidle");
  const theirs = await (await page.request.get("/api/sync", { headers: { "X-FireLight-Account": reader.id } })).json();
  expect(theirs.bookmarks).toEqual([]);
  expect(theirs.positions).toEqual([]);

  // Back as the owner: the waiting bookmark uploads to the owner.
  await signInAs("test-owner");
  const uploaded = page.waitForResponse((response) => response.url().endsWith("/api/sync") && response.request().method() === "POST", {
    timeout: 20_000,
  });
  await page.reload();
  await uploaded;
  await expect.poll(() => pageReader(page)).toBe("test-owner");
  expect(await liveBookmarks(page, owner.id)).toBe(before + 1);
  await page.context().close();
});

test("another tab learns at once that someone else signed in, and reloads for them", async ({ browser }) => {
  const first = await freshBrowser(browser);
  await openLibrary(first);
  const second = await first.context().newPage();
  await openLibrary(second);

  await signInAs("reader-two");
  const firstReloaded = first.waitForEvent("framenavigated");
  await second.reload();
  await expect.poll(() => pageReader(second)).toBe("reader-two");
  await firstReloaded;
  await expect(first.getByText("No books are shared with you yet.")).toBeVisible({ timeout: 20_000 });
  await first.context().close();
});

test("sign out asks before losing changes, then removes this reader's data and stays signed out", async ({ browser }) => {
  const page = await freshBrowser(browser);
  await openLibrary(page);
  const before = await liveBookmarks(page, (await accountOf(page)).id);
  await openGlassOrchard(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await control("/offline");
  await page.keyboard.press("ArrowRight");
  await bookmarkHere(page);
  await page.goBack();
  await expect(tiles(page).first()).toBeVisible();

  // Offline: the change cannot upload, so the reader is asked.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  const ask = page.getByRole("alertdialog", { name: /not been saved to FireLight/ });
  await expect(ask).toBeVisible({ timeout: 30_000 });
  await ask.getByRole("button", { name: "Stay signed in" }).click();
  await expect(ask).toBeHidden();
  await expect(tiles(page).first()).toBeVisible();

  // Online again, with a second tab open: sign out uploads, then clears this device.
  await control("/online");
  const other = await page.context().newPage();
  await openLibrary(other);
  expect(await databases(page)).toContain("firelight");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Signed out" })).toBeVisible({ timeout: 30_000 });
  await expect(other.getByText("FireLight was signed out in another window.")).toBeVisible();
  expect(await databases(page)).toEqual([]);

  // The sign-in portal still knows this browser, but FireLight stays signed out until asked.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Signed out" })).toBeVisible();
  expect(await databases(page)).toEqual([]);
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(tiles(page).first()).toBeVisible({ timeout: 20_000 });
  // The bookmark made offline was uploaded before the device was cleared.
  expect(await liveBookmarks(page, (await accountOf(page)).id)).toBe(before + 1);
  await page.context().close();
});

test("a tab still finding its reader when another tab signs out does not reopen the reader's data", async ({ browser }) => {
  const page = await freshBrowser(browser);
  await openLibrary(page);
  // A second tab whose question "who is signed in?" is held until the sign-out has finished.
  const slow = await page.context().newPage();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await slow.route("**/api/account", async (route) => {
    await held;
    await route.continue();
  });
  const opening = slow.goto("/");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Signed out" })).toBeVisible({ timeout: 30_000 });
  release();
  await opening;
  await expect(slow.getByRole("heading", { name: "Signed out" })).toBeVisible({ timeout: 20_000 });
  expect(await databases(slow)).toEqual([]);
  await page.context().close();
});

test("another tab's unsaved place is saved and uploaded before it stops for a sign-out", async ({ browser }) => {
  const library = await freshBrowser(browser);
  await openLibrary(library);
  const owner = await accountOf(library);
  const reader = await library.context().newPage();
  await openLibrary(reader);
  await openGlassOrchard(reader);
  // Scroll view saves after scrolling pauses (0.7 s); sign out before that.
  const before = (await reader.locator(".fl-reader").getAttribute("data-place")) ?? "";
  await reader.mouse.wheel(0, 900);
  await expect.poll(async () => (await reader.locator(".fl-reader").getAttribute("data-place")) ?? "").not.toBe(before);
  await library.getByRole("button", { name: "More" }).click();
  await library.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(library.getByRole("heading", { name: "Signed out" })).toBeVisible({ timeout: 30_000 });
  // The place the reader tab had when it stopped is the one FireLight has.
  await expect(reader.getByText("FireLight was signed out in another window.")).toBeVisible();
  const places = (await (await library.request.get("/api/sync", { headers: { "X-FireLight-Account": owner.id } })).json()).positions as Array<{
    chapter: number;
    paragraph: number;
    offset: number;
    updatedAt: string;
  }>;
  const newest = places.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  expect(`${newest.chapter}:${newest.paragraph}:${newest.offset}`).not.toBe(before);
  await library.context().close();
});

test("a tab that will not let go finishes the sign-out when it closes; a re-created database is removed again", async ({ browser }) => {
  const page = await freshBrowser(browser);
  await openLibrary(page);
  // An app version from before readers: it keeps the original database open and ignores requests to close.
  const old = await page.context().newPage();
  await old.goto("/manifest.webmanifest");
  await old.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("firelight");
        request.onsuccess = () => {
          (window as unknown as { held: IDBDatabase }).held = request.result;
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
  );
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  const failed = page.getByRole("alertdialog", { name: "Signing out did not finish" });
  await expect(failed).toBeVisible({ timeout: 30_000 });
  await expect(failed).toContainText("Another FireLight tab is still open.");

  // The old tab closes its database: the deletion completes and is recorded.
  await old.evaluate(() => (window as unknown as { held: IDBDatabase }).held.close());
  await expect.poll(() => databases(page)).toEqual([]);
  await failed.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByRole("heading", { name: "Signed out" })).toBeVisible({ timeout: 20_000 });

  // The old app version writes a reading place again, re-creating the database, and keeps it open:
  // the signed-out page says the cleanup is not finished, rather than claiming it is.
  await old.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("firelight", 2);
        request.onupgradeneeded = () => request.result.createObjectStore("positions", { keyPath: "book" });
        request.onsuccess = () => {
          (window as unknown as { held: IDBDatabase }).held = request.result;
          const tx = request.result.transaction("positions", "readwrite");
          tx.objectStore("positions").put({ book: "b_00000000000000000000", quote: "words from a book" });
          tx.oncomplete = () => resolve();
        };
        request.onerror = () => reject(request.error);
      }),
  );
  expect(await databases(page)).toEqual(["firelight"]);
  await page.reload();
  await expect(page.getByText("Some FireLight data is still on this device")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveCount(0);

  // Once the old tab lets go, the next load removes it.
  await old.evaluate(() => (window as unknown as { held: IDBDatabase }).held.close());
  await page.reload();
  await expect(page.getByText("Your books, places and bookmarks were removed from this device.")).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => databases(page)).toEqual([]);
  await page.context().close();
});

test("leaving while asked about unsaved changes keeps them: nothing is removed without a yes", async ({ browser }) => {
  const page = await freshBrowser(browser);
  await openLibrary(page);
  const owner = await accountOf(page);
  const before = await liveBookmarks(page, owner.id);
  await openGlassOrchard(page);
  await page.getByRole("button", { name: "Switch to pages" }).click();
  await control("/offline");
  await page.keyboard.press("ArrowRight");
  await bookmarkHere(page);
  await page.goBack();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("alertdialog", { name: /not been saved to FireLight/ })).toBeVisible({ timeout: 30_000 });

  // The reader reloads instead of answering: the sign-out is abandoned and the change is kept.
  await page.reload();
  await expect(tiles(page).first()).toBeVisible({ timeout: 20_000 });
  expect(await databases(page)).toContain("firelight");
  await control("/online");
  const uploaded = page.waitForResponse((response) => response.url().endsWith("/api/sync") && response.request().method() === "POST", {
    timeout: 20_000,
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await uploaded;
  expect(await liveBookmarks(page, owner.id)).toBe(before + 1);
  await page.context().close();
});
