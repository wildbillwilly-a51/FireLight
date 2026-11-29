import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

function ensureSecret(filename) {
  const temporary = filename + "." + randomBytes(12).toString("hex");
  writeFileSync(temporary, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  try {
    try {
      linkSync(temporary, filename);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } finally {
    unlinkSync(temporary);
  }

  const stat = lstatSync(filename);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || readFileSync(filename, "utf8").trim().length < 32) {
    throw new Error("The FireLight configuration volume contains an invalid secret file: " + filename);
  }
}

ensureSecret("/config/session-secret");
ensureSecret("/config/setup-code");
