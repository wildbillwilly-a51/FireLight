// Shared by the smoke and end-to-end scripts: lays out the Next.js standalone
// build like the Docker image's runner stage and starts it.

import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type Started = { server: ChildProcess; work: string; stageFile: string; booksDir: string };

/** Lays out the standalone build like the image (public, static, db and the book importer). */
export function layoutStandalone(): string {
  const root = process.cwd();
  const standalone = path.join(root, ".next", "standalone");
  cpSync(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });
  cpSync(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
  cpSync(path.join(root, "db"), path.join(standalone, "db"), { recursive: true });
  cpSync(path.join(root, "src", "lib", "books"), path.join(standalone, "importer", "books"), { recursive: true });
  cpSync(path.join(root, "src", "lib", "text"), path.join(standalone, "importer", "text"), { recursive: true });
  for (const dependency of ["pdfjs-dist", "sharp", "@img", "detect-libc", "semver"]) {
    cpSync(path.join(root, "node_modules", dependency), path.join(standalone, "importer", "node_modules", dependency), { recursive: true });
  }
  return standalone;
}

export function startStandalone(port: number, extraEnv: Record<string, string> = {}): Started {
  const standalone = layoutStandalone();

  const work = mkdtempSync(path.join(tmpdir(), "firelight-run-"));
  const booksDir = path.join(work, "books");
  mkdirSync(booksDir);
  const secretFile = path.join(work, "session-secret");
  writeFileSync(secretFile, `test-${"x".repeat(40)}`);
  const stageFile = path.join(work, "fixture-stage");
  writeFileSync(stageFile, "1");

  const server = spawn(process.execPath, ["server.js"], {
    cwd: standalone,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      FIRELIGHT_DATA_DIR: path.join(work, "data"),
      FIRELIGHT_SOURCE: "fixture",
      FIRELIGHT_ALLOW_FIXTURE: "true",
      FIRELIGHT_FIXTURE_STAGE_FILE: stageFile,
      FIRELIGHT_AUTH_MODE: "proxy",
      FIRELIGHT_ALLOWED_USERS: "test-owner,reader-two",
      FIRELIGHT_OWNER_USER: "test-owner",
      FIRELIGHT_SESSION_SECRET_FILE: secretFile,
      FIRELIGHT_BOOKS_DIR: booksDir,
      ...extraEnv,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  return { server, work, stageFile, booksDir };
}

export async function waitForHealth(base: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error(`Server at ${base} did not become healthy.`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
