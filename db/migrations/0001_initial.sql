-- FireLight initial schema. See docs/architecture.md "Server data model".
-- owner_id columns leave room for more than one reader later; today every
-- row belongs to 'owner'.

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('fixture', 'storygenmcp', 'upload')),
  label TEXT NOT NULL,
  -- Non-secret settings only, such as the endpoint URL.
  config_json TEXT NOT NULL DEFAULT '{}',
  -- Reference to a credential kept outside the database.
  credential_ref TEXT,
  created_at TEXT NOT NULL,
  last_sync_at TEXT,
  last_sync_error TEXT
);

CREATE TABLE series (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_order INTEGER NOT NULL,
  -- Earliest chapter save time across its books: "started first" ordering.
  started_at TEXT,
  user_order INTEGER,
  -- Set when the source stops listing it; kept so places and bookmarks survive.
  missing_since TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, external_id)
);

CREATE TABLE books (
  id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL REFERENCES series (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_order INTEGER NOT NULL,
  started_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  -- The source's revision (sample library canon_revision) the stored chapters match.
  source_revision TEXT,
  accepted_chapters INTEGER NOT NULL DEFAULT 0,
  last_acceptance TEXT,
  last_sync_at TEXT,
  user_order INTEGER,
  missing_since TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (series_id, external_id)
);

-- Current accepted version of each chapter only.
CREATE TABLE chapters (
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  version_id TEXT NOT NULL,
  prose_sha256 TEXT NOT NULL,
  words INTEGER NOT NULL,
  -- Stored exactly as the source returned it; normalised only for display.
  text TEXT NOT NULL,
  saved_at TEXT,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (book_id, number)
);

-- Latest place per (reader, book, device). Anchors are layout-independent JSON.
CREATE TABLE positions (
  owner_id TEXT NOT NULL DEFAULT 'owner',
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL,
  anchor_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, book_id, device_id)
);
CREATE INDEX positions_latest ON positions (owner_id, book_id, updated_at);

-- Bookmarks now; highlights and notes later share this table by kind.
CREATE TABLE bookmarks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT 'owner',
  kind TEXT NOT NULL DEFAULT 'bookmark' CHECK (kind IN ('bookmark', 'highlight', 'note')),
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  anchor_json TEXT NOT NULL,
  label TEXT,
  quote TEXT,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Tombstone so a delete reaches every device.
  deleted_at TEXT
);
CREATE INDEX bookmarks_changes ON bookmarks (owner_id, updated_at);

-- Retried uploads from a device are applied once.
CREATE TABLE receipts (
  owner_id TEXT NOT NULL DEFAULT 'owner',
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_json TEXT,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, operation_id)
);
