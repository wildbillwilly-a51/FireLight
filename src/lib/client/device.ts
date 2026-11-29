// A stable id and a friendly label for this device, kept in local storage.

const KEY = "firelight.device";

export type Device = { id: string; label: string };

function guessLabel(): string {
  const ua = navigator.userAgent;
  const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (/iPad/.test(ua) || touchMac) return "iPad";
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Linux/.test(ua)) return "Linux computer";
  return "This device";
}

let cached: Device | null = null;

export function device(): Device {
  if (cached) return cached;
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Device | null;
    if (stored && /^dev_[0-9a-f]{20}$/.test(stored.id) && stored.label) {
      cached = stored;
      return stored;
    }
  } catch {
    // Fall through and create one.
  }
  const id = `dev_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  cached = { id, label: guessLabel() };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    // Private mode: the id lasts for this session only.
  }
  return cached;
}
