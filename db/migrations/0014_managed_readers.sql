CREATE TABLE managed_readers (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile TEXT NOT NULL CHECK (profile IN ('child', 'teen', 'guest')),
  library_enabled INTEGER NOT NULL CHECK (library_enabled IN (0, 1)),
  catalog_enabled INTEGER NOT NULL CHECK (catalog_enabled IN (0, 1)),
  requests_enabled INTEGER NOT NULL CHECK (requests_enabled IN (0, 1))
);

CREATE TABLE book_requests (
  id TEXT PRIMARY KEY,
  reader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'available', 'withdrawn', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decision_note TEXT NOT NULL DEFAULT '',
  delivery_source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  delivered_book_id TEXT REFERENCES books(id) ON DELETE SET NULL
);

CREATE INDEX book_requests_reader ON book_requests(reader_id, status, updated_at);
CREATE UNIQUE INDEX book_requests_delivery ON book_requests(delivery_source_id);
