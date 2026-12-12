import { createHash } from "node:crypto";
import { lstat, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import { AUDIOBOOK_DOWNLOAD_MAX_BYTES } from "../audiobook-downloads.ts";
import { BOOK_FORMATS, maxBytesFor } from "./contract.ts";

export const DOWNLOAD_CATEGORY = "firelight";
const JOB_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const JOB_FOLDER = new RegExp("^firelight-(" + JOB_ID + ")(?:\\.[1-9][0-9]*)?$");
export const DOWNLOAD_SETTLE_MS = 120_000;
const MAX_ITEMS = 2_000;
const MAX_BOOKS = 20;

export type IntakeBook = {
  id: string;
  name: string;
  file: string;
  size: number;
  mtimeMs: number;
};

function contains(dir: string, target: string): boolean {
  const rel = path.relative(dir, target);
  return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep));
}

export function intakeOverlaps(dir: string, protectedDirs: string[]): boolean {
  return protectedDirs.some(other => contains(other, dir) || contains(dir, other));
}

export function downloadJobId(name: string): string | null {
  return JOB_FOLDER.exec(name)?.[1] ?? null;
}

function ignored(name: string): boolean {
  return name.startsWith(".") || /^_(?:UNPACK|FAILED)_/i.test(name);
}

export async function* intakeFolders(root: string, includeFailed = false): AsyncIterable<string> {
  const directory = await opendir(root);
  for await (const entry of directory) {
    if (entry.isDirectory() && (!ignored(entry.name) || (includeFailed && entry.name.startsWith("_FAILED_firelight-audio-")))) yield entry.name;
  }
}

export function readyIntakeBooks(root: string, folder: string, now = Date.now()): Promise<IntakeBook[] | null> {
  return readyIntakeFiles(root, folder, now, ext => Object.hasOwn(BOOK_FORMATS, ext) ? maxBytesFor(BOOK_FORMATS[ext]) : 0);
}

export function readyIntakeAudiobooks(root: string, folder: string, now = Date.now()): Promise<IntakeBook[] | null> {
  return readyIntakeFiles(root, folder, now, ext => ext === ".m4b" ? AUDIOBOOK_DOWNLOAD_MAX_BYTES : 0, true);
}

async function readyIntakeFiles(
  root: string, folder: string, now: number, limitFor: (ext: string) => number, rejectInvalidSize = false,
): Promise<IntakeBook[] | null> {
  // "null" means the file tree is still settling or could not be certified.
  if (folder !== path.basename(folder) || ignored(folder) || !folder || folder.includes("\\")) return null;
  const directory = path.join(root, folder);
  const books: IntakeBook[] = [];
  let visited = 0;
  let invalidSize = false;
  const ready = async (dir: string, depth: number): Promise<boolean> => {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || await realpath(dir) !== dir || now - stat.mtimeMs < DOWNLOAD_SETTLE_MS || depth > 5) return false;
    for await (const entry of await opendir(dir)) {
      if (++visited > MAX_ITEMS) return false;
      if (ignored(entry.name) || entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!await ready(file, depth + 1)) return false;
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      const maxSize = limitFor(ext);
      if (!entry.isFile() || maxSize === 0) continue;
      const current = await lstat(file, { bigint: true });
      const size = Number(current.size);
      const mtimeMs = Number(current.mtimeMs);
      if (!current.isFile() || await realpath(file) !== file || now - mtimeMs < DOWNLOAD_SETTLE_MS) return false;
      if (size < 1 || size > maxSize) {
        invalidSize ||= rejectInvalidSize;
        continue;
      }
      if (books.length >= MAX_BOOKS) return false;
      const id = createHash("sha256").update(JSON.stringify([path.relative(root, file), size, mtimeMs])).digest("hex");
      books.push({ id, name: entry.name, file, size, mtimeMs });
    }
    return true;
  };
  if (!await ready(directory, 0)) return null;
  return invalidSize ? [] : books.sort((a, b) => a.name.localeCompare(b.name));
}
