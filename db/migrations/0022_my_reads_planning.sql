CREATE TABLE my_reads_goals (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  target INTEGER NOT NULL CHECK(target BETWEEN 1 AND 9999),
  PRIMARY KEY (user_id, year)
);

-- Preserve the old Saved data for rollback. My Reads is the active list after upgrade.
WITH saved AS MATERIALIZED (
  SELECT *, 'mr_' || lower(hex(randomblob(16))) AS entry_id
  FROM discover_saved
  WHERE json_valid(snapshot) AND trim(coalesce(json_extract(snapshot, '$.title'), '')) <> ''
)
INSERT INTO my_reads_entries (user_id, id, book_id, entry_json)
SELECT user_id, entry_id, NULL, json_object(
  'id', entry_id, 'bookId', NULL, 'catalogId', hardcover_id,
  'title', substr(trim(json_extract(snapshot, '$.title')), 1, 240),
  'author', substr(coalesce(json_extract(snapshot, '$.author'), ''), 1, 160),
  'readings', json_array(), 'changedAt', saved_at, 'removed', json('false'), 'mergedInto', NULL
)
FROM saved;
