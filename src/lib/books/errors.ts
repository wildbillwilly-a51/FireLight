// Why a book file could not be imported. Codes are stable (stored in
// book_files.error_code); messages are plain language for the status line.

export type BookErrorCode =
  | "bad_zip"
  | "bad_book"
  | "zip_bomb"
  | "too_large"
  | "too_complex"
  | "drm"
  | "unsupported"
  | "no_text"
  | "timeout"
  | "crashed"
  | "changed"
  | "unreadable";

export class BookError extends Error {
  readonly code: BookErrorCode;
  constructor(code: BookErrorCode, message: string) {
    super(message);
    this.name = "BookError";
    this.code = code;
  }
}
