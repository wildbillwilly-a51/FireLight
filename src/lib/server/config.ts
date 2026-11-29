// Runtime server settings. Deployment secrets are read from mounted files.
// Connections configured by an admin are encrypted in the data volume.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { writableFolders } from "../books/delete-file.ts";
import { readConnectionSecret, readHardcoverSecret, writeConnectionSecret } from "./connection-secret.ts";

export type BookFilesSetting = {
  kind: "bookfiles";
  /** The books folder, mounted read-only. */
  dir: string;
  /**
   * Folders inside it (relative, e.g. "_Usenet") that are mounted writable:
   * an admin may delete book files there (FIRELIGHT_BOOKS_WRITABLE).
   */
  writable: string[];
  scanMinutes: number;
  settleSeconds: number;
  missingDays: number;
};

export type SourceSetting =
  | { kind: "fixture" }
  | BookFilesSetting;

// The data and migration folders are runtime locations, not code: the
// turbopackIgnore markers keep the build from tracing the whole project into
// the standalone output. The Dockerfile copies db/ explicitly.

export function dataDir(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.env.FIRELIGHT_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data"),
  );
}

export function databaseFile(): string {
  return path.join(dataDir(), "firelight.sqlite3");
}

export function localAuthEnabled(): boolean {
  return process.env.FIRELIGHT_AUTH_MODE?.trim().toLowerCase() === "local";
}

export function localSetupCode(): string {
  const file = process.env.FIRELIGHT_LOCAL_SETUP_FILE?.trim();
  if (!file) return "";
  try {
    return readFileSync(/*turbopackIgnore: true*/ file, "utf8").trim();
  } catch {
    return "";
  }
}

export type BookSearchSettings = { hydra: URL; hydraKey: string; sab: URL; sabKey: string };
export type HardcoverSettings = { endpoint: URL; token: string };

export function hardcoverDeploymentFile(): string | undefined {
  return process.env.FIRELIGHT_HARDCOVER_TOKEN_FILE?.trim() || undefined;
}

export function hardcoverSecretFile(): string {
  return path.join(dataDir(), "hardcover-catalog.enc");
}

export function hardcoverToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim().replace(/^Bearer\s+/i, "");
  return token && token.length <= 2048 && /^[\x21-\x7e]+$/.test(token) ? token : null;
}

export function hardcoverEndpoint(): URL {
  if (process.env.FIRELIGHT_ALLOW_FIXTURE === "true" && process.env.FIRELIGHT_HARDCOVER_FIXTURE_URL) {
    const fixture = new URL(process.env.FIRELIGHT_HARDCOVER_FIXTURE_URL);
    if (fixture.protocol === "http:" && fixture.hostname === "127.0.0.1" && !fixture.username && !fixture.password) {
      return fixture;
    }
  }
  return new URL("https://api.hardcover.app/v1/graphql");
}

export function hardcoverSettings(): HardcoverSettings | null {
  const file = hardcoverDeploymentFile();
  try {
    const token = hardcoverToken(file ? readFileSync(/*turbopackIgnore: true*/ file, "utf8") :
      readHardcoverSecret(hardcoverSecretFile(), sessionSecret()));
    return token ? { endpoint: hardcoverEndpoint(), token } : null;
  } catch {
    return null;
  }
}

const BOOK_SEARCH_CONTEXT = "firelight/book-search/connections/v1";

export function bookSearchSecretFile(): string {
  return path.join(dataDir(), "book-search.enc");
}

function deploymentBookSearch() {
  return {
    hydraUrl: process.env.FIRELIGHT_BOOK_SEARCH_HYDRA_URL?.trim(),
    hydraFile: process.env.FIRELIGHT_BOOK_SEARCH_HYDRA_KEY_FILE?.trim(),
    sabUrl: process.env.FIRELIGHT_BOOK_SEARCH_SAB_URL?.trim(),
    sabFile: process.env.FIRELIGHT_BOOK_SEARCH_SAB_NZB_KEY_FILE?.trim(),
  };
}

export function bookSearchDeploymentManaged(): boolean {
  return Object.values(deploymentBookSearch()).some(Boolean);
}

function serviceUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url;
  } catch {
    return null;
  }
}

function serviceKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return key.length <= 1024 && /^[\x21-\x7e]+$/.test(key) ? key : null;
}

export function parseBookSearchSettings(value: unknown): BookSearchSettings | null {
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  const hydra = serviceUrl(fields.hydraUrl);
  const sab = serviceUrl(fields.sabUrl);
  const hydraKey = serviceKey(fields.hydraKey);
  const sabKey = serviceKey(fields.sabKey);
  return hydra && sab && hydraKey && sabKey ? { hydra, sab, hydraKey, sabKey } : null;
}

export function saveBookSearchSettings(settings: BookSearchSettings): void {
  const { hydra, hydraKey, sab, sabKey } = settings;
  writeConnectionSecret(bookSearchSecretFile(), sessionSecret(), BOOK_SEARCH_CONTEXT, JSON.stringify({
    hydraUrl: hydra.href, hydraKey, sabUrl: sab.href, sabKey,
  }));
}

export function bookSearchSettings(): BookSearchSettings | null {
  const deployment = deploymentBookSearch();
  try {
    if (Object.values(deployment).some(Boolean)) {
      const { hydraUrl, hydraFile, sabUrl, sabFile } = deployment;
      if (!hydraFile || !sabFile) return null;
      const hydra = serviceUrl(hydraUrl);
      const sab = serviceUrl(sabUrl);
      const hydraKey = readFileSync(/*turbopackIgnore: true*/ hydraFile, "utf8").trim();
      const sabKey = readFileSync(/*turbopackIgnore: true*/ sabFile, "utf8").trim();
      return hydra && sab && hydraKey && sabKey ? { hydra, sab, hydraKey, sabKey } : null;
    }
    const saved = readConnectionSecret(bookSearchSecretFile(), sessionSecret(), BOOK_SEARCH_CONTEXT);
    return saved ? parseBookSearchSettings(JSON.parse(saved)) : null;
  } catch {
    // A missing or unreadable connection leaves the rest of the library available.
    return null;
  }
}

export function migrationsDir(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "db", "migrations");
}

/**
 * The enabled sources: FIRELIGHT_SOURCES (comma-separated, e.g.
 * "bookfiles"), else the older single FIRELIGHT_SOURCE, else the
 * sample library.
 */
export function sourceSettings(env: NodeJS.ProcessEnv = process.env): SourceSetting[] {
  const local = env.FIRELIGHT_AUTH_MODE?.trim().toLowerCase() === "local";
  const list = (env.FIRELIGHT_SOURCES ?? env.FIRELIGHT_SOURCE ?? (local ? "" : "fixture"))
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const kinds = [...new Set(list.length || local ? list : ["fixture"])];
  return kinds.map((kind): SourceSetting => {
    if (kind === "bookfiles") {
      return {
        kind,
        dir: env.FIRELIGHT_BOOKS_DIR?.trim() || "/books",
        writable: writableFolders(env.FIRELIGHT_BOOKS_WRITABLE),
        scanMinutes: positive(env.FIRELIGHT_BOOKS_SCAN_MINUTES, 5),
        settleSeconds: positive(env.FIRELIGHT_BOOKS_SETTLE_SECONDS, 120, 0),
        // 0: a book whose file is gone leaves the library at once.
        missingDays: positive(env.FIRELIGHT_BOOKS_MISSING_DAYS, 30, 0),
      };
    }
    if (kind !== "fixture") throw new Error(`Unknown source "${kind}" in FIRELIGHT_SOURCES.`);
    if (env.NODE_ENV === "production" && env.FIRELIGHT_ALLOW_FIXTURE !== "true") {
      throw new Error("The sample library is for development; select book files or use local uploads.");
    }
    return { kind };
  });
}

function positive(raw: string | undefined, fallback: number, min = 1): number {
  const value = Number(raw ?? fallback);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

/** Minimum time between automatic syncs with the source. */
export function syncIntervalMs(): number {
  const minutes = Number(process.env.FIRELIGHT_SYNC_MINUTES ?? 5);
  return Number.isFinite(minutes) && minutes >= 1 ? minutes * 60_000 : 5 * 60_000;
}

/** Minimum time between device-requested refreshes (FIRELIGHT_REFRESH_FLOOR_SECONDS, default 30). */
export function refreshFloorMs(): number {
  const seconds = Number(process.env.FIRELIGHT_REFRESH_FLOOR_SECONDS ?? 30);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 30_000;
}

let cachedSecret: string | null = null;

/**
 * The sign-in name of the reader who receives the reading data saved before
 * FireLight had readers (FIRELIGHT_OWNER_USER). Used once; see
 * designateLegacyOwner in src/lib/accounts/users.ts.
 */
export function ownerUser(): string | undefined {
  return process.env.FIRELIGHT_OWNER_USER?.trim() || undefined;
}

/** Where "Sign out" sends the browser after clearing this device (FIRELIGHT_SIGN_OUT_URL), e.g. the sign-in portal's logout page. */
export function signOutUrl(): string | null {
  const value = process.env.FIRELIGHT_SIGN_OUT_URL?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The session-signing secret, from FIRELIGHT_SESSION_SECRET_FILE (preferred) or FIRELIGHT_SESSION_SECRET. */
export function sessionSecret(): string {
  if (cachedSecret !== null) return cachedSecret;
  const file = process.env.FIRELIGHT_SESSION_SECRET_FILE?.trim();
  let secret = "";
  if (file) {
    try {
      secret = readFileSync(file, "utf8").trim();
    } catch {
      secret = "";
    }
  } else {
    secret = process.env.FIRELIGHT_SESSION_SECRET?.trim() ?? "";
  }
  // Too short to be a real secret: treat as missing so sign-in fails closed.
  cachedSecret = secret.length >= 32 ? secret : "";
  return cachedSecret;
}

/** The book importer's entry file: /app/importer in the image, src/lib in development and tests. */
export function importerScript(): string {
  const override = process.env.FIRELIGHT_IMPORTER_SCRIPT?.trim();
  if (override) return path.resolve(/*turbopackIgnore: true*/ override);
  const packaged = path.join(/*turbopackIgnore: true*/ process.cwd(), "importer", "books", "worker.ts");
  if (existsSync(packaged)) return packaged;
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "lib", "books", "worker.ts");
}
