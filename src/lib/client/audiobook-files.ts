import { AUDIO_ACCOUNT } from "../audiobook.ts";

const FOLDER = "firelight-audio";
const storageHint = (account: string) => `firelight.audio-files.${account}`;

export async function audioFolder(account: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  if (!AUDIO_ACCOUNT.test(account)) throw new Error("Invalid audiobook account.");
  const root = await navigator.storage.getDirectory();
  const audiobook = await root.getDirectoryHandle(FOLDER, { create });
  const folder = await audiobook.getDirectoryHandle(account, { create });
  if (create) {
    try { localStorage.setItem(storageHint(account), "1"); } catch { /* File cleanup still tries OPFS. */ }
  }
  return folder;
}

export async function withAudioFiles<T>(account: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return navigator.locks ? await navigator.locks.request(`firelight-audio-files-${account}`, { signal }, work) : work();
}

export async function purgeAudioFiles(account: string): Promise<void> {
  if (!AUDIO_ACCOUNT.test(account) || !navigator.storage?.getDirectory) return;
  await withAudioFiles(account, async () => {
    try {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle(FOLDER);
      await folder.removeEntry(account, { recursive: true });
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name !== "NotFoundError") {
        let known = false;
        try { known = localStorage.getItem(storageHint(account)) === "1"; } catch { /* Browser storage is unavailable. */ }
        if (known || error.name !== "SecurityError") throw error;
      }
    }
    try { localStorage.removeItem(storageHint(account)); } catch { /* The files are already gone. */ }
  }, AbortSignal.timeout(4000));
}

export function localAudioUrl(account: string, key: string): string {
  return `/__firelight/audio/${account}/${key}.m4b`;
}
