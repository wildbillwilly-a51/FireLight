// Prepare one private recording in the read-only catalog served by FireLight.
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { constants, copyFileSync, lstatSync, linkSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { AUDIOBOOK_ID } from "../src/lib/audiobook.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: "string" }, owner: { type: "string" }, title: { type: "string" },
    author: { type: "string" }, narrator: { type: "string" }, "ebook-id": { type: "string" },
    "hardcover-id": { type: "string" }, "legacy-manifest": { type: "string" }, ffprobe: { type: "string", default: "ffprobe" },
  },
});
const [input, directory] = positionals;
const { id, owner, ffprobe } = values;
if (positionals.length !== 2 || !input || !directory || !id || !AUDIOBOOK_ID.test(id) || !owner?.trim() || owner.length > 160) {
  throw new Error("Usage: node scripts/add-audiobook.mjs book.m4b catalog-dir --id ab_example --owner <FireLight username>");
}
if (extname(input).toLowerCase() !== ".m4b" || !statSync(input).isFile()) {
  throw new Error("Choose a single AAC audiobook file with the .m4b extension.");
}
const legacy = values["legacy-manifest"] ?? process.env.FIRELIGHT_AUDIOBOOK_MANIFEST;
if (legacy && JSON.parse(readFileSync(legacy, "utf8")).id === id) {
  throw new Error("That ID belongs to the original FireLight pilot. Keep the pilot outside this catalog.");
}
const root = realpathSync(directory);
const media = id + ".m4b";
const record = join(root, id + ".json");
const target = join(root, media);
if (lstatSync(record, { throwIfNoEntry: false }) || lstatSync(target, { throwIfNoEntry: false })) {
  throw new Error("That audiobook ID is already in this catalog. Use a new ID for a different recording.");
}
const ebook = values["ebook-id"] ?? null;
const hardcover = values["hardcover-id"] ?? null;
if (ebook && !/^b_[0-9a-f]{20}$/.test(ebook)) throw new Error("Enter a FireLight ebook ID beginning with b_.");
if (hardcover && (!/^[1-9][0-9]{0,9}$/.test(hardcover) || Number(hardcover) > 2147483647)) {
  throw new Error("Enter the numeric Hardcover work ID.");
}
const probe = JSON.parse(execFileSync(ffprobe, [
  "-v", "error", "-show_chapters", "-show_format", "-show_streams", "-of", "json", resolve(input),
], { encoding: "utf8", timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }));
const duration = Number(probe.format?.duration);
const audio = (probe.streams ?? []).filter((track) => track.codec_type === "audio");
if (!Number.isFinite(duration) || duration <= 0 || !probe.format?.format_name?.split(",").includes("mp4") ||
    audio.length !== 1 || audio[0].codec_name !== "aac" || audio[0].codec_tag_string !== "mp4a") {
  throw new Error("The recording must be an unencrypted M4B with one AAC audio track.");
}
const tags = Object.fromEntries(Object.entries(probe.format.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
function label(value, limit) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}
const chapters = (probe.chapters ?? []).map((chapter, index) => ({
  start: index === 0 ? 0 : Number(chapter.start_time),
  title: label(chapter.tags?.title, 180) || "Chapter " + (index + 1),
}));
if (!chapters.length) chapters.push({ start: 0, title: "Start" });
if (chapters.length > 250 || chapters.some((chapter, index) => !Number.isFinite(chapter.start) ||
    chapter.start >= duration || (index && chapter.start <= chapters[index - 1].start))) {
  throw new Error("The embedded chapter markers are invalid or exceed 250 chapters.");
}
const descriptor = {
  id, owner: owner.trim(), file: media,
  title: label(values.title ?? tags.title, 180) || basename(input, extname(input)).slice(0, 180),
  author: label(values.author ?? tags.artist, 160) || null,
  narrator: label(values.narrator ?? tags.narrator, 120) || null,
  bookId: ebook, hardcoverId: hardcover ? Number(hardcover) : null,
  duration, chapters,
};
// Publish the descriptor last. A reader can never see a partially copied recording.
const temporary = join(root, "." + id + "-" + randomUUID() + ".tmp");
let copied = false;
try {
  writeFileSync(temporary, JSON.stringify(descriptor, null, 2) + "\n", { flag: "wx", mode: 0o644 });
  copyFileSync(input, target, constants.COPYFILE_EXCL);
  copied = true;
  linkSync(temporary, record);
} catch (error) {
  if (copied) rmSync(target);
  throw error;
} finally {
  rmSync(temporary, { force: true });
}
process.stdout.write("Added " + descriptor.title + " (" + id + ") to the FireLight audiobook catalog.\n");
