export const AUDIOBOOK_ID = /^ab_[a-z0-9_-]{1,40}$/;
export const AUDIO_REVISION = /^[0-9a-f]{20}$/;
export const AUDIO_ACCOUNT = /^u_[0-9a-f]{20}$/;

export type Audiobook = {
  id: string;
  revision: string;
  holdKey?: string;
  title: string;
  author?: string | null;
  narrator: string | null;
  hardcoverId?: number | null;
  bookId: string | null;
  duration: number;
  bytes: number;
  chapters: { title: string; start: number }[];
};

export type ListeningPlace = {
  seconds: number;
  device: string;
  updatedAt: number;
};

export function listeningPlace(value: unknown, duration: number): ListeningPlace | null {
  if (!value || typeof value !== "object") return null;
  const { seconds, device, updatedAt } = value as Partial<ListeningPlace>;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0 || seconds > duration ||
      typeof device !== "string" || !/^[A-Za-z0-9_-]{6,80}$/.test(device) ||
      typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt < 1) return null;
  return { seconds, device, updatedAt };
}

export function newerPlace(value: ListeningPlace, previous: ListeningPlace | null): boolean {
  return !previous || value.updatedAt > previous.updatedAt ||
    (value.updatedAt === previous.updatedAt && value.device > previous.device);
}

export function audioMediaUrl(book: Audiobook, account: string): string {
  return `/api/audiobook/media?account=${account}&book=${book.id}&revision=${book.revision}`;
}

export function audioPositionUrl(book: Audiobook): string {
  return `/api/audiobook/position?book=${book.id}&revision=${book.revision}`;
}

export function mediaRange(value: string | null, size: number): { start: number; end: number } | null | false {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return false;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : false;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : false;
}
