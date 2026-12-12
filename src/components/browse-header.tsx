"use client";

import { ArrowDownUp, ChevronDown, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BROWSE_FORMATS, FORMAT_LABELS, type BrowseFormat } from "@/lib/browse-format.ts";
import { BookLayoutToggle, type BookLayout } from "./book-layout-toggle.tsx";

type FormatControl = { value: BrowseFormat; onChange: (format: BrowseFormat) => void };

export function BrowseHeaderRow({ title, search, format, sort, layout, onLayout, gridLabel }: {
  title: string;
  search?: ReactNode;
  format?: FormatControl;
  sort?: ReactNode;
  layout?: BookLayout;
  onLayout?: (layout: BookLayout) => void;
  gridLabel?: string;
}) {
  return (
    <div className="fl-top-row fl-browse-header-row">
      <h1 className="fl-visually-hidden">{title}</h1>
      {format ? <FormatButton {...format} /> : null}
      {search}
      <span className="fl-grow" />
      {sort}
      {layout && onLayout ? <BookLayoutToggle layout={layout} onChange={onLayout} gridLabel={gridLabel} /> : null}
    </div>
  );
}

export function BrowseSearch({ label, value, onChange, submit, onFocus }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  submit?: boolean;
  onFocus?: () => void;
}) {
  return (
    <div className="fl-search">
      <Search className="fl-search-icon" size={16} strokeWidth={1.75} aria-hidden />
      <input type="search" value={value} placeholder="Search" aria-label={label} enterKeyHint="search"
        autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} maxLength={submit ? 120 : undefined}
        onFocus={onFocus} onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !submit) event.currentTarget.blur();
          else if (event.key === "Escape" && value) {
            event.preventDefault();
            onChange("");
          }
        }} />
      {value ? <button type="button" className="fl-search-clear" aria-label="Clear search" onClick={() => onChange("")}>
        <X size={16} strokeWidth={1.75} aria-hidden />
      </button> : null}
    </div>
  );
}

export function SortButton({ label, changed, children }: { label: string; changed: boolean; children: ReactNode }) {
  return (
    <HeaderMenu label={label} menuLabel="Sort and show"
      control={<><ArrowDownUp size={20} strokeWidth={1.75} aria-hidden />{changed ? <span className="fl-dot" aria-hidden /> : null}</>}>
      <div className="fl-menu-heading" aria-hidden>Sort by</div>
      {children}
    </HeaderMenu>
  );
}

export function MenuChoice({ label, checked, onChoose, checkbox }: {
  label: string; checked: boolean; onChoose: () => void; checkbox?: boolean;
}) {
  return (
    <button type="button" role={checkbox ? "menuitemcheckbox" : "menuitemradio"} aria-checked={checked} onClick={onChoose}>
      <span className="fl-check" aria-hidden>{checked ? "✓" : ""}</span>{label}
    </button>
  );
}

function FormatButton({ value, onChange }: FormatControl) {
  const next = BROWSE_FORMATS[(BROWSE_FORMATS.indexOf(value) + 1) % BROWSE_FORMATS.length];
  return (
    <HeaderMenu label="Choose format" menuLabel="Format" format
      leading={{ text: FORMAT_LABELS[value], label: FORMAT_LABELS[value] + ". Switch to " + FORMAT_LABELS[next], onClick: () => onChange(next) }}
      control={<ChevronDown size={16} strokeWidth={1.75} aria-hidden />}>
      {BROWSE_FORMATS.map((choice) => (
        <MenuChoice key={choice} label={FORMAT_LABELS[choice]} checked={choice === value} onChoose={() => onChange(choice)} />
      ))}
    </HeaderMenu>
  );
}

function HeaderMenu({ label, menuLabel, control, leading, format, children }: {
  label: string;
  menuLabel: string;
  control: ReactNode;
  leading?: { text: string; label: string; onClick: () => void };
  format?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  function close(restore = true) {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"], button[role="menuitem"]:first-child')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function menuKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
      : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  }

  return (
    <div className={"fl-menu-anchor" + (format ? " fl-format-anchor" : "")} ref={anchor} onKeyDown={menuKeys}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close(false);
      }}>
      <div className={format ? "fl-format-switch" : undefined}>
        {leading ? <button type="button" className="fl-format-label" aria-label={leading.label}
          onClick={() => { close(false); leading.onClick(); }}>{leading.text}</button> : null}
        <button type="button" ref={trigger} className={format ? "fl-format-arrow" : "fl-icon-button fl-sort-button"}
          aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
          onClick={() => open ? close() : setOpen(true)}>{control}</button>
      </div>
      {open ? <div id={id} ref={menu} className="fl-menu fl-sort-menu" role="menu" aria-label={menuLabel}
        onClick={(event) => {
          if (format && event.target instanceof Element && event.target.closest('[role="menuitemradio"]')) close();
        }}>
        {children}
        <div className="fl-menu-rule" role="separator" />
        <button type="button" role="menuitem" className="fl-menu-done" onClick={() => close()}>Close</button>
      </div> : null}
    </div>
  );
}
