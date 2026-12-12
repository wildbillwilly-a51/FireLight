// with the pilot's launch fix (759ca64): every app navigation can fall back to
// the cached shell, because FireLight is one page ("/") and a launch to a path
// the worker cannot answer fails offline.
//
// - Navigations: network first (3.5 s), then the cached shell when offline or
//   when sign-in redirects. "?sign-in=1" always goes to the network so the
//   full the sign-in proxy sign-in can run.
// - Build assets and fonts: cache first.
// - API calls: never cached here; the app keeps its own data in IndexedDB.
// - Explicit audio downloads: seek directly into the local file.

const SHELL = "/";
const PREFIX = "firelight-shell-";
const POINTER_CACHE = "firelight-meta";
const POINTER = "/__firelight/current-shell";

self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function cacheable(value) {
  const url = new URL(value, self.location.origin);
  if (url.origin !== self.location.origin) return false;
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/fonts/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest"
  );
}

async function currentCacheName() {
  const meta = await caches.open(POINTER_CACHE);
  const pointer = await meta.match(POINTER);
  return pointer ? pointer.text() : null;
}

async function cachedShell() {
  const name = await currentCacheName();
  if (!name) return null;
  const cache = await caches.open(name);
  return (await cache.match(SHELL)) ?? null;
}

// The page sends "prepare" with the assets it loaded. A complete new shell is
// stored in a fresh cache first and only then becomes current, so an
// interrupted download can never replace a working shell.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "prepare" || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil((async () => {
    try {
      const name = `${PREFIX}${Date.now()}`;
      const cache = await caches.open(name);
      const assets = Array.isArray(event.data.assets) ? event.data.assets.filter(cacheable) : [];
      // Compare full addresses: addAll refuses the whole batch if one URL repeats.
      const urls = [...new Set([SHELL, ...assets].map((url) => new URL(url, self.location.origin).href))];
      await cache.addAll(urls.map((url) => new Request(url, { cache: "reload", redirect: "error", credentials: "same-origin" })));
      const shell = await cache.match(SHELL);
      if (!shell || !shell.ok || !(shell.headers.get("content-type") ?? "").includes("text/html")) {
        throw new Error("shell not html");
      }
      const meta = await caches.open(POINTER_CACHE);
      await meta.put(POINTER, new Response(name));
      for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== name) await caches.delete(key);
      }
      port.postMessage("ready");
    } catch (error) {
      port.postMessage(`failed: ${error && error.name ? error.name : "error"}`);
    }
  })());
});

async function localAudiobook(request, account, filename) {
  let file;
  try {
    const root = await navigator.storage.getDirectory();
    const audio = await root.getDirectoryHandle("firelight-audio");
    const folder = await audio.getDirectoryHandle(account);
    file = await (await folder.getFileHandle(filename)).getFile();
  } catch {
    return new Response(null, { status: 404 });
  }
  if (!file.size) return new Response(null, { status: 404 });
  const headers = { "Accept-Ranges": "bytes", "Content-Type": "audio/mp4", "Cache-Control": "no-store" };
  const range = request.headers.get("Range");
  const head = request.method === "HEAD";
  if (!range) {
    headers["Content-Length"] = String(file.size);
    return new Response(head ? null : file.stream(), { headers });
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, file.size - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(file.size - 1, Number(match[2])) : file.size - 1;
  if (!match || (!match[1] && !match[2]) || !(start <= end)) {
    headers["Content-Range"] = `bytes */${file.size}`;
    return new Response(null, { status: 416, headers });
  }
  headers["Content-Range"] = `bytes ${start}-${end}/${file.size}`;
  headers["Content-Length"] = String(end - start + 1);
  return new Response(head ? null : file.slice(start, end + 1).stream(), { status: 206, headers });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const audio = /^\/__firelight\/audio\/(u_[0-9a-f]{20})\/([0-9a-f]{32}\.m4b)$/.exec(url.pathname);
  if (audio && (request.method === "GET" || request.method === "HEAD")) {
    event.respondWith(localAudiobook(request, audio[1], audio[2]));
    return;
  }
  if (request.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    if (url.searchParams.has("sign-in")) return;
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { redirect: "manual", signal: AbortSignal.timeout(3500) });
        if (response.type !== "opaqueredirect" && response.status !== 401 && response.status !== 403 && response.status < 500) {
          return response;
        }
        return (await cachedShell()) ?? response;
      } catch {
        return (await cachedShell()) ?? Response.error();
      }
    })());
    return;
  }

  if (cacheable(request.url)) {
    event.respondWith((async () => {
      const name = await currentCacheName();
      if (name) {
        const hit = await (await caches.open(name)).match(request);
        if (hit) return hit;
      }
      return fetch(request);
    })());
  }
});
