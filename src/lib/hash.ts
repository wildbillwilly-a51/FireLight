import { createHash } from "node:crypto";

/** SHA-256 hex of a string's UTF-8 bytes (how Sample Library hashes prose). */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A short stable id derived from parts, e.g. stableId("b", source, series, run). */
export function stableId(prefix: string, ...parts: string[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000"), "utf8").digest("hex");
  return `${prefix}_${digest.slice(0, 20)}`;
}
