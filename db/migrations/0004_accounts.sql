-- Phase A of docs/multi-user-plan.md: readers, the identities they sign in
-- with, and which sources each reader may see. positions, bookmarks and
-- receipts keep their owner_id column; it now holds a users.id.

CREATE TABLE users (
  -- 'u_' + 20 hex characters. Never reused.
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'reader' CHECK (role IN ('admin', 'reader')),
  -- Set when a reader is turned off: every later request is refused.
  disabled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT
);

-- How a reader signs in. The key is the provider instance plus a stable
-- subject ('proxy' + the proxy's user name today; OIDC later uses its issuer
-- and subject). Accounts are never linked by matching names or emails.
CREATE TABLE identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_user ON identities (user_id);

-- Which sources a reader may see. Admins see every source.
CREATE TABLE source_grants (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id)
);

-- Small, durable facts about this installation, such as which reader the
-- single-reader data ('owner' rows and the browser's original database)
-- was given to. Written once; a later change of setting does not move it.
CREATE TABLE app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
