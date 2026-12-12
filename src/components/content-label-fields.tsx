import { CONTENT_LABELS, type ContentLabel } from "@/lib/accounts/content-ratings.ts";

export function ContentLabelFields({ legend, selected, disabled }: {
  legend: string; selected: readonly ContentLabel[]; disabled: boolean;
}) {
  return <fieldset>
    <legend>{legend}</legend>
    <div className="fl-discover-actions">
      {(Object.keys(CONTENT_LABELS) as ContentLabel[]).map((label) => (
        <label className="fl-prompt-check" key={label}>
          <input type="checkbox" name="labels" value={label} defaultChecked={selected.includes(label)} disabled={disabled} />
          {CONTENT_LABELS[label].title}
        </label>
      ))}
    </div>
  </fieldset>;
}
