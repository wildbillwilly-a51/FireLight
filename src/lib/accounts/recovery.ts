import path from "node:path";
import { localPassword, localUsername, passwordHash, resetLocalPassword } from "../auth/local.ts";
import { openDatabase } from "../db/database.ts";
import { findByIdentity } from "./users.ts";

async function main() {
  const username = localUsername(process.argv[2]);
  if (!username || process.argv.length !== 3 || process.stdin.isTTY) {
    throw new Error("Pass one administrator username and supply the new password on stdin.");
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1024) throw new Error("The password input is too long.");
    chunks.push(chunk);
  }
  const password = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  if (!localPassword(password)) throw new Error("Use a password between 12 and 256 characters.");

  const data = process.env.FIRELIGHT_DATA_DIR ?? "/data";
  const db = openDatabase(path.join(data, "firelight.sqlite3"), "/app/db/migrations");
  try {
    const user = findByIdentity(db, "local", username);
    if (!user || user.role !== "admin" || user.disabledAt) {
      throw new Error("An active local administrator with that username is required.");
    }
    if (!resetLocalPassword(db, user.id, await passwordHash(password))) {
      throw new Error("The administrator's password could not be changed.");
    }
    console.log("Administrator password reset. Existing sessions were signed out.");
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Password recovery failed.");
  process.exitCode = 1;
});
