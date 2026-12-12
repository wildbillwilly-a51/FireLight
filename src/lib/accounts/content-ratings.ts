import type { Database } from "../db/database.ts";

// The bit values are persisted in SQLite.
export const CONTENT_LABELS = {
  violence: { bit: 1, title: "Graphic violence" },
  language: { bit: 2, title: "Strong language" },
  sexual: { bit: 4, title: "Sexual content" },
  substances: { bit: 8, title: "Substance use" },
  frightening: { bit: 16, title: "Frightening content" },
} as const;

export type ContentLabel = keyof typeof CONTENT_LABELS;
export type RatingPolicy = { maxAge: number; blocked: ContentLabel[] };
export type ContentRating = { minimumAge: number; labels: ContentLabel[] };
export type ReviewEdition = {
  id: string; bookId?: string; title: string; author: string | null; shelf: string; format: string;
  rating: ContentRating | null; exceptions: string[];
};
export type RatingReview = { editions: ReviewEdition[]; readers: { id: string; username: string }[] };

export function ratingAge(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 18;
}

export function labelMask(value: unknown): number | null {
  if (!Array.isArray(value) || value.length > Object.keys(CONTENT_LABELS).length) return null;
  let mask = 0;
  for (const label of value) {
    if (typeof label !== "string" || !Object.hasOwn(CONTENT_LABELS, label)) return null;
    mask |= CONTENT_LABELS[label as ContentLabel].bit;
  }
  return mask;
}

export function contentLabels(mask: number): ContentLabel[] {
  return (Object.keys(CONTENT_LABELS) as ContentLabel[]).filter((label) => (mask & CONTENT_LABELS[label].bit) !== 0);
}

export function defaultRatingAge(profile: "child" | "teen" | "guest"): number {
  return { child: 10, teen: 14, guest: 18 }[profile];
}

type RatingCheck = { maxAge: number; blocked: number; minimumAge: number; labels: number; exception: number };

function passes({ maxAge, blocked, minimumAge, labels, exception }: RatingCheck): boolean {
  return exception === 1 || (minimumAge <= maxAge && (labels & blocked) === 0);
}

const ratingColumns = `m.max_age AS maxAge, m.blocked_content AS blocked, r.minimum_age AS minimumAge,
  r.labels, (x.reader_id IS NOT NULL) AS exception`;
const exceptionJoin = "LEFT JOIN content_exceptions x ON x.sha256 = r.sha256 AND x.reader_id = m.user_id";

/** Reviewed editions the reader can see if the source and feature also allow it. */
export function ratedBookIds(db: Database, userId: string, familySource: string): ReadonlySet<string> {
  const rows = db.prepare(`SELECT b.id, ${ratingColumns}
    FROM books b JOIN series s ON s.id = b.series_id
    JOIN editions e ON e.id = b.edition_id AND e.book_id = b.id
    JOIN content_ratings r ON r.sha256 = e.sha256
    JOIN managed_readers m ON m.user_id = ?
    ${exceptionJoin}
    WHERE s.missing_since IS NULL AND b.missing_since IS NULL AND b.withdrawn_at IS NULL AND (
      s.source_id = ? OR EXISTS (
        SELECT 1 FROM book_requests q WHERE q.delivery_source_id = s.source_id
        AND q.reader_id = m.user_id AND q.status = 'available'
      )
    )`).all(userId, familySource) as (RatingCheck & { id: string })[];
  return new Set(rows.filter(passes).map(({ id }) => id));
}

export function permitsEdition(db: Database, userId: string, sha256: string): boolean {
  const row = db.prepare(`SELECT ${ratingColumns} FROM content_ratings r
    JOIN managed_readers m ON m.user_id = ? ${exceptionJoin} WHERE r.sha256 = ?`)
    .get(userId, sha256) as RatingCheck | undefined;
  return Boolean(row && passes(row));
}
