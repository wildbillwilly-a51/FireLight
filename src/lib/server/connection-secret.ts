import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

// Keep the on-disk envelope independent of the session-signing protocol.
const CONTEXT = "firelight/hardcover/catalog-token/v1";

function key(secret: string, context: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "", context, 32));
}

export function readConnectionSecret(file: string, secret: string, context: string): string | null {
  if (!secret) return null;
  try {
    const [version, iv, tag, payload] = readFileSync(/*turbopackIgnore: true*/ file, "utf8").split(".");
    if (version !== "1" || !iv || !tag || !payload) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret, context), Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(payload, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function writeConnectionSecret(file: string, secret: string, context: string, text: string): void {
  if (!secret) throw new Error("Missing encryption key");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, context), iv);
  const payload = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const envelope = ["1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), payload.toString("base64url")].join(".");
  const temp = `${file}.${randomBytes(12).toString("hex")}.tmp`;
  const fd = openSync(/*turbopackIgnore: true*/ temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, envelope, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function readHardcoverSecret(file: string, secret: string): string | null {
  return readConnectionSecret(file, secret, CONTEXT);
}

export function writeHardcoverSecret(file: string, secret: string, token: string): void {
  writeConnectionSecret(file, secret, CONTEXT, token);
}
