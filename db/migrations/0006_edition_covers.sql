-- A row with no thumbnail means this edition was checked and has no usable artwork.
CREATE TABLE edition_covers (
  edition_id TEXT PRIMARY KEY REFERENCES editions(id) ON DELETE CASCADE,
  sha256 TEXT,
  jpeg BLOB,
  CHECK ((sha256 IS NULL AND jpeg IS NULL) OR
         (sha256 IS NOT NULL AND jpeg IS NOT NULL AND length(jpeg) BETWEEN 1 AND 131072))
);
