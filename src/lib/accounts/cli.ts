// FireLight's admin command, until the admin pages exist (phase B of
// docs/multi-user-plan.md). Inside the container:
//
//   node /app/admin/accounts/cli.ts users
//   node /app/admin/accounts/cli.ts sources
//   node /app/admin/accounts/cli.ts grant <user> <source>
//   node /app/admin/accounts/cli.ts revoke <user> <source>
//   node /app/admin/accounts/cli.ts role <user> admin|reader
//   node /app/admin/accounts/cli.ts disable <user>     (refused from the next request on)
//   node /app/admin/accounts/cli.ts enable <user>
//
// <user> is the sign-in name the proxy sends (e.g. the the sign-in proxy user name).
// Naming someone who has not signed in yet creates their reader, so access
// can be granted before their first visit. Prints no reading data.

import { existsSync } from "node:fs";
import path from "node:path";
import { openDatabase, type Database } from "../db/database.ts";
import {
  ensureProxyUser,
  findByIdentity,
  grantSource,
  listUsers,
  revokeSource,
  setDisabled,
  setRole,
  type User,
} from "./users.ts";

function migrationsDir(): string {
  const candidates = [process.env.FIRELIGHT_MIGRATIONS_DIR, "/app/db/migrations", path.join(process.cwd(), "db", "migrations")];
  const found = candidates.find((dir) => dir && existsSync(dir));
  if (!found) throw new Error("The database migrations folder was not found; set FIRELIGHT_MIGRATIONS_DIR.");
  return found;
}

function databaseFile(): string {
  return path.join(path.resolve(process.env.FIRELIGHT_DATA_DIR ?? path.join(process.cwd(), "data")), "firelight.sqlite3");
}

/** An existing reader for a sign-in name; with `create`, one is made if needed. */
function userFor(db: Database, name: string | undefined, create: boolean): User {
  if (!name) throw new Error("Name the user (their sign-in name).");
  const found = findByIdentity(db, "proxy", name.trim().toLowerCase());
  if (found) return found;
  if (!create) throw new Error(`No reader signs in as "${name}".`);
  return ensureProxyUser(db, name);
}

export function run(db: Database, args: string[], print: (line: string) => void): void {
  const [command, name, value] = args;
  switch (command) {
    case "users": {
      const users = listUsers(db);
      if (!users.length) print("No readers yet.");
      for (const user of users) {
        const flags = [user.role, user.disabledAt ? "turned off" : null, user.legacyOwner ? "owns the earlier reading data" : null].filter(Boolean);
        print(`${user.username}  (${flags.join(", ")})  sources: ${user.role === "admin" ? "all" : user.sources.join(", ") || "none"}  sign-in: ${user.identities.join(", ")}  last seen: ${user.lastSeenAt ?? "never"}`);
      }
      return;
    }
    case "sources": {
      const rows = db.prepare("SELECT id, kind, label FROM sources WHERE owner_user_id IS NULL ORDER BY id").all() as
        Array<{ id: string; kind: string; label: string }>;
      if (!rows.length) print("No sources yet (they appear after FireLight's first start).");
      for (const row of rows) print(`${row.id}  (${row.label})`);
      return;
    }
    case "grant": {
      if (!value) throw new Error("Name the source too (see the sources command).");
      const user = userFor(db, name, true);
      print(grantSource(db, user.id, value) ? `${user.username} can now see ${value}.` : `${user.username} could already see ${value}.`);
      return;
    }
    case "revoke": {
      if (!value) throw new Error("Name the source too (see the sources command).");
      const user = userFor(db, name, false);
      print(revokeSource(db, user.id, value) ? `${user.username} can no longer see ${value}.` : `${user.username} could not see ${value}.`);
      return;
    }
    case "role": {
      if (value !== "admin" && value !== "reader") throw new Error("The role is admin or reader.");
      const user = userFor(db, name, true);
      setRole(db, user.id, value);
      print(`${user.username} is now ${value === "admin" ? "an admin" : "a reader"}.`);
      return;
    }
    case "disable":
    case "enable": {
      const user = userFor(db, name, false);
      setDisabled(db, user.id, command === "disable");
      print(command === "disable" ? `${user.username} is turned off.` : `${user.username} is turned on again.`);
      return;
    }
    default:
      throw new Error("Commands: users, sources, grant, revoke, role, disable, enable.");
  }
}

if (import.meta.main) {
  const db = openDatabase(databaseFile(), migrationsDir());
  try {
    run(db, process.argv.slice(2), (line) => console.log(line));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
