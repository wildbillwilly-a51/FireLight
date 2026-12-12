ALTER TABLE book_requests ADD COLUMN catalog_book_id INTEGER CHECK (catalog_book_id > 0);
