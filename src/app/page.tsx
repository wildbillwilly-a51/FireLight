// The whole app is one client page; its data comes from the device's own
// storage and the sync API, so the same cached page works offline.
import { App } from "@/components/app.tsx";
import { localAuthEnabled } from "@/lib/server/config.ts";

export const dynamic = "force-dynamic";

export default function Home() {
  return <App localSignIn={localAuthEnabled()} />;
}
