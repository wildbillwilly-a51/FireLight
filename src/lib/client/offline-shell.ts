// Registers the service worker and stores the app shell for offline launch

import { FONTS } from "../reader/settings.ts";

const WORKER = "/sw.js";

async function activated(registration: ServiceWorkerRegistration): Promise<ServiceWorker> {
  const worker = registration.active ?? registration.waiting ?? registration.installing;
  if (!worker) throw new Error("Offline start is still being prepared.");
  if (worker.state === "activated") return worker;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error("Offline start could not be prepared.")), 15_000);
    function finish(error?: Error) {
      window.clearTimeout(timer);
      worker!.removeEventListener("statechange", check);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (worker!.state === "activated") finish();
      if (worker!.state === "redundant") finish(new Error("Offline start could not be prepared."));
    }
    worker.addEventListener("statechange", check);
    check();
  });
  return worker;
}

/** Caches the page and the files it loaded so the installed app opens offline. */
export async function prepareOfflineShell(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("caches" in window)) return false;
  const registration = await navigator.serviceWorker.register(WORKER, { scope: "/", updateViaCache: "none" });
  const worker = await activated(registration);
  // Fonts must be loaded (and so listed) before the shell is stored.
  await document.fonts.ready;
  const assets = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => name.startsWith(location.origin));
  // Every reading font, so a font chosen later still works offline.
  for (const font of FONTS) for (const file of font.files) assets.push(`/fonts/${file}`);
  assets.push("/manifest.webmanifest");
  const channel = new MessageChannel();
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 30_000);
      channel.port1.onmessage = ({ data }) => {
        window.clearTimeout(timer);
        if (data !== "ready") console.warn(`FireLight offline start was not prepared (${String(data)}).`);
        resolve(data === "ready");
      };
      worker.postMessage({ type: "prepare", assets }, [channel.port2]);
    });
  } finally {
    channel.port1.close();
  }
}

export async function hasOfflineShell(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("caches" in window)) return false;
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration?.active) return false;
  const meta = await caches.open("firelight-meta");
  const pointer = await meta.match("/__firelight/current-shell");
  return Boolean(pointer);
}
