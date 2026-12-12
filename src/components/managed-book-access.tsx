"use client";

import { useEffect, useState, type ReactNode } from "react";
import { api, current, syncNow } from "@/lib/client/library-store.ts";

export function ManagedBookAccess({ bookId, revision, onBack, children }: {
  bookId: string; revision: string | null | undefined; onBack: () => void; children: ReactNode;
}) {
  const [access, setAccess] = useState<"checking" | "allowed" | "denied" | "unreachable">("checking");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (revision === undefined) return;
    const controller = new AbortController();
    let checking = false;
    const edition = revision === null ? "" : "?revision=" + encodeURIComponent(revision);
    async function check() {
      if (checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const response = await api("/api/books/" + bookId + "/chapters" + edition,
          { signal: controller.signal, method: "HEAD" }, 8_000);
        if (controller.signal.aborted) return;
        if (response.status === 204) setAccess("allowed");
        else if (response.status === 409) {
          setAccess("checking");
          await syncNow();
          if (!controller.signal.aborted) setAccess(current().phase === "idle" ? "denied" : "unreachable");
        } else {
          setAccess(response.status === 404 ? "denied" : "unreachable");
          void syncNow();
        }
      } catch {
        if (!controller.signal.aborted) {
          setAccess("unreachable");
          void syncNow();
        }
      } finally {
        checking = false;
      }
    }
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [bookId, revision, retry]);

  if (revision !== undefined && access === "allowed") return children;
  if (revision !== undefined && access === "checking") return <div className="fl-boot" aria-busy="true" />;
  const unreachable = revision !== undefined && access === "unreachable";
  return <main className="fl-gate">
    <h1>{unreachable ? "Could not check access" : "Book unavailable"}</h1>
    <p>{unreachable ? "Connect to FireLight and try again." : "This book is unavailable to this reader."}</p>
    <div className="fl-discover-actions">
      {unreachable ? <button type="button" className="fl-primary" onClick={() => { setAccess("checking"); setRetry(retry + 1); }}>Try again</button> : null}
      <button type="button" className="fl-primary" onClick={onBack}>Back to Library</button>
    </div>
  </main>;
}
