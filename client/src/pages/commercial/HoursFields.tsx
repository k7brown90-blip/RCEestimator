import { NECA_COLUMNS } from "../../../../shared/commercial/neca";
import type { HoursDraft } from "./hoursDraft";

/** The three hours columns as the manual prints them: Normal, Difficult, Very difficult. A blank is left blank. */
export function HoursFields({ value, onChange, disabled, idPrefix }: {
  value: HoursDraft;
  onChange: (next: HoursDraft) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const keys = ["rawNormal", "rawDifficult", "rawVeryDifficult"] as const;
  return (
    <div className="grid grid-cols-3 gap-2">
      {keys.map((key, i) => (
        <label key={key} className="text-sm font-medium" htmlFor={`${idPrefix}-${key}`}>
          {NECA_COLUMNS[i]}
          <input
            id={`${idPrefix}-${key}`}
            className="field mt-1 text-right"
            inputMode="decimal"
            value={value[key]}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, [key]: e.target.value })}
            placeholder="blank"
          />
        </label>
      ))}
    </div>
  );
}
