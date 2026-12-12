export const AUDIOBOOK_DOWNLOAD_CATEGORY = "firelight-audiobooks";
export const AUDIOBOOK_DOWNLOAD_MAX_BYTES = 4 * 1024 ** 3;
export const AUDIOBOOK_JOB_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export type DownloadAudiobook = {
  title: string;
  author: string | null;
  hardcoverId: number | null;
};

export type AudiobookDownload = {
  id: string;
  title: string;
  hardcoverId: number | null;
  status: "waiting" | "importing" | "unknown" | "held" | "ready";
  detail: string | null;
  audiobookId: string | null;
};

export function audiobookJobId(name: string): { id: string; failed: boolean } | null {
  const match = /^(_FAILED_)?firelight-audio-([0-9a-f-]{36})(?:\.[1-9][0-9]*)?$/.exec(name);
  return match && AUDIOBOOK_JOB_ID.test(match[2]) ? { id: match[2], failed: Boolean(match[1]) } : null;
}
