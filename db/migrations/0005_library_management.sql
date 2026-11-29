-- Library management (docs/architecture.md, "Removing books").

-- "Remove from my library": each reader's own choice, per book. A row with
-- removed_at NULL is a book brought back. Last write wins by updated_at, like
-- reading places, and it syncs to the reader's other devices.
CREATE TABLE shelf (
  owner_id TEXT NOT NULL,
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  removed_at TEXT,
  device_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, book_id)
);

-- Book files an admin deleted. The files were moved into a hidden folder
-- (".firelight-deleted/<id>") inside the writable books folder they came
-- from; they can be put back until purged_at, 30 days later.
CREATE TABLE deleted_books (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  book_id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  -- { "root": "<writable folder>", "moves": [{ "from": "<path>", "to": "<path>" }], "files": ["<book file path>", …] }
  -- Every path is relative to the books folder.
  moves_json TEXT NOT NULL,
  deleted_by TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  restored_at TEXT,
  purged_at TEXT
);
CREATE INDEX deleted_books_open ON deleted_books (deleted_at) WHERE restored_at IS NULL AND purged_at IS NULL;
