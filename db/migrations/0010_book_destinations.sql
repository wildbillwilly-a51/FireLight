-- firelight:foreign-keys-off
ALTER TABLE sources ADD COLUMN owner_user_id TEXT REFERENCES users(id);
CREATE INDEX sources_owner ON sources(owner_user_id);

CREATE TABLE editions_by_source (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  format TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  importer_version INTEGER NOT NULL,
  chapter_count INTEGER NOT NULL,
  imported_at TEXT NOT NULL,
  UNIQUE (source_id, sha256)
);
INSERT INTO editions_by_source
  (id, book_id, source_id, sha256, format, metadata_json, importer_version, chapter_count, imported_at)
SELECT e.id, e.book_id, s.source_id, e.sha256, e.format, e.metadata_json, e.importer_version, e.chapter_count, e.imported_at
  FROM editions e JOIN books b ON b.id = e.book_id JOIN series s ON s.id = b.series_id;
DROP TABLE editions;
ALTER TABLE editions_by_source RENAME TO editions;
CREATE INDEX editions_book ON editions(book_id);
