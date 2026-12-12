import type { BookDestination, UploadDestination } from "@/lib/books/destination.ts";

export function BookDestinationPicker({ value, onChange, shared, disabled, onFamily }: {
  value: UploadDestination;
  onChange: (value: BookDestination) => void;
  shared: boolean;
  disabled?: boolean;
  onFamily?: () => void;
}) {
  return <div className="fl-explore-chips" role="group" aria-label="Add to">
    <button type="button" className="fl-chip" aria-pressed={value === "private"} disabled={disabled}
      onClick={() => onChange("private")}>Private</button>
    <button type="button" className="fl-chip" aria-pressed={value === "shared"} disabled={disabled || !shared}
      onClick={() => onChange("shared")}>Shared library</button>
    {onFamily ? <button type="button" className="fl-chip" aria-pressed={value === "family"} disabled={disabled}
      onClick={onFamily}>Family shelf</button> : null}
  </div>;
}
