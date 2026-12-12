ALTER TABLE managed_readers ADD COLUMN max_age INTEGER NOT NULL DEFAULT 18 CHECK (max_age BETWEEN 0 AND 18);
ALTER TABLE managed_readers ADD COLUMN blocked_content INTEGER NOT NULL DEFAULT 0 CHECK (blocked_content BETWEEN 0 AND 31);
UPDATE managed_readers SET max_age = CASE profile WHEN 'child' THEN 10 WHEN 'teen' THEN 14 ELSE 18 END;

-- Copies of identical bytes share one review even across different sources.
CREATE TABLE content_ratings (
  sha256 TEXT PRIMARY KEY,
  minimum_age INTEGER NOT NULL CHECK (minimum_age BETWEEN 0 AND 18),
  labels INTEGER NOT NULL CHECK (labels BETWEEN 0 AND 31)
);

CREATE TABLE content_exceptions (
  reader_id TEXT NOT NULL REFERENCES managed_readers(user_id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL REFERENCES content_ratings(sha256) ON DELETE CASCADE,
  PRIMARY KEY (reader_id, sha256)
);

CREATE INDEX content_exceptions_edition ON content_exceptions(sha256);
