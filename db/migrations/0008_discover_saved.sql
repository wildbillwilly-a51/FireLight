-- Saved catalog books belong to a reader. A snapshot can be shown during catalog outages.
CREATE TABLE discover_saved (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  hardcover_id INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, hardcover_id)
);
