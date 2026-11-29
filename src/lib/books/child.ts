// Runs the importer in a child Node process, one file at a time, with a time
// limit, a JavaScript heap limit and an output cap. A hostile file can make
// the child fail; it cannot hang or crash the server.

import { spawn } from "node:child_process";
import { MAX_COVER_THUMBNAIL_BYTES } from "./contract.ts";
import type { ImportRequest, ImportResult } from "./import-file.ts";

export type Importer = (request: ImportRequest) => Promise<ImportResult>;

export type ChildLimits = { timeoutMs: number; heapMb: number; maxOutputBytes: number };

export const CHILD_LIMITS: ChildLimits = {
  timeoutMs: 60_000,
  heapMb: 160,
  // Leave room for the optional base64 thumbnail alongside the existing text budget.
  maxOutputBytes: 16 * 1024 * 1024 + 4 * Math.ceil(MAX_COVER_THUMBNAIL_BYTES / 3) + 16,
};

export function childImporter(script: string, limits: ChildLimits = CHILD_LIMITS): Importer {
  let queue: Promise<unknown> = Promise.resolve();
  return (request) => {
    // One at a time: imports wait for the one before.
    const next = queue.then(() => runChild(script, request, limits));
    queue = next.catch(() => undefined);
    return next;
  };
}

function runChild(script: string, request: ImportRequest, limits: ChildLimits): Promise<ImportResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${limits.heapMb}`, script, JSON.stringify(request)], {
      stdio: ["ignore", "pipe", "ignore"],
      // No secrets or server settings reach the child.
      env: { NODE_ENV: process.env.NODE_ENV ?? "production" },
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (result: ImportResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, code: "timeout", message: "The book took too long to read.", transient: true }),
      limits.timeoutMs,
    );
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > limits.maxOutputBytes) {
        finish({ ok: false, code: "too_large", message: "The book's text is too large.", transient: false });
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", () => finish({ ok: false, code: "crashed", message: "The importer could not start.", transient: true }));
    child.on("close", () => {
      if (settled) return;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ImportResult;
        if (parsed && typeof parsed === "object" && typeof parsed.ok === "boolean") {
          finish(parsed);
          return;
        }
      } catch {
        // Falls through: no usable answer.
      }
      finish({ ok: false, code: "crashed", message: "The importer stopped without an answer.", transient: true });
    });
  });
}
