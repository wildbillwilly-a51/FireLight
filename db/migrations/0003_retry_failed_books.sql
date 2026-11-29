-- The importer version that refused a book file. A newer importer (for
-- example with larger limits) tries refused files again.
ALTER TABLE book_files ADD COLUMN failed_importer INTEGER;
