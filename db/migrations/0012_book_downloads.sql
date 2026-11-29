CREATE TABLE book_downloads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  destination TEXT NOT NULL CHECK (destination IN ('private', 'shared')),
  release_id TEXT,
  sab_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('submitting', 'sent', 'unknown', 'rejected', 'added', 'held')),
  retry_after INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX book_downloads_pending ON book_downloads (state, created_at);
CREATE INDEX book_downloads_release ON book_downloads (user_id, release_id, destination, created_at);
