// Library management (docs/architecture.md, "Removing books"), on the book
// files test server: "Remove from my library" (each reader's own, synced to
// their devices) and an admin deleting a book file in the writable _Usenet
// folder, then putting it back.

import { expect, test, type Page } from "@playwright/test";
import { showReadingControls } from "./reader-controls.ts";

const CONTROL = "http://127.0.0.1:3401";
const SPARE_FOLDER = "_Usenet/Spare.Copy.Cy.Pell.EPUB";

test.use({ baseURL: "http://127.0.0.1:3400" });

test.beforeEach(({ page }) => {
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") console.log(`[browser ${message.type()}] ${message.text()}`);
  });
});

const spare = (page: Page) => page.getByRole("button", { name: /^Spare Copy, / });

async function onDisk(rel: string): Promise<boolean> {
  const response = await fetch(`${CONTROL}/books/exists/${encodeURIComponent(rel)}`);
  return response.status === 204;
}

async function syncNow(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  const done = page.waitForResponse((response) => response.url().includes("/api/library"), { timeout: 30_000 });
  await page.getByRole("menuitem", { name: /Sync now/ }).click();
  await done;
}

async function editLibrary(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: /Edit library/ }).click();
  await expect(page.getByText("Editing library")).toBeVisible();
}

/** Book ids installed on this device (IndexedDB "installed" record). */
function installed(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open("firelight");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const get = request.result.transaction("kv").objectStore("kv").get("installed");
          get.onsuccess = () => resolve(Object.keys((get.result ?? {}) as Record<string, unknown>));
        };
      }),
  );
}

test("a book removed from the library leaves every device, and comes back where the reader was", async ({ page, browser }) => {
  await page.goto("/");
  await expect(spare(page)).toBeVisible({ timeout: 30_000 });
  await spare(page).click();
  await expect(page.locator("section.fl-chapter").first()).toBeVisible({ timeout: 30_000 });
  const id = new URL(page.url()).searchParams.get("book") ?? "";
  await expect.poll(() => installed(page)).toContain(id);
  // Read on to chapter 2, so the book has a place.
  await expect(page.locator('[data-c="2"][data-p="1"]')).toBeAttached({ timeout: 15_000 });
  await page.locator(".fl-reader-scroll").focus();
  await page.keyboard.press("Shift");
  await page.evaluate(() => {
    const container = document.querySelector<HTMLElement>(".fl-reader-scroll")!;
    const element = document.querySelector<HTMLElement>('[data-c="2"][data-p="1"]')!;
    container.scrollTop = element.offsetTop - 24;
  });
  await page.waitForTimeout(1500); // the place is saved 0.7 s after scrolling stops

  // A second device of the same reader has the book too.
  const other = await browser.newContext();
  const tablet = await other.newPage();
  await tablet.goto("/");
  await expect(spare(tablet)).toBeVisible({ timeout: 30_000 });

  // Remove it from the reader's contents sheet.
  await showReadingControls(page);
  await page.getByRole("button", { name: "Contents and bookmarks" }).click();
  await page.getByRole("button", { name: "Remove from library" }).click();
  const prompt = page.getByRole("alertdialog");
  await expect(prompt).toContainText("Your place and bookmarks are kept");
  // An admin may also delete the file: offered, not chosen by default.
  await expect(prompt.getByRole("checkbox", { name: "Also delete the file from the books folder" })).not.toBeChecked();
  await prompt.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await expect(spare(page)).toHaveCount(0);
  await expect.poll(() => installed(page)).not.toContain(id);
  // Only this reader's library changed: the file is still there.
  expect(await onDisk(SPARE_FOLDER)).toBe(true);

  // The other device learns of it on its next sync.
  await expect.poll(async () => {
    await syncNow(tablet);
    return spare(tablet).count();
  }, { timeout: 30_000 }).toBe(0);
  await other.close();

  // Edit library shows it faded; tapping it brings it back.
  await editLibrary(page);
  const back = page.getByRole("button", { name: "Bring back Spare Copy" });
  await expect(back).toBeVisible();
  await page.screenshot({ path: "test-results/screens/manage-edit-library.png" });
  // The change uploads shortly after (it stays queued on the device until it does).
  const uploaded = page.waitForResponse((response) => response.url().endsWith("/api/sync") && response.request().method() === "POST");
  await back.click();
  await uploaded;
  await page.getByRole("button", { name: "Done" }).click();
  await expect(spare(page)).toBeVisible();
  // Its place was kept.
  await expect(spare(page)).toHaveAccessibleName(/Ch 2 of 2/);
});

test("an admin deletes a book's file, which can be put back with the reader's place", async ({ page }) => {
  await page.goto("/");
  await expect(spare(page)).toBeVisible({ timeout: 30_000 });
  await editLibrary(page);
  await page.getByRole("button", { name: "Remove Spare Copy from library" }).click();
  const prompt = page.getByRole("alertdialog");
  await prompt.getByRole("checkbox", { name: "Also delete the file from the books folder" }).check();
  await expect(prompt).toContainText("leaves the library for everyone");
  await expect(prompt).toContainText("30 days");
  await page.screenshot({ path: "test-results/screens/manage-delete-file.png" });
  await prompt.getByRole("button", { name: "Delete file" }).click();
  await expect(prompt).toHaveCount(0, { timeout: 30_000 });

  // The download folder left the books folder; the book left the library.
  expect(await onDisk(SPARE_FOLDER)).toBe(false);
  await expect(page.getByRole("button", { name: /Spare Copy/ })).toHaveCount(0);
  const deleted = page.getByRole("region", { name: "Deleted book files" });
  await expect(deleted).toContainText("Spare Copy");
  await expect(deleted).toContainText("deleted for good on");

  // Put back: the folder and the book return.
  await deleted.getByRole("button", { name: "Put back" }).click();
  await expect(deleted).toHaveCount(0, { timeout: 30_000 });
  expect(await onDisk(`${SPARE_FOLDER}/Spare Copy - Cy Pell.epub`)).toBe(true);
  expect(await onDisk(`${SPARE_FOLDER}/Spare.Copy.nfo`)).toBe(true);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(spare(page)).toBeVisible({ timeout: 30_000 });
  // The place from the first test is still there (same book id).
  await expect(spare(page)).toHaveAccessibleName(/Ch 2 of 2/);
});

test("a reader who is not an admin is never offered to delete a file", async ({ page }) => {
  await fetch(`${CONTROL}/user/reader-two`, { method: "POST" });
  try {
    // The reader exists once they have signed in; then they are given the book files.
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible({ timeout: 30_000 });
    const granted = await fetch(`${CONTROL}/grant/reader-two/bookfiles`, { method: "POST" });
    expect(granted.status).toBe(204);
    await page.reload();
    await expect(spare(page)).toBeVisible({ timeout: 30_000 });
    await editLibrary(page);
    await page.getByRole("button", { name: "Remove Spare Copy from library" }).click();
    const prompt = page.getByRole("alertdialog");
    await expect(prompt.getByRole("checkbox")).toHaveCount(0);
    await prompt.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("region", { name: "Deleted book files" })).toHaveCount(0);
    // The server refuses it too.
    const account = await page.evaluate(async () => (await (await fetch("/api/account")).json()) as { id: string });
    const refused = await page.evaluate(
      async ({ id }) => (await fetch("/api/books/deleted", { headers: { "X-FireLight-Account": id } })).status,
      account,
    );
    expect(refused).toBe(403);
  } finally {
    await fetch(`${CONTROL}/user/test-owner`, { method: "POST" });
  }
});
