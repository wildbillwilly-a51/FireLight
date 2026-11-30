-- A deliberate withdrawal is independent of missing files or a reader's shelf.
ALTER TABLE books ADD COLUMN withdrawn_at TEXT;
CREATE INDEX books_withdrawn ON books(withdrawn_at) WHERE withdrawn_at IS NOT NULL;
