"use client";

// The display menu: a small drop-down under the "Aa" button (owner, 2026-11-13,
// replacing the full-width sheet of docs/mockups/Display.dc.html). The settings
// people change most are always shown; font, spacing, margins and justify sit
// under "More options". Every change applies straight away, so the page
// around the menu is the live preview. A tap outside or Escape closes it.

import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import {
  CONTRASTS, FONTS, LINE_SPACING, MARGINS, MAX_TEXT_SOFTNESS, READING_WEIGHTS, SPACINGS, TEXT_SIZE, THEMES,
  fontOf, readingContrast, readingLineHeight, supportsSoftContrast, type ReaderSettings, type ReadingTheme,
} from "@/lib/reader/settings.ts";
import { Sheet } from "./sheet.tsx";

const SPACING_ICON: Record<string, string> = {
  tight: "M5 8h14M5 12h14M5 16h14",
  normal: "M5 7h14M5 12h14M5 17h14",
  airy: "M5 5h14M5 12h14M5 19h14",
};

const MARGIN_ICON: Record<string, string> = {
  narrow: "M6 9h12M6 12h12M6 15h12",
  normal: "M8 9h8M8 12h8M8 15h8",
  wide: "M10 9h4M10 12h4M10 15h4",
};

function Segments<T extends string>({
  label,
  options,
  value,
  onPick,
  render,
}: {
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T | undefined;
  onPick: (id: T) => void;
  render: (option: { id: T; label: string }) => React.ReactNode;
}) {
  return (
    <div className="fl-segments" role="group" aria-label={label} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={option.id === value} onClick={() => onPick(option.id)}>
          {render(option)}
        </button>
      ))}
    </div>
  );
}

function LinesIcon({ path, frame }: { path: string; frame?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden>
      {frame ? <rect x="3" y="4" width="18" height="16" rx="1" /> : null}
      <path d={path} />
    </svg>
  );
}

function Switch({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="fl-switch-row fl-drop-row" onClick={onToggle}>
      <span>{label}</span>
      <span className="fl-switch" aria-hidden />
    </button>
  );
}

export function DisplayMenu({
  settings,
  theme,
  onChange,
  onTheme,
  onClose,
}: {
  settings: ReaderSettings;
  /** The palette showing in the open book. */
  theme: ReadingTheme;
  onChange: (patch: Partial<ReaderSettings>) => void;
  /** Light and Dark are the app's own setting, shared with the library's button. */
  onTheme: (theme: ReadingTheme) => void;
  onClose: () => void;
}) {
  const [more, setMore] = useState(false);
  const contrast = readingContrast(settings, theme);
  const contrasts = supportsSoftContrast(theme) ? CONTRASTS : CONTRASTS.filter((option) => option.id !== "soft");
  const lineHeight = readingLineHeight(settings.spacing);
  const textSoftness = settings.textSoftness;

  const adjustLineSpacing = (direction: -1 | 1) => {
    const next = Number((lineHeight + direction * LINE_SPACING.step).toFixed(2));
    onChange({ spacing: Math.min(LINE_SPACING.max, Math.max(LINE_SPACING.min, next)) });
  };

  return (
    <Sheet label="Display settings" onClose={onClose} variant="menu" className="fl-display-menu">
      <div className="fl-drop-heading">
        <h2>Display</h2>
        <button type="button" className="fl-icon-button" aria-label="Close display settings" onClick={onClose}>
          <X size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className="fl-drop-row">
        <span>Text size</span>
        <div className="fl-stepper">
          <button
            type="button"
            className="fl-size-small"
            aria-label="Smaller text"
            disabled={settings.size <= TEXT_SIZE.min}
            onClick={() => onChange({ size: settings.size - 1 })}
          >
            A
          </button>
          <output aria-label="Text size">{settings.size}</output>
          <button
            type="button"
            className="fl-size-large"
            aria-label="Larger text"
            disabled={settings.size >= TEXT_SIZE.max}
            onClick={() => onChange({ size: settings.size + 1 })}
          >
            A
          </button>
        </div>
      </div>

      <div className="fl-drop-field">
        <span>Theme</span>
        <div className="fl-theme-dots" role="group" aria-label="Theme">
          {THEMES.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={option.id === theme}
              aria-label={`${option.label} theme`}
              title={option.label}
              onClick={() => onTheme(option.id)}
            >
              <span
                className="fl-theme-dot"
                data-reading-theme={option.id}
                data-contrast={readingContrast(settings, option.id)}
                aria-hidden
              >
                A
              </span>
              <span>{option.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="fl-drop-row">
        <span>Contrast</span>
        <Segments
          label="Contrast"
          options={contrasts}
          value={contrast}
          onPick={(contrast) => onChange({ contrast, textSoftness: 0 })}
          render={(option) => option.label}
        />
      </div>

      <div className="fl-drop-row">
        <span>View</span>
        <Segments
          label="Reading view"
          options={[
            { id: "pages", label: "Pages" },
            { id: "scroll", label: "Scroll" },
          ]}
          value={settings.mode}
          onPick={(mode) => onChange({ mode })}
          render={(option) => option.label}
        />
      </div>

      <button type="button" className="fl-drop-more" aria-expanded={more} onClick={() => setMore((open) => !open)}>
        <span>More options</span>
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
      </button>

      {more ? (
        <>
          <div className="fl-drop-field">
            <div className="fl-drop-row-text">
              <span>Font</span>
              <span className="fl-muted-small">{fontOf(settings).label}</span>
            </div>
            <div className="fl-font-chips" role="group" aria-label="Font">
              {FONTS.map((font) => (
                <button
                  key={font.id}
                  type="button"
                  aria-pressed={font.id === settings.font}
                  aria-label={`${font.label} font`}
                  title={font.label}
                  onClick={() => onChange({ font: font.id })}
                >
                  <span style={{ fontFamily: font.family }}>Aa</span>
                </button>
              ))}
            </div>
          </div>

          {fontOf(settings).variableWeight ? (
            <div className="fl-drop-row">
              <span>Text weight</span>
              <Segments
                label="Text weight"
                options={READING_WEIGHTS}
                value={settings.weight}
                onPick={(weight) => onChange({ weight })}
                render={(option) => option.label}
              />
            </div>
          ) : null}

          <div className="fl-drop-row">
            <span>Line spacing</span>
            <Segments
              label="Line spacing"
              options={SPACINGS}
              value={SPACINGS.find((preset) => preset.line === lineHeight)?.id}
              onPick={(spacing) => onChange({ spacing })}
              render={(option) => (
                <>
                  <LinesIcon path={SPACING_ICON[option.id]} />
                  <span className="fl-visually-hidden">{option.label} line spacing</span>
                </>
              )}
            />
          </div>

          <div className="fl-drop-row">
            <span>Fine spacing</span>
            <div className="fl-stepper" role="group" aria-label="Fine line spacing">
              <button type="button" aria-label="Decrease line spacing" disabled={lineHeight <= LINE_SPACING.min} onClick={() => adjustLineSpacing(-1)}>
                −
              </button>
              <output aria-label="Line height">{lineHeight.toFixed(2)}</output>
              <button type="button" aria-label="Increase line spacing" disabled={lineHeight >= LINE_SPACING.max} onClick={() => adjustLineSpacing(1)}>
                +
              </button>
            </div>
          </div>

          <div className="fl-drop-row">
            <div>
              <span>Text softness</span>{" "}
              <button
                type="button"
                className="fl-text-button"
                aria-label="Reset text softness"
                aria-disabled={textSoftness === 0}
                onClick={() => {
                  if (textSoftness > 0) onChange({ textSoftness: 0 });
                }}
              >
                Reset
              </button>
            </div>
            <div className="fl-stepper" role="group" aria-label="Text softness">
              <button type="button" aria-label="Less text softness" disabled={textSoftness === 0} onClick={() => onChange({ textSoftness: textSoftness - 1 })}>
                −
              </button>
              <output aria-label="Text softness level">{textSoftness || "Off"}</output>
              <button type="button" aria-label="More text softness" disabled={textSoftness === MAX_TEXT_SOFTNESS} onClick={() => onChange({ textSoftness: textSoftness + 1 })}>
                +
              </button>
            </div>
          </div>

          <div className="fl-drop-row">
            <span>Margins</span>
            <Segments
              label="Margins"
              options={MARGINS}
              value={settings.margins}
              onPick={(margins) => onChange({ margins })}
              render={(option) => (
                <>
                  <LinesIcon path={MARGIN_ICON[option.id]} frame />
                  <span className="fl-visually-hidden">{option.label} margins</span>
                </>
              )}
            />
          </div>

          <Switch label="Justify text" checked={settings.justify} onToggle={() => onChange({ justify: !settings.justify })} />
        </>
      ) : null}
      <button type="button" className="fl-sheet-done" onClick={onClose}>Close</button>
    </Sheet>
  );
}
