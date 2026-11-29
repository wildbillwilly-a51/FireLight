-- firelight:foreign-keys-off
-- Phase 5: book files (docs/architecture.md "Book files source").
-- Rebuilds `sources` to allow the 'bookfiles' kind (SQLite cannot alter a
-- CHECK). The runner turns foreign keys off around this file, so dropping the
-- old table cascades to nothing, and checks every reference before COMMIT.

CREATE TABLE sources_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('fixture', 'storygenmcp', 'bookfiles', 'upload')),
  label TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  credential_ref TEXT,
  created_at TEXT NOT NULL,
  last_sync_at TEXT,
  last_sync_error TEXT,
  -- Source-owned working state, such as a scan result held for confirmation.
  state_json TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO sources_new (id, kind, label, config_json, credential_ref, created_at, last_sync_at, last_sync_error)
  SELECT id, kind, label, config_json, credential_ref, created_at, last_sync_at, last_sync_error FROM sources;
DROP TABLE sources;
ALTER TABLE sources_new RENAME TO sources;

-- A one-book group for a book file without series metadata.
ALTER TABLE series ADD COLUMN standalone INTEGER NOT NULL DEFAULT 0;

ALTER TABLE books ADD COLUMN author TEXT;
ALTER TABLE books ADD COLUMN series_index REAL;
-- 'prose' (sample library light markup) or 'blocks1' (src/lib/text/blocks.ts).
ALTER TABLE books ADD COLUMN content_format TEXT NOT NULL DEFAULT 'prose';
ALTER TABLE books ADD COLUMN edition_id TEXT;
ALTER TABLE books ADD COLUMN edition_changed_at TEXT;
ALTER TABLE books ADD COLUMN start_chapter INTEGER;
-- Every file of the book is gone from the folder; still listed and readable.
ALTER TABLE books ADD COLUMN file_missing_since TEXT;

-- UTF-8 size of a chapter's stored text (book files), for download sizes.
ALTER TABLE chapters ADD COLUMN bytes INTEGER;

-- One per distinct file content. Chapters are stored only for the book's
-- current edition (in `chapters`).
CREATE TABLE editions (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL UNIQUE,
  format TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  importer_version INTEGER NOT NULL,
  chapter_count INTEGER NOT NULL,
  imported_at TEXT NOT NULL
);
CREATE INDEX editions_book ON editions (book_id);

-- One per file seen in the books folder. FireLight never changes the folder.
CREATE TABLE book_files (
  source_id TEXT NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  format TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('seen', 'imported', 'duplicate', 'unsupported', 'failed')),
  sha256 TEXT,
  edition_id TEXT REFERENCES editions (id) ON DELETE SET NULL,
  error_code TEXT,
  error TEXT,
  -- Retries after a crash, timeout or read error.
  attempts INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  missing_since TEXT,
  PRIMARY KEY (source_id, path)
);
CREATE INDEX book_files_edition ON book_files (edition_id);

-- Identity keys (isbn:…, uuid:…, ta:<title>|<author>). One key may point to
-- several books; a conflicting match never merges them.
CREATE TABLE book_keys (
  key TEXT NOT NULL,
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  PRIMARY KEY (key, book_id)
);
CREATE INDEX book_keys_book ON book_keys (book_id);
