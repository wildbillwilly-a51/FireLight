CREATE TABLE managed_uploads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  book_id TEXT REFERENCES books(id) ON DELETE SET NULL
);
CREATE INDEX managed_uploads_age ON managed_uploads(updated_at);
