import { expect, type Page } from "@playwright/test";

export async function showReadingControls(page: Page) {
  const footer = page.locator(".fl-reader-bottom");
  if (await footer.isVisible()) return;
  await page.getByRole("button", { name: "Show reading controls", exact: true }).press("Enter");
  await expect(footer).toBeVisible();
}
