import { expect, test, type Page } from "@playwright/test";

const app = "http://127.0.0.1:3400";
const main = (page: Page) => page.getByRole("main");
const nav = (page: Page) => page.getByRole("navigation", { name: "FireLight sections" });

test("Hardcover typeahead, Discover Saved, and manual additions share Want to Read", async ({ page }) => {
  await page.goto(app + "/?my-reads");
  const want = page.getByRole("button", { name: "Want to Read", exact: true });
  await want.click();
  const add = page.getByRole("button", { name: "Add book", exact: true });
  await add.click();
  const form = page.getByRole("dialog", { name: "Add book" });
  await expect(form.getByLabel("Status")).toHaveValue("want");
  await form.getByLabel("Title").fill("Lantern Keeper");
  const matches = form.getByRole("list", { name: "Hardcover matches" });
  const result = matches.getByRole("button", { name: /The Lantern Keeper/ });
  await expect(result).toBeVisible();
  expect((await result.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await form.evaluate((sheet) => sheet.scrollWidth <= sheet.clientWidth)).toBe(true);
  await page.screenshot({ path: "test-results/screens/my-reads-hardcover-phone.png" });
  await matches.getByRole("button", { name: /The Lantern Keeper/ }).click();
  await expect(form).toHaveCount(0);
  await expect(main(page).getByText("The Lantern Keeper", { exact: true })).toBeVisible();
  await expect(add).toBeFocused();

  await page.goto(app + "/?discover=home&catalogBook=5");
  await expect(page.getByRole("heading", { name: "Orchard Lights" })).toBeVisible();
  await page.getByRole("button", { name: "Save for later" }).click();
  await expect(page.getByRole("button", { name: "Remove from Saved" })).toBeVisible();
  await nav(page).getByRole("button", { name: "My Reads" }).click();
  await want.click();
  await expect(main(page).getByText("Orchard Lights", { exact: true })).toBeVisible();
  await expect(main(page).getByText("The Lantern Keeper", { exact: true })).toBeVisible();

  await add.click();
  await form.getByLabel("Title").fill("Planning only paperback");
  await expect(form.getByRole("status")).toHaveText(/No Hardcover matches/);
  await form.getByLabel("Author").fill("Mina Page");
  await page.locator(".fl-sheet-backdrop").last().tap({ position: { x: 8, y: 8 } });
  const discard = page.getByRole("alertdialog", { name: "Discard these changes?" });
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(form.getByLabel("Author")).toHaveValue("Mina Page");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await main(page).getByRole("button", { name: /Planning only paperback/ }).click();
  const detail = page.getByRole("dialog", { name: "Planning only paperback" });
  await detail.getByRole("button", { name: "Start reading" }).click();
  await detail.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "In progress", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(main(page).getByText("Planning only paperback", { exact: true })).toBeVisible();
});

test("annual goals sync across devices and the recap can show an earlier year", async ({ page, browser }) => {
  await page.goto(app + "/?my-reads");
  const currentYear = new Date().getFullYear();
  const priorYear = currentYear - 1;
  const add = page.getByRole("button", { name: "Add book", exact: true });
  await add.click();
  const form = page.getByRole("dialog", { name: "Add book" });
  await form.getByLabel("Title").fill("Last year's paperback");
  await form.getByLabel("Status").selectOption("read");
  await form.getByLabel("Finish date").fill(priorYear + "-12-31");
  await form.getByLabel("Your rating").selectOption("4");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toHaveCount(0);

  const yearButton = page.getByRole("button", { name: "Reading year" });
  await yearButton.click();
  const panel = page.getByRole("dialog", { name: "Reading year" });
  await panel.getByLabel("Year", { exact: true }).selectOption(String(priorYear));
  await expect(panel.getByText("Last year's paperback")).toBeVisible();
  await expect(panel.getByText("4.0 average rating")).toBeVisible();
  const goal = panel.getByLabel("Book goal");
  await goal.fill("3");
  await panel.getByRole("button", { name: "Close" }).click();
  const discard = page.getByRole("alertdialog", { name: "Discard this goal change?" });
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(goal).toHaveValue("3");

  await page.context().setOffline(true);
  try {
    await goal.fill("7");
    await panel.getByRole("button", { name: "Save goal" }).click();
    await expect(panel.getByText("1 of 7 finished")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/my-reads-year-phone.png" });
    await page.locator(".fl-sheet-backdrop").last().tap({ position: { x: 8, y: 8 } });
    await expect(panel).toHaveCount(0);
    await expect(yearButton).toBeFocused();
    await expect(page.getByText(/Waiting to sync/)).toBeVisible();
  } finally {
    await page.context().setOffline(false);
  }
  await expect(page.getByText(/Waiting to sync/)).toHaveCount(0);

  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "light" });
  try {
    await desktop.goto(app + "/?my-reads");
    await desktop.getByRole("button", { name: "Reading year" }).click();
    const recap = desktop.getByRole("dialog", { name: "Reading year" });
    await recap.getByLabel("Year", { exact: true }).selectOption(String(priorYear));
    await expect(recap.getByText("1 of 7 finished")).toBeVisible();
    const meter = recap.getByRole("progressbar", { name: "Reading goal progress" });
    await expect(meter).toHaveClass(/fl-progress/);
    await expect(meter).toHaveAttribute("aria-valuenow", "1");
    await expect(recap.getByText("Last year's paperback")).toBeVisible();
    await desktop.screenshot({ path: "test-results/screens/my-reads-year-desktop.png" });
    await recap.getByRole("button", { name: "Close" }).click();
    await expect(desktop.getByRole("button", { name: "Reading year" })).toBeFocused();
  } finally {
    await desktop.close();
  }
});


test("a finished Hardcover book suggests a next read from inside My Reads", async ({ page }) => {
  await page.goto(app + "/?my-reads");
  await page.getByRole("button", { name: "Add book", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add book" });
  await form.getByLabel("Title").fill("Lantern Keeper");
  const matches = form.getByRole("list", { name: "Hardcover matches" });
  await expect(matches.getByRole("button", { name: /The Lantern Keeper/ })).toBeVisible();
  await form.getByLabel("Status").selectOption("read");
  await form.getByLabel("Your rating").selectOption("5");
  await matches.getByRole("button", { name: /The Lantern Keeper/ }).click();
  await expect(form).toHaveCount(0);
  await expect(main(page).getByText("The Lantern Keeper", { exact: true })).toBeVisible();
  await expect(page.getByText(/Waiting to sync/)).toHaveCount(0);
  await page.getByRole("button", { name: "Want to Read", exact: true }).click();
  const ideas = page.getByRole("button", { name: "Ideas for your next read" });
  await ideas.click();
  const dialog = page.getByRole("dialog", { name: "Ideas for your next read" });
  await expect(dialog.getByText("Based on The Lantern Keeper")).toBeVisible();
  const sequel = dialog.getByRole("button", { name: /The Lantern Sequel/ });
  await expect(sequel).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(ideas).toBeFocused();
  await ideas.click();
  await page.locator(".fl-sheet-backdrop").last().tap({ position: { x: 8, y: 8 } });
  await expect(dialog).toHaveCount(0);
  await ideas.click();
  await sequel.click();
  await expect(page.getByRole("heading", { name: "The Lantern Sequel" })).toBeVisible();
});
