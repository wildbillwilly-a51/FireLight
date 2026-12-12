import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const DATABASE = "firelight.sqlite3";
const ORIGINALS = "managed-books";
const MANIFEST = "firelight-backup.json";
const DIGEST = /^[a-f0-9]{64}$/;
const UPLOAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const UPLOAD_SOURCE = /^uploads_(?:shared|family|u_[a-f0-9]{20})$/;
const DELIVERY_SOURCE = /^uploads_request_([a-f0-9-]+)_e_[a-f0-9]{20}$/;
const LINKED_SOURCE = /^[a-z0-9_-]{1,64}$/;
const LINKED_FORMAT = /^(epub|txt|mobi|azw3|rtf|pdf)$/;

function within(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function requireSeparate(first, second) {
  if (within(first, second) || within(second, first)) {
    throw new Error("Use separate data and backup folders.");
  }
}

async function regularFile(root, relative) {
  const file = path.join(root, relative);
  const stat = await fs.lstat(file).catch(error => {
    if (error.code === "ENOENT") throw new Error("Missing file: " + relative);
    throw error;
  });
  if (!stat.isFile() || await fs.realpath(file) !== file) {
    throw new Error("Expected a regular file without links: " + relative);
  }
  return { file, stat };
}

async function fileHash(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function syncFile(file) {
  const handle = await fs.open(file, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(dir) {
  if (process.platform === "win32") return;
  const handle = await fs.open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

function snapshotDatabase(input, output) {
  const db = new DatabaseSync(input, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("VACUUM INTO ?").run(output);
  } finally {
    db.close();
  }
}

function readCatalog(file, prepareBackup = false) {
  const db = new DatabaseSync(file, { readOnly: !prepareBackup });
  try {
    if (!hasTable(db, "schema_migrations") || !hasTable(db, "sources") || !hasTable(db, "books")) {
      throw new Error("This file is missing FireLight's database tables.");
    }
    if (prepareBackup) {
      db.exec("PRAGMA journal_mode = DELETE");
      // Transfers cannot resume against the backup's files. Old sign-ins must not return on restore.
      if (hasTable(db, "managed_uploads")) db.exec("DELETE FROM managed_uploads");
      if (hasTable(db, "local_sessions")) db.exec("DELETE FROM local_sessions");
    }
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("The FireLight database failed its integrity check.");
    }
    const migrations = db.prepare("SELECT name FROM schema_migrations ORDER BY name").all().map(row => row.name);
    const files = hasTable(db, "book_files") ? db.prepare(
      "SELECT f.source_id, f.path, f.size, f.sha256 FROM book_files f JOIN sources s ON s.id = f.source_id " +
      "WHERE s.kind = 'upload' ORDER BY f.source_id, f.path",
    ).all().map(row => ({ ...row, relative: uploadOriginalPath(row) })) : [];
    if (hasTable(db, "managed_linked_originals")) {
      if (db.prepare(`
        SELECT 1 FROM book_files f JOIN sources s ON s.id = f.source_id
        LEFT JOIN managed_linked_originals o ON o.edition_id = f.edition_id
        WHERE s.linked_migrated_at IS NOT NULL AND f.missing_since IS NULL
          AND f.state IN ('imported', 'duplicate') AND o.edition_id IS NULL LIMIT 1
      `).get()) throw new Error("A migrated source has a linked edition missing from managed storage.");
      files.push(...db.prepare(`
        SELECT e.source_id, e.sha256, e.format, o.size FROM managed_linked_originals o
        JOIN editions e ON e.id = o.edition_id ORDER BY e.source_id, e.sha256
      `).all().map(row => ({ ...row, relative: linkedOriginalPath(row) })));
    }
    if (hasTable(db, "managed_audiobooks")) {
      files.push(...db.prepare("SELECT DISTINCT sha256, size FROM managed_audiobooks ORDER BY sha256").all().map(row => {
        if (!DIGEST.test(row.sha256) || !Number.isSafeInteger(row.size) || row.size < 1) {
          throw new Error("The database contains an invalid audiobook original.");
        }
        return { ...row, relative: path.join(ORIGINALS, "audiobooks", row.sha256 + ".m4b") };
      }));
      // Queue receipts can still complete after a restore on the same downloader.
      // An in-flight file copy is disposable and should be retried straight away.
      if (prepareBackup) db.exec("UPDATE audiobook_downloads SET state = 'unknown', retry_after = NULL WHERE state = 'importing'");
    }
    return { migrations, files };
  } finally {
    db.close();
  }
}

function uploadOriginalPath(row) {
  const parts = row.path.split("/");
  const delivery = DELIVERY_SOURCE.exec(row.source_id);
  const source = UPLOAD_SOURCE.test(row.source_id) || (delivery && UPLOAD_ID.test(delivery[1]));
  if (!source || parts.length !== 3 || parts[0] !== "files" ||
      !UPLOAD_ID.test(parts[1]) || !parts[2] || parts[2] === "." || parts[2] === ".." ||
      /[\\<>:"|?*\p{Cc}]/u.test(parts[2])) {
    throw new Error("The database contains an invalid managed book path.");
  }
  if (!Number.isSafeInteger(row.size) || row.size < 1 || !DIGEST.test(row.sha256)) {
    throw new Error("The database is missing a managed book's size or checksum.");
  }
  return path.join(ORIGINALS, row.source_id, ...parts);
}

function linkedOriginalPath(row) {
  if (!LINKED_SOURCE.test(row.source_id) || !LINKED_FORMAT.test(row.format) || !DIGEST.test(row.sha256) ||
      !Number.isSafeInteger(row.size) || row.size < 1) {
    throw new Error("The database contains an invalid linked book original.");
  }
  return path.join(ORIGINALS, "linked", row.source_id, `${row.sha256}.${row.format}`);
}

async function copyPrivate(input, output) {
  await fs.copyFile(input, output, constants.COPYFILE_EXCL);
  await fs.chmod(output, 0o600);
}

async function copyOriginals(inputDir, outputDir, files) {
  const directories = new Set([path.join(outputDir, ORIGINALS)]);
  await fs.mkdir(path.join(outputDir, ORIGINALS), { mode: 0o700 });
  for (const row of files) {
    const { relative } = row;
    const { file, stat } = await regularFile(inputDir, relative);
    if (stat.size !== row.size) throw new Error("Book file size mismatch: " + relative);

    const copy = path.join(outputDir, relative);
    await fs.mkdir(path.dirname(copy), { recursive: true, mode: 0o700 });
    await copyPrivate(file, copy);
    if (await fileHash(copy) !== row.sha256) throw new Error("Book file checksum mismatch: " + relative);
    await syncFile(copy);
    for (let dir = path.dirname(copy); dir !== outputDir; dir = path.dirname(dir)) directories.add(dir);
  }
  for (const dir of directories) await syncDirectory(dir);
}

async function backup(dataDir, backupDir) {
  const source = await fs.realpath(dataDir);
  const requested = path.resolve(backupDir);
  const parent = await fs.realpath(path.dirname(requested));
  const target = path.join(parent, path.basename(requested));
  requireSeparate(source, target);
  if (await fs.lstat(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
  })) throw new Error("Choose a backup folder that does not exist yet.");

  const { file } = await regularFile(source, DATABASE);
  const staging = await fs.mkdtemp(path.join(parent, ".firelight-backup-"));
  try {
    const database = path.join(staging, DATABASE);
    await fs.writeFile(database, "", { flag: "wx", mode: 0o600 });
    snapshotDatabase(file, database);
    const { files, migrations } = readCatalog(database, true);
    await copyOriginals(source, staging, files);
    await syncFile(database);

    const manifest = path.join(staging, MANIFEST);
    await fs.writeFile(manifest, JSON.stringify({
      format: "firelight-backup", version: 1, databaseSha256: await fileHash(database), migrations,
    }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await syncFile(manifest);
    await syncDirectory(staging);
    await fs.rename(staging, target);
    await syncDirectory(parent);
    return files.length;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

async function restore(backupDir, dataDir) {
  const source = await fs.realpath(backupDir);
  const target = await fs.realpath(dataDir);
  requireSeparate(source, target);
  if ((await fs.readdir(target)).length) throw new Error("Restore requires an empty FireLight data folder.");

  const { file: manifestFile } = await regularFile(source, MANIFEST);
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  if (manifest?.format !== "firelight-backup" || manifest.version !== 1 ||
      typeof manifest.databaseSha256 !== "string" || !DIGEST.test(manifest.databaseSha256)) {
    throw new Error("This is not a supported FireLight backup.");
  }
  const { file } = await regularFile(source, DATABASE);
  const staging = await fs.mkdtemp(path.join(target, ".firelight-restore-"));
  try {
    const database = path.join(staging, DATABASE);
    await copyPrivate(file, database);
    if (await fileHash(database) !== manifest.databaseSha256) throw new Error("Database checksum mismatch.");
    const { files, migrations } = readCatalog(database);
    if (JSON.stringify(migrations) !== JSON.stringify(manifest.migrations)) {
      throw new Error("Database migrations differ from the backup manifest.");
    }
    const available = new Set(await fs.readdir(new URL("../db/migrations/", import.meta.url)));
    if (migrations.some(name => !available.has(name))) {
      throw new Error("This backup needs the same or a newer release of FireLight.");
    }
    await copyOriginals(source, staging, files);
    await syncFile(database);
    await syncDirectory(staging);
    if ((await fs.readdir(target)).some(entry => entry !== path.basename(staging))) {
      throw new Error("The restore target is no longer empty.");
    }

    const originals = path.join(target, ORIGINALS);
    await fs.rename(path.join(staging, ORIGINALS), originals);
    try {
      // Publish the database only after the original files are ready.
      await fs.rename(database, path.join(target, DATABASE));
    } catch (error) {
      await fs.rename(originals, path.join(staging, ORIGINALS));
      throw error;
    }
    await syncDirectory(target);
    return files.length;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

function linkedPlan(db, source, report) {
  const rows = db.prepare(`
    SELECT e.id AS edition_id, e.source_id, e.sha256, e.format, b.id AS book_id, b.title,
           b.edition_id = e.id AS current, b.file_missing_since, f.path, f.size, f.sha256 AS file_sha256
    FROM editions e JOIN books b ON b.id = e.book_id
    LEFT JOIN book_files f ON f.edition_id = e.id AND f.source_id = e.source_id
      AND f.missing_since IS NULL AND f.state IN ('imported', 'duplicate')
    WHERE e.source_id = ? ORDER BY e.id, f.path
  `).all(source);
  const editions = Map.groupBy(rows, row => row.edition_id);
  const plan = [];
  for (const candidates of editions.values()) {
    const edition = candidates[0];
    if (!edition.path) {
      if (edition.current && !edition.file_missing_since) {
        throw new Error(`No current linked original for ${edition.title}. Check the old folder and refresh FireLight.`);
      }
      report.catalogOnly += 1;
      continue;
    }
    plan.push({ edition, candidates });
  }
  return plan;
}

async function linkedInput(root, candidate) {
  // book_files paths are relative to the scan root, including nested mounts.
  const parts = candidate.path.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[\\\p{Cc}]/u.test(part)) ||
      path.isAbsolute(candidate.path) || !within(root, path.join(root, ...parts))) {
    throw new Error("Unsafe linked book path: " + candidate.path);
  }
  const { file, stat } = await regularFile(root, path.join(...parts));
  if (stat.size !== candidate.size || await fileHash(file) !== candidate.sha256) {
    throw new Error("Linked book original does not match its catalogue: " + candidate.path);
  }
  return file;
}

async function managedLinkedFolder(data, source) {
  let dir = data;
  for (const part of [ORIGINALS, "linked", source]) {
    const parent = dir;
    dir = path.join(parent, part);
    await fs.mkdir(dir, { mode: 0o700 }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await fs.lstat(dir)).isDirectory() || await fs.realpath(dir) !== dir) {
      throw new Error("Expected a managed book folder without links: " + dir);
    }
    await syncDirectory(parent);
  }
  return dir;
}

async function saveLinkedOriginal(data, relative, source, size, digest, staging) {
  const target = path.join(data, relative);
  if (!(await fs.lstat(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
  }))) {
    const stage = path.join(staging, path.basename(target));
    await copyPrivate(source, stage);
    if ((await fs.stat(stage)).size !== size || await fileHash(stage) !== digest) {
      throw new Error("The linked book changed while copying: " + source);
    }
    await syncFile(stage);
    await fs.link(stage, target);
    return;
  }
  // A stopped attempt can leave originals behind before SQLite commits.
  const { file, stat } = await regularFile(data, relative);
  if (stat.size !== size || await fileHash(file) !== digest) {
    throw new Error("Existing managed copy has a different checksum or size: " + relative);
  }
  await syncFile(file);
}

async function adoptLinked(dataDir, linkedDir, source, { apply, leaveTrash }) {
  if (!LINKED_SOURCE.test(source)) throw new Error("Invalid linked source ID.");
  const data = await fs.realpath(dataDir);
  const { file } = await regularFile(data, DATABASE);
  const db = new DatabaseSync(file, { readOnly: !apply });
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
    if (!hasTable(db, "managed_linked_originals")) {
      throw new Error("Upgrade the FireLight database to this release before adopting linked books.");
    }
    db.exec(apply ? "BEGIN IMMEDIATE" : "BEGIN");
    const row = db.prepare("SELECT kind, linked_migrated_at, state_json FROM sources WHERE id = ?").get(source);
    if (row?.kind !== "bookfiles") throw new Error("Choose an existing linked book source.");
    if (row.linked_migrated_at) return { source, alreadyManaged: true };

    const linked = await fs.realpath(linkedDir);
    requireSeparate(data, linked);
    if (JSON.parse(row.state_json).held?.paths?.length) {
      throw new Error("Resolve the held folder scan before adopting linked books.");
    }
    const counts = db.prepare(`
      SELECT state, count(*) AS total FROM book_files
      WHERE source_id = ? AND missing_since IS NULL GROUP BY state
    `).all(source);
    const count = state => counts.find(row => row.state === state)?.total ?? 0;
    if (count("seen")) throw new Error("Finish importing pending files in FireLight before adopting linked books.");
    const openDeletions = db.prepare(`
      SELECT count(*) AS total FROM deleted_books WHERE source_id = ? AND restored_at IS NULL AND purged_at IS NULL
    `).get(source).total;
    if (openDeletions && !leaveTrash) {
      throw new Error(`${openDeletions} old deletions can still be restored. Resolve them or pass --leave-trash to leave them in the old folder.`);
    }
    const report = { source, applied: apply, books: 0, originals: 0, paths: count("imported") + count("duplicate"), bytes: 0, catalogOnly: 0,
      unsupported: count("unsupported"), failed: count("failed"), oldDeletions: openDeletions };
    const plan = linkedPlan(db, source, report);
    const selected = [];
    for (const { edition, candidates } of plan) {
      const relative = linkedOriginalPath(edition);
      for (const candidate of candidates) {
        if (candidate.file_sha256 !== edition.sha256 || candidate.size !== edition.size) {
          throw new Error("The catalogue disagrees with its linked book: " + candidate.path);
        }
        const input = await linkedInput(linked, candidate);
        if (candidate === edition) selected.push({ edition, relative, input });
      }
      report.bytes += edition.size;
    }
    report.originals = selected.length;
    report.books = new Set(selected.map(({ edition }) => edition.book_id)).size;
    if (!report.originals) throw new Error("There are no available originals to move for this source.");
    if (!apply) return report;

    const folder = await managedLinkedFolder(data, source);
    const staging = await fs.mkdtemp(path.join(folder, ".linked-copy-"));
    try {
      const insert = db.prepare("INSERT INTO managed_linked_originals (edition_id, size) VALUES (?, ?)");
      for (const { edition, relative, input } of selected) {
        await saveLinkedOriginal(data, relative, input, edition.size, edition.sha256, staging);
        insert.run(edition.edition_id, edition.size);
      }
      await syncDirectory(folder);
      db.prepare("UPDATE sources SET linked_migrated_at = ? WHERE id = ?").run(new Date().toISOString(), source);
      db.exec("COMMIT");
      return report;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

async function main([command, from, to, ...other]) {
  if (command === "adopt-linked" && from && to && other[0] &&
      other.slice(1).every(flag => flag === "--apply" || flag === "--leave-trash")) {
    const [source, ...flags] = other;
    const report = await adoptLinked(from, to, source, { apply: flags.includes("--apply"), leaveTrash: flags.includes("--leave-trash") });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if ((command !== "backup" && command !== "restore") || !from || !to || other.length) {
    throw new Error("Usage: firelight-backup.mjs backup <data-folder> <new-backup-folder>\n" +
      "       firelight-backup.mjs restore <backup-folder> <empty-data-folder>\n" +
      "       firelight-backup.mjs adopt-linked <data-folder> <old-books-folder> <source-id> [--apply] [--leave-trash]");
  }
  const count = await (command === "backup" ? backup : restore)(from, to);
  console.log((command === "backup" ? "Backup saved" : "Restore complete") +
    " to " + path.resolve(to) + " (database and " + count + " book originals).");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
