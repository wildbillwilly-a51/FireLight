import { MAX_COVER_THUMBNAIL_BYTES } from "./contract.ts";

export const MAX_COVER_INPUT_BYTES = 8 * 1024 * 1024;

/** Accept only common raster formats. In particular, never interpret SVG from a book. */
export function coverRaster(bytes: Buffer): Buffer | undefined {
  if (bytes.length < 16 || bytes.length > MAX_COVER_INPUT_BYTES) return;
  if (
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6)) ||
    (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
  ) return bytes;
}

/** Runs inside the importer child. A bad or oversized image never makes the book unreadable. */
export async function coverThumbnail(image: Buffer | undefined): Promise<string | undefined> {
  if (!image) return;
  try {
    const { default: sharp } = await import("sharp");
    const bytes = await sharp(image, { autoOrient: true, limitInputPixels: 16_000_000 })
      .resize(360, 540, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fff" })
      .jpeg({ quality: 78 })
      .toBuffer();
    if (bytes.length <= MAX_COVER_THUMBNAIL_BYTES) return bytes.toString("base64");
  } catch {
    // Artwork is optional.
  }
}
