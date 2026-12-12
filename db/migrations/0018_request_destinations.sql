ALTER TABLE book_requests ADD COLUMN destination TEXT NOT NULL DEFAULT 'private'
  CHECK (destination IN ('private', 'shared'));
