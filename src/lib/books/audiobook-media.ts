import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Audiobook } from "../audiobook.ts";

const execute = promisify(execFile);

export class InvalidAudiobook extends Error {}

type Probe = {
  format?: { duration?: string; tags?: Record<string, unknown> };
  streams?: { codec_type?: string; codec_name?: string; codec_tag_string?: string; disposition?: { attached_pic?: number } }[];
  chapters?: { start_time?: string; tags?: { title?: string } }[];
};

function text(value: unknown, limit: number): string | null {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, limit) || null : null;
}

export function parseAudiobookProbe(probe: Probe) {
  const streams = probe.streams ?? [];
  const audio = streams.filter(stream => stream.codec_type === "audio");
  const duration = Number(probe.format?.duration);
  if (audio.length !== 1 || audio[0].codec_name !== "aac" || audio[0].codec_tag_string !== "mp4a" ||
      streams.some(stream => stream.codec_type === "video" && stream.disposition?.attached_pic !== 1) ||
      !Number.isFinite(duration) || duration <= 0) {
    throw new InvalidAudiobook("This release must contain one unencrypted AAC recording in an M4B file.");
  }
  const chapters: Audiobook["chapters"] = [];
  for (const chapter of probe.chapters ?? []) {
    const start = chapters.length ? Number(chapter.start_time) : 0;
    if (!Number.isFinite(start) || start >= duration || (chapters.length && start <= chapters.at(-1)!.start) || chapters.length >= 250) {
      throw new InvalidAudiobook("The audiobook has invalid chapter markers or more than 250 chapters.");
    }
    chapters.push({ start, title: text(chapter.tags?.title, 180) ?? "Chapter " + (chapters.length + 1) });
  }
  if (!chapters.length) chapters.push({ start: 0, title: "Start" });
  const tags = Object.fromEntries(Object.entries(probe.format?.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  return { duration, chapters, title: text(tags.title, 180), author: text(tags.artist, 160), narrator: text(tags.narrator, 120) };
}

/** Inspect only the staged file. MP4 external media references and network protocols are disabled. */
export async function probeAudiobook(file: string) {
  let response: { stdout: string };
  try {
    response = await execute("ffprobe", [
      "-v", "error", "-max_alloc", "67108864", "-f", "mov", "-protocol_whitelist", "file",
      "-enable_drefs", "0", "-use_absolute_path", "0", "-show_format", "-show_streams",
      "-show_chapters", "-of", "json", file,
    ], {
      encoding: "utf8", timeout: 20_000, maxBuffer: 1024 * 1024, windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: process.env.NODE_ENV },
    });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    if (failure.code === "ENOENT" || failure.killed) throw new Error("The audiobook importer is unavailable.");
    throw new InvalidAudiobook("This release could not be read as a single M4B recording.");
  }
  return parseAudiobookProbe(JSON.parse(response.stdout) as Probe);
}
