import type { BookDestination } from "@/lib/books/destination.ts";

export function BookDestinationPicker({ value, onChange, shared, disabled }: {
  value: BookDestination;
  onChange: (value: BookDestination) => void;
  shared: boolean;
  disabled?: boolean;
}) {
  return <div className="fl-explore-chips" role="group" aria-label="Add to">
    <button type="button" className="fl-chip" aria-pressed={value === "private"} disabled={disabled}
      onClick={() => onChange("private")}>Private</button>
    <button type="button" className="fl-chip" aria-pressed={value === "shared"} disabled={disabled || !shared}
      onClick={() => onChange("shared")}>Shared library</button>
  </div>;
}
