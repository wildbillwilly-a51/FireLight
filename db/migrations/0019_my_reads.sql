-- Personal reading history can outlive a library book or its source.
CREATE TABLE my_reads_entries (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  book_id TEXT,
  entry_json TEXT NOT NULL,
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, book_id)
);

CREATE TABLE my_reads_receipts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  rejection TEXT,
  UNIQUE (user_id, operation_id)
);
