"use client";

// A small card near the bottom of the screen asking one question, with a
// primary and a secondary answer (docs/mockups/SyncPrompt.dc.html). Used for
// "you read further on another device" and for confirming a removal. The
// keyboard stays inside it (useModalFocus) and its keys never turn the page.

import { useRef } from "react";
import { useModalFocus } from "./use-modal-focus.ts";

export function Prompt({
  title,
  children,
  icon,
  primary,
  secondary,
  onPrimary,
  onSecondary,
  alert = false,
  returnTo,
  extra,
  busy = false,
}: {
  title: string;
  children?: React.ReactNode;
  icon?: React.ReactNode;
  primary: string;
  secondary: string;
  onPrimary: () => void;
  /** Also the answer to Escape and to a tap outside the card. */
  onSecondary: () => void;
  /** A confirmation (alertdialog) rather than an offer. */
  alert?: boolean;
  /** Where focus goes afterwards when the control that opened it has gone (a closed menu's item). */
  returnTo?: () => HTMLElement | null;
  /** Controls under the text, such as a tick box that changes the answer. */
  extra?: React.ReactNode;
  /** The primary answer is being carried out: both buttons wait. */
  busy?: boolean;
}) {
  const card = useRef<HTMLDivElement>(null);
  const primaryButton = useRef<HTMLButtonElement>(null);
  const secondaryButton = useRef<HTMLButtonElement>(null);
  useModalFocus(card, {
    onEscape: onSecondary,
    // A confirmation starts on the safe answer.
    initial: () => (alert ? secondaryButton : primaryButton).current,
    returnTo,
  });

  return (
    <>
      <div className="fl-prompt-backdrop" aria-hidden onClick={onSecondary} />
      <div
        ref={card}
        className="fl-prompt"
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="fl-prompt-title"
        tabIndex={-1}
        // Arrows and Page Down on its buttons never turn the page behind it.
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="fl-prompt-body">
          {icon}
          <div className="fl-prompt-text">
            <h2 id="fl-prompt-title">{title}</h2>
            {children ? <p>{children}</p> : null}
            {extra}
          </div>
        </div>
        <div className="fl-prompt-actions">
          <button type="button" ref={primaryButton} className="fl-prompt-primary" aria-disabled={busy || undefined} onClick={() => !busy && onPrimary()}>
            {primary}
          </button>
          <button type="button" ref={secondaryButton} className="fl-prompt-secondary" aria-disabled={busy || undefined} onClick={() => !busy && onSecondary()}>
            {secondary}
          </button>
        </div>
      </div>
    </>
  );
}
