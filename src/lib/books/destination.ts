export const SHARED_UPLOADS_ID = "uploads_shared";
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export type BookDestination = "private" | "shared";

export function isBookDestination(value: unknown): value is BookDestination {
  return value === "private" || value === "shared";
}

export function uploadSourceId(userId: string, destination: BookDestination): string {
  return destination === "shared" ? SHARED_UPLOADS_ID : `uploads_${userId}`;
}
