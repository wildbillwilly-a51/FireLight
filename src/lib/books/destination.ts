import { FAMILY_SOURCE } from "../accounts/reader-profile.ts";

export { FAMILY_SOURCE };
export const SHARED_UPLOADS_ID = "uploads_shared";
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export type BookDestination = "private" | "shared";
export type UploadDestination = BookDestination | "family";

export function isBookDestination(value: unknown): value is BookDestination {
  return value === "private" || value === "shared";
}

export function uploadSourceId(userId: string, destination: UploadDestination): string {
  if (destination === "family") return FAMILY_SOURCE;
  return destination === "shared" ? SHARED_UPLOADS_ID : `uploads_${userId}`;
}
