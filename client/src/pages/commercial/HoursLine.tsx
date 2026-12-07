import { NECA_COLUMNS, showHours, unitBasisWords } from "../../../../shared/commercial/neca";

interface Hours {
  rawNormal: string | null;
  rawDifficult: string | null;
  rawVeryDifficult: string | null;
  perUnitNormal: string | null;
  perUnitDifficult: string | null;
  perUnitVeryDifficult: string | null;
}

/**
 * A row's three hours as printed, with the exact per-unit figure under each, and the unit in plain words ("per 100 (C)") with the printed
 * letter beside it. A blank shows "—" (never 0).
 */
export function HoursLine({ hours, unit, label }: { hours: Hours; unit: string | null; /** Replaces "Hours per each (E)" - an assembly's hours are "for one assembly". */ label?: string }) {
  const raw = [hours.rawNormal, hours.rawDifficult, hours.rawVeryDifficult];
  const per = [hours.perUnitNormal, hours.perUnitDifficult, hours.perUnitVeryDifficult];
  return (
    <div data-testid="hours-line">
      <p className="text-xs font-semibold text-rce-muted" data-testid="unit-words">{label ?? `Hours ${unitBasisWords(unit)}`}</p>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        {NECA_COLUMNS.map((column, i) => (
          <div key={column}>
            <dt className="text-xs text-rce-muted">{column}</dt>
            <dd className="font-mono">{raw[i] === null ? "—" : showHours(raw[i])}</dd>
            <dd className="font-mono text-xs text-rce-muted">{per[i] === null ? "" : `${per[i]} each`}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
