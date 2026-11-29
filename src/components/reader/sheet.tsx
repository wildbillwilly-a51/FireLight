"use client";

// A bottom sheet (or a drop-down menu) over the reader. A tap outside it or
// Escape closes it; while it is open the page underneath cannot be turned or
// scrolled by accident, and the keyboard stays inside it (useModalFocus).

import { useEffect, useRef } from "react";
import { useModalFocus } from "../use-modal-focus.ts";

export function Sheet({
  label,
  onClose,
  className,
  backdropClassName,
  initial,
  returnTo,
  fitVisibleViewport = false,
  dim = false,
  variant = "sheet",
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
  backdropClassName?: string;
  initial?: () => HTMLElement | null;
  returnTo?: () => HTMLElement | null;
  /** Expose visual viewport bounds to the styles for a fixed sheet. */
  fitVisibleViewport?: boolean;
  /** Darken the page behind (the contents sheet); the display menu keeps it clear as a preview. */
  dim?: boolean;
  /** "sheet" rises from the bottom; "menu" drops down under the top bar's buttons. */
  variant?: "sheet" | "menu";
  children: React.ReactNode;
}) {
  const base = variant === "menu" ? "fl-drop" : "fl-sheet";
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, { onEscape: onClose, initial, returnTo });
  useEffect(() => {
    const box = panel.current;
    const viewport = window.visualViewport;
    if (!fitVisibleViewport || !box || !viewport) return;

    const update = () => {
      if (viewport.height <= 0) return;
      box.style.setProperty("--fl-sheet-visible-top", `${Math.max(0, Math.ceil(viewport.offsetTop))}px`);
      box.style.setProperty("--fl-sheet-visible-height", `${Math.floor(viewport.height)}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    // Some browsers pan the visible viewport when an input takes focus.
    viewport.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      box.style.removeProperty("--fl-sheet-visible-top");
      box.style.removeProperty("--fl-sheet-visible-height");
    };
  }, [fitVisibleViewport]);
  const backdrop = dim ? "fl-sheet-backdrop fl-sheet-dim" : "fl-sheet-backdrop";

  return (
    <>
      <div className={backdropClassName ? `${backdrop} ${backdropClassName}` : backdrop} aria-hidden onClick={onClose} />
      <div
        ref={panel}
        className={className ? `${base} ${className}` : base}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        // Keys used in the sheet (arrows on the size slider, space on a button) never turn the page behind it.
        onKeyDown={(event) => event.stopPropagation()}
      >
        {variant === "sheet" ? <div className="fl-sheet-grip" aria-hidden /> : null}
        {children}
      </div>
    </>
  );
}
