// App theme preference, applied before first paint so the wrong theme never

export const THEME_STORAGE_KEY = "firelight.theme";
export type ThemePreference = "system" | "light" | "dark";

/**
 * Inline script for <head>. Kept tiny and static so a strict
 * Content-Security-Policy can allow it by hash.
 */
export function themeInitScript(): string {
  return `(function(){try{var p=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});` +
    `if(p!=="light"&&p!=="dark")p="system";var d=p==="system"?` +
    `(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):p;` +
    `var r=document.documentElement;r.dataset.themePreference=p;r.dataset.theme=d;}catch(e){}})();`;
}
