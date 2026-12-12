CREATE TABLE audiobook_positions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  audiobook_id TEXT NOT NULL,
  seconds REAL NOT NULL CHECK (seconds >= 0),
  device_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, audiobook_id)
);
