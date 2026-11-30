"use client";

// "Remove from my library", with an admin's "Also delete the file" for a book
// file in a writable folder (docs/architecture.md, "Removing books"). Used by
// the library's Edit mode and by the reader's contents sheet.

import { useState } from "react";
import { pageAccount } from "@/lib/client/account.ts";
import { changeBookWithdrawal, deleteBookFile, removeFromLibrary } from "@/lib/client/library-store.ts";
import type { ManifestBook } from "@/lib/library/queries.ts";
import { Prompt } from "./prompt.tsx";

export function RemoveBookPrompt({
  books,
  onDone,
  onCancel,
  returnTo,
}: {
  books: ManifestBook[];
  /** The books were removed (or the file deleted). */
  onDone: () => void;
  onCancel: () => void;
  returnTo?: () => HTMLElement | null;
}) {
  const one = books.length === 1 ? books[0] : null;
  const canDelete = Boolean(one?.deletable) && pageAccount()?.role === "admin";
  const canWithdraw = Boolean(one?.withdrawable);
  const [alsoDelete, setAlsoDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withdrawing = canWithdraw && alsoDelete;
  const deleting = !withdrawing && canDelete && alsoDelete;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      if (withdrawing && one) await changeBookWithdrawal(one.id, true);
      else if (deleting && one) await deleteBookFile(one.id);
      else await removeFromLibrary(books.map((book) => book.id));
      onDone();
    } catch (failure) {
      setError((failure as Error).message || "FireLight can’t be reached. Try again when you’re online.");
      setBusy(false);
    }
  };

  const title = one ? `Remove “${one.title}” from your library?` : `Remove ${books.length} books from your library?`;
  return (
    <Prompt
      alert
      title={withdrawing ? `Withdraw “${one?.title}”?` : deleting ? `Delete the file of “${one?.title}”?` : title}
      primary={withdrawing ? "Withdraw book" : deleting ? "Delete file" : "Remove"}
      secondary="Cancel"
      busy={busy}
      onPrimary={() => void confirm()}
      onSecondary={() => !busy && onCancel()}
      returnTo={returnTo}
      extra={
        <>
          {canWithdraw || canDelete ? (
            <label className="fl-prompt-check">
              <input type="checkbox" checked={alsoDelete} disabled={busy} onChange={(event) => setAlsoDelete(event.target.checked)} />
              {canWithdraw ? "Withdraw from FireLight" : "Also delete the file from the books folder"}
            </label>
          ) : null}
          {error ? (
            <p className="fl-prompt-error" role="alert">
              {error}
            </p>
          ) : null}
        </>
      }
    >
      {withdrawing
        ? "The book leaves the library and is removed from devices the next time they sync. FireLight keeps the original and saved places so you can restore it from Edit library."
        : deleting
        ? "The book leaves the library for everyone who reads on FireLight. Its file is kept for 30 days, so you can put it back from Edit library; after that it is deleted for good."
        : `${one ? "Your place and bookmarks are" : "Your places and bookmarks are"} kept, and ${one ? "its download leaves" : "their downloads leave"} your devices. Bring ${one ? "it" : "them"} back any time from Edit library in the menu.`}
    </Prompt>
  );
}
