-- Shared library organization. Book and series identities stay source-owned.
CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES collections (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  suggestion_key TEXT UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX collections_name ON collections (coalesce(parent_id, ''), name_key);

CREATE TRIGGER collections_check_parent BEFORE INSERT ON collections
WHEN NEW.parent_id = NEW.id OR EXISTS (
  SELECT 1 FROM collections WHERE id = NEW.parent_id AND parent_id IS NOT NULL
)
BEGIN
  SELECT raise(ABORT, 'Collections support one level of subcollections');
END;

CREATE TRIGGER collections_fixed_parent BEFORE UPDATE OF parent_id ON collections
WHEN NEW.parent_id IS NOT OLD.parent_id
BEGIN
  SELECT raise(ABORT, 'A collection cannot change its parent');
END;

CREATE TABLE collection_members (
  collection_id TEXT NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  position REAL,
  PRIMARY KEY (collection_id, book_id)
);
CREATE INDEX collection_members_book ON collection_members (book_id);

-- A later scan or import may yield new candidates. Remember each reviewed
-- book/destination pair, including an accepted book later removed by hand.
CREATE TABLE collection_reviews (
  destination TEXT NOT NULL,
  book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  PRIMARY KEY (destination, book_id)
);
