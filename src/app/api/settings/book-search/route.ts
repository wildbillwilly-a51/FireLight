import { existsSync, rmSync } from "node:fs";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { bookDownloadFolders } from "@/lib/server/book-downloads.ts";
import { checkBookSearchConnection } from "@/lib/server/book-search-connection.ts";
import {
  bookSearchDeploymentManaged, bookSearchSecretFile, bookSearchSettings, parseBookSearchSettings,
  saveBookSearchSettings, sessionSecret, type BookSearchSettings,
} from "@/lib/server/config.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";

export const dynamic = "force-dynamic";

function authorized(request: Request, write = false) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can manage book search.", "admin_only");
  if (write && !sameOriginWrite(request)) return problem(403, "Open FireLight directly to manage book search.");
  return null;
}

async function status() {
  const intakeReady = await bookDownloadFolders() !== null;
  const managed = bookSearchDeploymentManaged();
  const settings = bookSearchSettings();
  return {
    connected: settings !== null,
    managed,
    canSave: !managed && Boolean(sessionSecret()),
    needsKeys: !settings && existsSync(bookSearchSecretFile()),
    intakeReady,
    hydraUrl: settings?.hydra.href,
    sabUrl: settings?.sab.href,
  };
}

let checking = false;
let revision = 0;

async function verified(request: Request, settings: BookSearchSettings, save = false) {
  if (checking) return problem(429, "FireLight is already checking these connections.");
  checking = true;
  const before = revision;
  try {
    const error = await checkBookSearchConnection(settings, AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]));
    if (request.signal.aborted) return problem(408, "The connection check was interrupted.");
    if (error) return problem(422, error);
    if (revision !== before) return problem(409, "The connections changed. Reopen settings and try again.");
    if (save) {
      try {
        saveBookSearchSettings(settings);
        revision++;
      } catch {
        return problem(500, "FireLight could not save the connections.");
      }
    }
    return json(await status());
  } finally {
    checking = false;
  }
}

export async function GET(request: Request) {
  return authorized(request) ?? json(await status());
}

export async function POST(request: Request) {
  const denied = authorized(request, true);
  if (denied) return denied;
  const settings = bookSearchSettings();
  if (!settings) return problem(409, "Connect NZBHydra2 and SABnzbd before testing them.");
  return verified(request, settings);
}

export async function PUT(request: Request) {
  const denied = authorized(request, true);
  if (denied) return denied;
  if (bookSearchDeploymentManaged()) return problem(409, "These connections are managed by the FireLight deployment.");
  if (!sessionSecret()) return problem(409, "Set up FireLight’s server secret before saving connections.");
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return problem(415, "Send the connections in JSON.");
  }
  const body = await readJson(request, 16 * 1024).catch(() => null);
  const settings = parseBookSearchSettings(body);
  if (!settings) return problem(400, "Enter both service addresses and their keys. Use HTTP or HTTPS base addresses.");
  return verified(request, settings, true);
}

export async function DELETE(request: Request) {
  const denied = authorized(request, true);
  if (denied) return denied;
  if (bookSearchDeploymentManaged()) return problem(409, "These connections are managed by the FireLight deployment.");
  try {
    rmSync(bookSearchSecretFile(), { force: true });
    revision++;
    return json(await status());
  } catch {
    return problem(500, "FireLight could not disconnect book search.");
  }
}
