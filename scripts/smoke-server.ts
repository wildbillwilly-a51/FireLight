// Starts the built standalone server the way the Docker image does and checks
// health, sign-in, the security policy and the data API. Run after `npm run build`:
//   node scripts/smoke-server.ts

import { spawnSync } from "node:child_process";
import path from "node:path";
import { startStandalone, waitForHealth } from "./standalone.ts";

const port = Number(process.env.SMOKE_PORT ?? 3100);
const base = `http://127.0.0.1:${port}`;
const owner = { "Remote-User": "test-owner" };
const { server } = startStandalone(port);

const failures: string[] = [];
function check(condition: boolean, label: string) {
  process.stdout.write(`${condition ? "ok  " : "FAIL"} ${label}\n`);
  if (!condition) failures.push(label);
}

try {
  await waitForHealth(base);
  const health = await fetch(`${base}/api/health`);
  const body = (await health.json()) as { ok?: boolean; database?: string };
  check(health.status === 200 && body.ok === true && body.database === "ok", "/api/health reports ok");

  const anonymous = await fetch(`${base}/`, { redirect: "manual" });
  check(anonymous.status === 401, "a page without the sign-in proxy headers is refused (401)");

  const apiAnonymous = await fetch(`${base}/api/library`);
  check(
    apiAnonymous.status === 401 && (apiAnonymous.headers.get("content-type") ?? "").includes("json"),
    "an API call without the sign-in proxy headers gets 401 JSON",
  );

  const stranger = await fetch(`${base}/`, { headers: { "Remote-User": "someone-else" } });
  check(stranger.status === 403, "another account is refused (403)");

  const page = await fetch(`${base}/`, { headers: owner });
  const html = await page.text();
  const csp = page.headers.get("content-security-policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? "";
  check(page.status === 200, "the owner gets the app page (200)");
  check(Boolean(nonce) && csp.includes("default-src 'self'") && csp.includes("frame-ancestors 'none'"), "a strict CSP with a nonce is sent");
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]);
  check(scripts.length > 0 && scripts.every((tag) => tag.includes(`nonce="${nonce}"`)), "every script tag carries the nonce");
  check(/rel="manifest"/.test(html), "the page links the app manifest");
  const cookie = page.headers.get("set-cookie") ?? "";
  check(/firelight_session=/.test(cookie) && /HttpOnly/i.test(cookie), "a signed httpOnly session cookie is set");

  // Readers (docs/multi-user-plan.md, phase A): the owner is the admin named by
  // FIRELIGHT_OWNER_USER, and every data request names the reader it is for.
  const account = (await (await fetch(`${base}/api/account`, { headers: owner })).json()) as { id: string; role: string; legacyDeviceData: boolean };
  check(account.role === "admin" && account.legacyDeviceData === true, "the owner is the admin who owns the earlier reading data");
  const unbound = await fetch(`${base}/api/library`, { headers: owner });
  check(unbound.status === 428, "a data request that names no reader is refused (428)");
  const reader = { ...owner, "X-FireLight-Account": account.id };
  const otherReader = await fetch(`${base}/api/library`, { headers: { ...owner, "X-FireLight-Account": "u_00000000000000000000" } });
  check(otherReader.status === 409, "a data request for another reader is refused (409)");

  const library = (await (await fetch(`${base}/api/library`, { headers: reader })).json()) as {
    series: Array<{ title: string; books: Array<{ id: string; archived: boolean; chapters: Array<{ number: number }> }> }>;
  };
  check(
    library.series.map((series) => series.title).join("|") === "The Lantern Road|Salt and Cinder|The Glass Orchard",
    "the library manifest lists the sample series in started order",
  );
  const salt = library.series[1].books[0];
  const chapters = (await (await fetch(`${base}/api/books/${salt.id}/chapters?numbers=1,2`, { headers: reader })).json()) as {
    chapters: Array<{ number: number; text: string }>;
  };
  check(chapters.chapters.length === 2 && chapters.chapters[0].text.length > 200, "chapter text downloads");

  const sync = await fetch(`${base}/api/sync`, {
    method: "POST",
    headers: { ...reader, "Content-Type": "application/json" },
    body: JSON.stringify({ operations: [] }),
  });
  check(sync.status === 200, "the sync endpoint accepts an empty upload");

  // The book importer runs from the image's layout (copied like the Dockerfile does).
  const importer = spawnSync(process.execPath, [path.join(".next", "standalone", "importer", "books", "selfcheck.ts")], { encoding: "utf8", timeout: 60_000 });
  check(importer.status === 0 && /importer ok/.test(importer.stdout), `the book importer runs from the standalone layout (${importer.stdout.trim() || importer.stderr.trim()})`);

  for (const asset of ["/sw.js", "/manifest.webmanifest", "/icons/icon-192.png", "/fonts/literata-latin-opsz-normal.woff2"]) {
    const response = await fetch(`${base}${asset}`);
    check(response.status === 200, `${asset} is served without sign-in`);
  }
} catch (error) {
  failures.push((error as Error).message);
  process.stdout.write(`FAIL ${(error as Error).message}\n`);
} finally {
  server.kill("SIGTERM");
}

if (failures.length) {
  process.stdout.write(`\n${failures.length} smoke check(s) failed.\n`);
  process.exit(1);
}
process.stdout.write("\nSmoke checks passed.\n");
