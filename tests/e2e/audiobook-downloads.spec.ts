import { expect, test } from "@playwright/test";

const BOOKS = "http://127.0.0.1:3400";
const CONTROL = "http://127.0.0.1:3401";
test.use({ baseURL: BOOKS });

test("Discover sends only an M4B release to the audiobook queue and resumes it once imported", async ({ page }) => {
  await page.goto("/?discover=search&kind=audiobook&q=The%20Audio%20Orchard");
  await page.getByRole("button", { name: /The Audio Orchard.*Audiobook edition/ }).click();
  const trigger = page.getByRole("button", { name: "Find audiobook releases", exact: true });
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Find audiobooks" });
  const release = sheet.getByRole("radio", { name: "The Audio Orchard (M4B)" });
  await expect(release).toBeVisible();
  await expect(sheet.getByRole("radio", { name: /MP3/ })).toHaveCount(0);
  await expect(sheet.getByText("Completed audiobooks are added to your library.")).toBeVisible();

  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(trigger).toBeFocused();
  const searches = page.waitForResponse((response) => response.url().endsWith("/api/find-audiobooks") &&
    response.request().method() === "POST");
  await trigger.click();
  const { results } = await (await searches).json();
  const id = results[0].id;
  const { id: owner } = await (await page.request.get("/api/account")).json();
  const headers = { Origin: BOOKS, "X-FireLight-Account": owner };
  const wrongFormat = await page.request.post("/api/find-books", { headers, data: { ids: [id], destination: "private" } });
  expect((await wrongFormat.json()).outcomes).toEqual([{ id, status: "expired" }]);
  const initial = await page.request.get(CONTROL + "/audiobooks/queued");
  const sent = (await initial.json() as string[]).length;
  await release.check();
  await sheet.getByRole("button", { name: "Send to SABnzbd", exact: true }).click();
  await expect(sheet.getByText("Sent to SABnzbd", { exact: true })).toBeVisible();
  const jobs = sheet.getByRole("region", { name: "Audiobook downloads" });
  await expect(jobs.getByText("The Audio Orchard", { exact: true })).toBeVisible();
  const replay = await page.request.post("/api/find-audiobooks", { headers, data: { id } });
  expect(["active", "ready"]).toContain((await replay.json()).outcomes[0].status);
  expect((await (await page.request.get(CONTROL + "/audiobooks/queued")).json()).length).toBe(sent + 1);

  if (process.env.E2E_AUDIOBOOK_M4B) {
    await jobs.getByRole("button", { name: "Listen to The Audio Orchard" }).click({ timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "The Audio Orchard", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    const library = await page.request.get("/api/library", { headers });
    const { audiobooks } = await library.json();
    const imported = audiobooks.find((book: { id: string }) => book.id === "ab_dl_" + id.replaceAll("-", ""));
    expect(imported.title).toBe("The Audio Orchard");
    const media = await page.request.get(`/api/audiobook/media?account=${owner}&book=${imported.id}&revision=${imported.revision}`,
      { headers: { Range: "bytes=0-31" } });
    expect(media.status()).toBe(206);
    expect((await media.body()).subarray(4, 8).toString()).toBe("ftyp");
  }
});

test("a failed audiobook download allows another release for the same work", async ({ page }) => {
  const { id: owner } = await (await page.request.get("/api/account")).json();
  const headers = { Origin: BOOKS, "X-FireLight-Account": owner };
  const endpoint = "/api/find-audiobooks";
  const search = await page.request.post(endpoint, { headers, data: { book: { title: "The Retry Orchard", author: "Ada Quill", hardcoverId: 503 } } });
  const { results } = await search.json();
  expect(results).toHaveLength(2);
  const [first, second] = results;
  const send = async (id: string) => (await (await page.request.post(endpoint, { headers, data: { id } })).json()).outcomes[0].status;
  expect(await send(first.id)).toBe("sent");
  await expect.poll(async () => {
    const { jobs } = await (await page.request.get(endpoint, { headers })).json();
    return jobs.find((job: { id: string }) => job.id === first.id)?.detail;
  }).toMatch(/marked this download failed/);
  expect(await send(first.id)).toBe("audio_failed");
  expect(await send(second.id)).toBe("sent");
  const queued = await (await page.request.get(CONTROL + "/audiobooks/queued")).json();
  expect(queued.filter((id: string) => id === "failed-audiobook" || id === "alternate-audiobook"))
    .toEqual(["failed-audiobook", "alternate-audiobook"]);
});
