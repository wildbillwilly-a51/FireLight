import { existsSync, rmSync } from "node:fs";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { hardcoverDeploymentFile, hardcoverEndpoint, hardcoverSecretFile, hardcoverSettings, hardcoverToken,
  sessionSecret, type HardcoverSettings } from "@/lib/server/config.ts";
import { HardcoverAccessError, testHardcoverConnection } from "@/lib/server/hardcover.ts";
import { writeHardcoverSecret } from "@/lib/server/connection-secret.ts";
import { json, problem, readJson } from "@/lib/server/http.ts";

export const dynamic = "force-dynamic";

function authorized(request: Request, write = false) {
  const signed = signedIn(request, { bind: true });
  if (signed instanceof Response) return signed;
  if (!isAdmin(signed)) return problem(403, "Only an admin can manage Hardcover.", "admin_only");
  if (write) {
    const site = request.headers.get("sec-fetch-site");
    const origin = request.headers.get("origin");
    if (site ? site !== "same-origin" : origin && origin !== new URL(request.url).origin) {
      return problem(403, "Open FireLight directly to manage Hardcover.");
    }
  }
  return signed;
}

function status() {
  const managed = Boolean(hardcoverDeploymentFile());
  return {
    connected: hardcoverSettings() !== null,
    managed,
    canSave: !managed && Boolean(sessionSecret()),
    needsKey: managed || existsSync(hardcoverSecretFile()),
  };
}

async function verify(request: Request, settings: HardcoverSettings) {
  try {
    await testHardcoverConnection(settings, AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]));
    return null;
  } catch (error) {
    return error instanceof HardcoverAccessError
      ? problem(422, "Hardcover could not read the catalog and public lists with this token.")
      : problem(424, "Couldn’t reach Hardcover. Try again shortly.");
  }
}

export function GET(request: Request) {
  const signed = authorized(request);
  return signed instanceof Response ? signed : json(status());
}

let testAgainAt = 0;
let connectionRevision = 0;

function reserveTest(cooldown: number) {
  if (Date.now() < testAgainAt) return problem(429, "Give Hardcover a few seconds before testing again.");
  testAgainAt = Date.now() + cooldown;
  return null;
}

export async function POST(request: Request) {
  const signed = authorized(request, true);
  if (signed instanceof Response) return signed;
  const settings = hardcoverSettings();
  if (!settings) return problem(409, "Connect Hardcover before testing it.");
  const busy = reserveTest(10_000);
  if (busy) return busy;
  return await verify(request, settings) ?? json({ ...status(), verified: true });
}

export async function PUT(request: Request) {
  const signed = authorized(request, true);
  if (signed instanceof Response) return signed;
  if (hardcoverDeploymentFile()) return problem(409, "This connection is managed by the FireLight deployment.");
  const key = sessionSecret();
  if (!key) return problem(409, "Set up FireLight’s server secret before saving a connection.");
  if (request.headers.get("content-type")?.split(";", 1)[0].trim() !== "application/json") {
    return problem(415, "Send the connection in JSON.");
  }
  const body = await readJson(request, 4096).catch(() => null) as { token?: unknown } | null;
  const token = hardcoverToken(body?.token);
  if (!token) return problem(400, "Enter a valid Hardcover API token.");
  const busy = reserveTest(2_000);
  if (busy) return busy;
  const revision = connectionRevision;
  const problemResponse = await verify(request, { token, endpoint: hardcoverEndpoint() });
  if (problemResponse) return problemResponse;
  if (request.signal.aborted) return problem(408, "The connection check was interrupted.");
  if (revision !== connectionRevision) return problem(409, "The connection changed. Reopen Settings and try again.");
  try {
    writeHardcoverSecret(hardcoverSecretFile(), key, token);
    connectionRevision++;
    return json({ ...status(), verified: true });
  } catch {
    return problem(500, "FireLight could not save the connection.");
  }
}

export function DELETE(request: Request) {
  const signed = authorized(request, true);
  if (signed instanceof Response) return signed;
  if (hardcoverDeploymentFile()) return problem(409, "This connection is managed by the FireLight deployment.");
  try {
    rmSync(hardcoverSecretFile(), { force: true });
    connectionRevision++;
    return json(status());
  } catch {
    return problem(500, "FireLight could not disconnect Hardcover.");
  }
}
