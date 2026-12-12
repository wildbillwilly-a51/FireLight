"use client";

import { BookOpenCheck, Compass, LibraryBig, LogIn, LogOut, Menu, Moon, RefreshCw, Sun } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { signInHref } from "@/lib/client/account.ts";
import { beginSignOut, cancelSignOut, finishSignOut, syncNow, type SyncPhase } from "@/lib/client/library-store.ts";
import { Prompt } from "./prompt.tsx";
import { Sheet } from "./reader/sheet.tsx";

export type Destination = "library" | "discover" | "my-reads";
export type BrowseActions = (close: () => void) => ReactNode;
export type RenderBrowseBar = (actions?: BrowseActions, opener?: RefObject<HTMLButtonElement | null>) => ReactNode;

const destinations = [
  { id: "library", label: "Library", icon: LibraryBig },
  { id: "discover", label: "Discover", icon: Compass },
  { id: "my-reads", label: "My Reads", icon: BookOpenCheck },
] as const;

export function BrowseBar({ active, onNavigate, canDiscover, theme, onTheme, phase, onSync, actions, opener }: {
  active: Destination | null;
  onNavigate: (section: Destination) => void;
  canDiscover: boolean;
  theme: "light" | "dark";
  onTheme: () => void;
  phase: SyncPhase;
  onSync: () => void;
  actions?: BrowseActions;
  opener?: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [signOut, setSignOut] = useState<{ unsaved: number } | { error: string; retry: "prepare" | "finish" } | null>(null);
  const defaultOpener = useRef<HTMLButtonElement>(null);
  const moreButton = opener ?? defaultOpener;
  const first = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  // Query changes and browser Back also dismiss the menu.
  useEffect(() => {
    const dismissed = () => setOpen(false);
    window.addEventListener("popstate", dismissed);
    window.addEventListener("firelight-navigate", dismissed);
    return () => {
      window.removeEventListener("popstate", dismissed);
      window.removeEventListener("firelight-navigate", dismissed);
    };
  }, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !window.matchMedia("(pointer: coarse)").matches) return;
    const update = () => {
      const focused = document.activeElement;
      const editable = focused?.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]');
      setKeyboard(Boolean(editable && window.innerHeight - viewport.height > 120));
    };
    viewport.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      viewport.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);
  const finish = () => {
    setSignOut(null);
    void finishSignOut().catch((error: Error) => setSignOut({ error: error.message, retry: "finish" }));
  };
  const leave = async () => {
    close();
    try {
      const { unsaved } = await beginSignOut();
      if (unsaved) setSignOut({ unsaved });
      else finish();
    } catch (error) {
      cancelSignOut();
      setSignOut({ error: (error as Error).message, retry: "prepare" });
    }
  };
  const stay = () => {
    setSignOut(null);
    cancelSignOut();
  };
  return (
    <>
      <nav className="fl-browse-bar" data-keyboard={keyboard || undefined} aria-label="FireLight sections">
        {destinations.filter(({ id }) => id !== "discover" || canDiscover).map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-current={active === id ? "page" : undefined} onClick={() => onNavigate(id)}>
            <Icon size={20} strokeWidth={1.75} aria-hidden /><span>{label}</span>
          </button>
        ))}
        <button ref={moreButton} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu size={20} strokeWidth={1.75} aria-hidden /><span>More</span>
        </button>
      </nav>
      {open ? (
        <Sheet label="More options" className="fl-browse-options" backdropClassName="fl-browse-options-backdrop"
          onClose={close} returnTo={() => moreButton.current} initial={() => first.current?.querySelector("button") ?? null}>
          <div ref={first} className="fl-menu" role="menu" aria-label="More options" onKeyDown={(event) => {
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            const at = items.indexOf(document.activeElement as HTMLButtonElement);
            const index = event.key === "ArrowDown" ? (at + 1) % items.length
              : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
              : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
            if (index >= 0) {
              event.preventDefault();
              items[index]?.focus();
            }
          }}>
            {actions?.(close)}
            {actions ? <div className="fl-menu-rule" role="separator" /> : null}
            <button type="button" role="menuitem" onClick={() => { onTheme(); close(); }}>
              {theme === "dark" ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
              {theme === "dark" ? "Switch to light" : "Switch to dark"}
            </button>
            <button type="button" role="menuitem" onClick={() => {
              close();
              if (phase === "signed-out") location.assign(signInHref());
              else { void syncNow(); onSync(); }
            }}>
              {phase === "signed-out" ? <LogIn size={16} aria-hidden /> : <RefreshCw size={16} aria-hidden />}
              {phase === "signed-out" ? "Sign in to continue" : "Sync now"}
            </button>
            <button type="button" role="menuitem" onClick={() => void leave()}><LogOut size={16} aria-hidden />Sign out</button>
            <div className="fl-menu-rule" role="separator" />
            <button type="button" role="menuitem" className="fl-menu-done" onClick={close}>Close</button>
          </div>
        </Sheet>
      ) : null}
      {signOut && "unsaved" in signOut ? (
        <Prompt alert title={`${signOut.unsaved === 1 ? "1 change has" : `${signOut.unsaved} changes have`} not been saved to FireLight`}
          primary="Sign out anyway" secondary="Stay signed in" onPrimary={finish} onSecondary={stay} returnTo={() => moreButton.current}>
          Signing out removes unsaved changes and downloaded books from this device.
        </Prompt>
      ) : signOut ? (
        <Prompt alert title="Signing out did not finish" primary="Try again" secondary={signOut.retry === "finish" ? "Reload" : "Close"}
          onPrimary={signOut.retry === "finish" ? finish : () => void leave()}
          onSecondary={signOut.retry === "finish" ? () => location.reload() : stay} returnTo={() => moreButton.current}>
          {signOut.error}
        </Prompt>
      ) : null}
    </>
  );
}
