"use client";

// Keeps the keyboard inside an open overlay (a reader sheet or drop-down, or a
// prompt): Tab and Shift+Tab cycle through its controls, focus that leaves it
// is brought back, keys never reach the page behind it, Escape answers it, and
// on closing focus returns to where it was (or to a fallback when that control
// has gone). Only the newest open overlay acts. Background content is not made
// inert: a tap outside must still reach the backdrop, which closes the overlay.

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open overlays, newest last. */
const open: object[] = [];

function focusables(panel: HTMLElement): HTMLElement[] {
  // Hidden controls (a collapsed "More options" section) have no boxes.
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.getClientRects().length > 0);
}

export function useModalFocus(
  panel: RefObject<HTMLElement | null>,
  options: {
    /** Escape (only for the newest overlay). */
    onEscape: () => void;
    /** Where focus starts; the panel itself when absent. */
    initial?: () => HTMLElement | null;
    /** Where focus goes on closing when the control that had it is gone. */
    returnTo?: () => HTMLElement | null;
  },
) {
  // Read through a ref, so new callbacks on a re-render (a display setting
  // changing) never re-run the effect, which would reset focus.
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    const me = {};
    open.push(me);
    let live = true;
    const newest = () => live && open[open.length - 1] === me;
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && active !== document.body ? active : null;
    (latest.current.initial?.() ?? panel.current)?.focus({ preventScroll: true });

    /** The control inside that last had focus. */
    let lastInside: HTMLElement | null =
      document.activeElement instanceof HTMLElement && panel.current?.contains(document.activeElement) ? document.activeElement : null;
    const inside = (box: HTMLElement) => document.activeElement instanceof Node && box.contains(document.activeElement);
    /** Focus back inside: to the last control if it can still take it (not disabled or hidden), else the panel. */
    const recover = (box: HTMLElement) => {
      if (lastInside?.isConnected && box.contains(lastInside)) lastInside.focus({ preventScroll: true });
      if (!inside(box)) box.focus({ preventScroll: true });
    };

    // Capture phase, before the page's own window handlers.
    const onKey = (event: KeyboardEvent) => {
      const box = panel.current;
      if (!box?.isConnected || !newest()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        latest.current.onEscape();
        return;
      }
      if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        const items = focusables(box);
        if (!items.length) {
          box.focus({ preventScroll: true });
          return;
        }
        const at = items.indexOf(document.activeElement as HTMLElement);
        const last = items.length - 1;
        const next = event.shiftKey ? (at <= 0 ? last : at - 1) : at === -1 || at === last ? 0 : at + 1;
        // Scrolls a long list (contents, More options) to the control.
        items[next].focus();
        return;
      }
      // Focus was lost (to the page, or to nothing when its control was
      // disabled): this key must not turn the page. The panels themselves stop
      // keys pressed inside them from bubbling.
      if (!inside(box)) {
        event.preventDefault();
        event.stopPropagation();
        recover(box);
      }
    };
    // Focus taken by something outside (the page view focuses itself after a
    // re-layout, as a text size change causes) comes back.
    const onFocusIn = (event: FocusEvent) => {
      const box = panel.current;
      if (!box?.isConnected || !newest() || !(event.target instanceof HTMLElement)) return;
      if (box.contains(event.target)) lastInside = event.target;
      else recover(box);
    };
    // Focus dropped to nothing from inside (its button became disabled, as
    // "Larger text" does at the largest size): bring it back once things settle.
    let lost: ReturnType<typeof setTimeout> | undefined;
    const onFocusOut = (event: FocusEvent) => {
      const box = panel.current;
      if (!box || event.relatedTarget || !(event.target instanceof Node) || !box.contains(event.target)) return;
      clearTimeout(lost);
      lost = setTimeout(() => {
        if (newest() && box.isConnected && !inside(box) && (!document.activeElement || document.activeElement === document.body)) recover(box);
      });
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      live = false;
      clearTimeout(lost);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      open.splice(open.indexOf(me), 1);
      opener?.focus({ preventScroll: true });
      // The opener is gone or hidden (focus did not move to it): the fallback.
      if (!opener || document.activeElement !== opener) latest.current.returnTo?.()?.focus({ preventScroll: true });
    };
  }, [panel]);
}
