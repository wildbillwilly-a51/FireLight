import { LayoutGrid, List } from "lucide-react";

export const BOOK_LAYOUTS = ["grid", "list"] as const;
export type BookLayout = typeof BOOK_LAYOUTS[number];

export function BookLayoutToggle({ layout, onChange, gridLabel = "Icon view" }: {
  layout: BookLayout;
  onChange: (layout: BookLayout) => void;
  gridLabel?: string;
}) {
  const grid = layout === "grid";
  const target = grid ? "Switch to list view" : `Switch to ${gridLabel.toLowerCase()}`;
  const Icon = grid ? LayoutGrid : List;
  return (
    <button type="button" className="fl-icon-button" aria-label={`${grid ? gridLabel : "List view"}. ${target}`}
      title={target} onClick={() => onChange(grid ? "list" : "grid")}>
      <Icon size={20} strokeWidth={1.75} aria-hidden />
    </button>
  );
}
