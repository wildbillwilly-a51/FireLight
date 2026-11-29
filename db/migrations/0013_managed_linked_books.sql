-- The source still owns the same catalog and source grants after adoption.
ALTER TABLE sources ADD COLUMN linked_migrated_at TEXT;

CREATE TABLE managed_linked_originals (
  edition_id TEXT PRIMARY KEY REFERENCES editions(id) ON DELETE CASCADE,
  size INTEGER NOT NULL CHECK (size > 0)
);
