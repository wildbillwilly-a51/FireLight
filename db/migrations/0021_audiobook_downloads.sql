CREATE TABLE managed_audiobooks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  duration REAL NOT NULL CHECK (duration > 0),
  chapters_json TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  narrator TEXT,
  hardcover_id INTEGER,
  UNIQUE (user_id, sha256)
);

CREATE TABLE audiobook_downloads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  release_id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  hardcover_id INTEGER,
  state TEXT NOT NULL CHECK (state IN ('submitting', 'sent', 'unknown', 'rejected', 'importing', 'held', 'ready')),
  detail TEXT,
  retry_after INTEGER,
  sab_id TEXT,
  audiobook_id TEXT REFERENCES managed_audiobooks(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  CHECK (state != 'ready' OR audiobook_id IS NOT NULL)
);

CREATE UNIQUE INDEX audiobook_downloads_active_release
  ON audiobook_downloads (user_id, release_id)
  WHERE state != 'rejected' AND (state != 'held' OR retry_after IS NOT NULL);
CREATE UNIQUE INDEX audiobook_downloads_pending_work
  ON audiobook_downloads (user_id, hardcover_id)
  WHERE hardcover_id IS NOT NULL AND (state IN ('submitting', 'sent', 'unknown', 'importing') OR
    (state = 'held' AND retry_after IS NOT NULL));
CREATE INDEX audiobook_downloads_owner ON audiobook_downloads (user_id, created_at);
CREATE INDEX audiobook_downloads_pending ON audiobook_downloads (state, retry_after, created_at);
